// Only run from the copied harness. No default PG connection or real site volume.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {randomUUID} = require('node:crypto');
const {spawnSync,execFileSync} = require('node:child_process');
const {Kysely, PostgresDialect, sql} = require('kysely');
const {Pool} = require('pg');
const Database = require('better-sqlite3');
const migrations = require('../src/lib/db/site-hosting-migration');
const {saveSiteBuild} = require('../src/lib/site-hosting/store');
const {initializeSiteDatabase} = require('../src/lib/db/compat/site-runtime');

test('mixed healthy and cleaned-up projects back up and restore; incomplete backups never publish', async t => {
  const root = process.env.SITE_TEST_ROOT;
  assert.match(root || '', /^\/tmp\/site-consistency-test\.[a-zA-Z0-9]{8}$/);
  assert.equal(process.cwd(), fs.realpathSync(join(root,'app')));
  assert.ok(fs.existsSync(join(root,'cluster/postmaster.pid')) && !process.env.DATABASE_URL && !process.env.DATA_DIR);
  const url = name => `postgresql://site_fixture@localhost:55439/${name}?host=${encodeURIComponent(join(root,'socket'))}`;
  async function registry(name) {
    const db = new Kysely({dialect:new PostgresDialect({pool:new Pool({connectionString:url(name)})})});
    t.after(() => db.destroy());
    assert.equal((await sql`show data_directory`.execute(db)).rows[0].data_directory, join(root,'cluster'));
    await sql`create table users(id integer primary key); insert into users values(1); create table agent(id text,tool_allowlist jsonb)`.execute(db);
    await migrations.migrateSiteHosting(db); await migrations.migrateSiteReleaseCoordination(db);
    await migrations.migrateSiteStorageCheckpoint(db);
    await migrations.migrateSiteRevisionInventory(db);
    return db;
  }
  const source = await registry('backup_fixture'), restored = await registry('restore_fixture');
  // Project B reaches its cleaned-up state through the real lifecycle (plan,
  // design, build, revise, cleanup under the storage lock) on the same registry
  // and site tree the backup then has to capture alongside a healthy project.
  function substitute(path,exports){const key=require.resolve(path);require.cache[key]={id:key,filename:key,loaded:true,exports};}
  substitute('../src/lib/db/kysely',{getReadyDb:async()=>source,sql});
  Object.assign(process.env,{SITE_HOSTING_ENABLED:'true',SITE_BASE_URL:'https://sites.example.test',NEXTAUTH_URL:'https://app.example.test',SITE_SIGNING_SECRET:'x'.repeat(40)});
  const {manageSiteProject}=require('../src/lib/site-hosting/lifecycle');
  const id = randomUUID(), data = join(process.cwd(),'data/app'), out = join(root,'output');
  process.env.DATA_DIR = data;
  const revisions = [], dbs = [];
  for (const label of ['old','new']) {
    const build = await saveSiteBuild(id,{files:{'index.html':label}});
    revisions.push(build.revision);
    initializeSiteDatabase(id,build.manifest,build.revision);
    if (label === 'old') initializeSiteDatabase(id,build.manifest);
  }
  const base = join(data,'sites',id), [a,b] = revisions;
  const paths = ['site.sqlite', ...revisions.map(r => `revisions/${r}/preview.sqlite`)];
  for (const rel of paths) {
    const db = new Database(join(base,rel)); dbs.push(db);
    db.exec('create table marker(value text)'); db.prepare('insert into marker values (?)').run(rel);
    assert.ok(fs.statSync(join(base,rel+'-wal')).size > 0);
  }
  t.after(() => dbs.forEach(db => db.close()));
  await sql`insert into site_projects(id,owner_id,subdomain,name,brief,draft_revision,live_revision,seed_epoch,version) values(${id},1,'backup','fixture','test',${b},${a},4,9)`.execute(source);
  let emptied=(await manageSiteProject(1,{action:'create',name:'emptied',brief:'superseded draft',subdomain:'emptied'})).project;
  async function supersede(project) {
    for (const [action,content] of [['plan','fixture plan'],['design','fixture design']]) {
      project=(await manageSiteProject(1,{id:project.id,version:project.version,action,content})).project;
    }
    project=(await manageSiteProject(1,{id:project.id,version:project.version,action:'build',
      build:{files:{'index.html':'<!doctype html><html><body><nav>Menu</nav><main>draft</main></body></html>'}}})).project;
    const path=join(data,'sites',project.id,'revisions',project.draft_revision);
    project=(await manageSiteProject(1,{id:project.id,version:project.version,action:'revise',content:'start over'})).project;
    return [project,path];
  }
  let original;
  [emptied,original]=await supersede(emptied);
  const env = {...process.env,DATABASE_URL:url('backup_fixture'),OUTPUT_DIR:out}; delete env.DATA_DIR;
  // The active project makes the archive nonempty. Losing B's superseded
  // revision is still an error, even though B no longer has a draft pointer.
  const away = join(root,'away');
  fs.renameSync(original,away);
  try { run(); assert.deepEqual(fs.readdirSync(out),[]); }
  finally { fs.renameSync(away,original); }
  // One surviving directory must not mask loss of either committed build,
  // including when the history no longer contains any build events.
  const older=original;
  [emptied,original]=await supersede(emptied);
  await sql`update site_projects set history_json='[]' where id=${emptied.id}`.execute(source);
  for(const missing of [older,original]){
    fs.renameSync(missing,away);
    try { run(); assert.deepEqual(fs.readdirSync(out),[]); }
    finally { fs.renameSync(away,missing); }
  }
  const cleaned=await manageSiteProject(1,{id:emptied.id,version:emptied.version,action:'cleanup'},true);
  assert.equal(cleaned.removed,2);
  assert.deepEqual(fs.readdirSync(join(data,'sites',emptied.id,'revisions')),[]);
  const repeat=await manageSiteProject(1,{id:emptied.id,version:cleaned.project.version,action:'cleanup'},true);
  assert.equal(repeat.removed,0);
  [emptied,original]=await supersede(repeat.project);
  fs.renameSync(original,away);
  try {
    // Neither the previous build's cleanup nor a no-op cleanup explains this loss.
    emptied=(await manageSiteProject(1,{id:emptied.id,version:emptied.version,action:'cleanup'},true)).project;
    run(); assert.deepEqual(fs.readdirSync(out),[]);
  } finally { fs.renameSync(away,original); }
  emptied=(await manageSiteProject(1,{id:emptied.id,version:emptied.version,action:'cleanup'},true)).project;
  // Evict all storage events as the bounded history eventually does. The
  // committed checkpoint remains part of the registry dump and restore.
  await sql`update site_projects set history_json=${JSON.stringify(Array(200).fill({action:'revise',revision:null}))} where id=${emptied.id}`.execute(source);
  function run(extra={},cmd=['make','backup-sites'],ok=false) {
    const result = spawnSync(cmd[0],cmd.slice(1),{env:{...env,...extra},encoding:'utf8'});
    if (ok) assert.equal(result.status,0,result.stderr);
    else {assert.notEqual(result.status,0);assert.doesNotMatch(result.stdout,/Complete site backup:/);}
  }
  run({},undefined,true); // host default, absolute OUTPUT_DIR
  const [bundle] = fs.readdirSync(out); assert.match(bundle,/\.tar\.gz$/);
  const restore = join(root,'empty-restore'); fs.mkdirSync(restore);
  execFileSync('tar',['-xzf',join(out,bundle),'-C',restore]);
  const immutable = join(restore,'immutable.tar.gz');
  const names = execFileSync('tar',['-tzf',immutable],{encoding:'utf8'}).trim().split('\n').filter(p=>!p.endsWith('/')).sort();
  assert.deepEqual(names,revisions.flatMap(r=>['manifest.json','files/index.html'].map(f=>`sites/${id}/revisions/${r}/${f}`)).sort());
  execFileSync('tar',['-xzf',immutable,'-C',restore]);
  fs.cpSync(join(restore,'databases/sites'),join(restore,'sites'),{recursive:true});
  assert.deepEqual(fs.readdirSync(join(restore,'sites',emptied.id,'revisions')),[]);
  execFileSync('psql',['-X','-w','--single-transaction','-v','ON_ERROR_STOP=1','-d',url('restore_fixture'),'-f',join(restore,'site_projects.sql')],{stdio:'ignore'});
  assert.deepEqual(await restored.selectFrom('site_projects').selectAll().execute(),await source.selectFrom('site_projects').selectAll().execute());
  for (const rel of paths) {
    const db = new Database(join(restore,'sites',id,rel),{readonly:true,fileMustExist:true});
    try { assert.equal(db.pragma('integrity_check',{simple:true}),'ok');assert.deepEqual(db.prepare('select value from marker').all(),[{value:rel}]); } finally {db.close();}
  }
  for (const [i,r] of revisions.entries()) assert.equal(fs.readFileSync(join(restore,'sites',id,'revisions',r,'files/index.html'),'utf8'),['old','new'][i]);
  // Simulate an alternate mount (container DATA_DIR), absolute CLI output > env.
  const mount = join(root,'mount'); fs.renameSync(data,mount);
  run({DATA_DIR:mount},['sh','scripts/backup-sites.sh',join(root,'alternate-output')],true);
  run(); run({DATA_DIR:mount,DATABASE_URL:''});
  run({DATA_DIR:mount,DATABASE_URL:url('no_such_fixture')});
  run({DATA_DIR:mount},['make','backup-sites'],true);
  const before = fs.readdirSync(out).sort();
  const missing = ['site.sqlite',`revisions/${a}/preview.sqlite`,`revisions/${b}/files/index.html`,`revisions/${b}`];
  for (const rel of missing) {
    const path = join(mount,'sites',id,rel), away = join(root,'absent');
    fs.renameSync(path,away); try { run({DATA_DIR:mount}); } finally { fs.renameSync(away,path); }
  }
  // An empty revisions directory is legitimate only without a required
  // revision: a draft pointing at a missing revision is still incomplete.
  await sql`update site_projects set draft_revision=${randomUUID()} where id=${emptied.id}`.execute(source);
  run({DATA_DIR:mount});
  await sql`update site_projects set draft_revision=null where id=${emptied.id}`.execute(source);
  const fake = join(root,'fakebin');fs.mkdirSync(fake);
  for (const cmd of ['pg_dump','tar']) {
    fs.writeFileSync(join(fake,cmd),'#!/bin/sh\nexit 1\n',{mode:0o700});
    run({DATA_DIR:mount,PATH:fake+':'+env.PATH}); fs.unlinkSync(join(fake,cmd));
  }
  await sql`delete from site_projects`.execute(source); run({DATA_DIR:mount});
  assert.deepEqual(fs.readdirSync(out).sort(),before);
});
