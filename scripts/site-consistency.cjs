// Only the connection factory is substituted: migrations, registry SQL, CAS, locks,
// lifecycle, files and SQLite are real. Hooks live here, never in the deployed app.
const assert = require('node:assert/strict');
const {existsSync, realpathSync, readdirSync} = require('node:fs');
const {rm} = require('node:fs/promises');
const {spawnSync} = require('node:child_process');
const root = process.env.SITE_TEST_ROOT;
assert.match(root || '', /^\/tmp\/site-consistency-test\.[A-Za-z0-9]{8}$/);
assert.equal(realpathSync(root+'/app'),process.cwd());
assert.equal(process.env.DATA_DIR,root+'/data');
assert.ok(existsSync(root+'/cluster/postmaster.pid'));
assert.ok(!process.env.DATABASE_URL);
const {Pool} = require('pg');
const {Kysely,PostgresDialect,sql} = require('kysely');
const db = new Kysely({dialect:new PostgresDialect({pool:new Pool({host:root+'/socket', port:55439, database:'consistency_fixture',user:'site_fixture'})})});
function substitute(path,exports) { const id=require.resolve(path); require.cache[id]={id,filename:id,loaded:true,exports}; }
substitute('../src/lib/db/kysely',{getReadyDb:async()=>db,sql});
const registry=require('../src/lib/db/compat/site-projects');
const sqlite=require('../src/lib/db/compat/site-runtime');
const store=require('../src/lib/site-hosting/store');
const {projectDir,releaseDir}=require('../src/lib/site-hosting/paths');
const compat={...registry,...sqlite};
substitute('../src/lib/db/compat',compat);
const {manageSiteProject}=require('../src/lib/site-hosting/lifecycle');
Object.assign(process.env,{SITE_HOSTING_ENABLED:'true',SITE_BASE_URL:'https://sites.example.test',NEXTAUTH_URL:'https://app.example.test',SITE_SIGNING_SECRET:'x'.repeat(40)});
const act=(row,action,extra={})=>manageSiteProject(1,{id:row.id,version:row.version,action,...extra},true);
const input=(...items)=>({files:{'index.html':'<main>fixture</main>', 'app.js':`// ${items.length}`, 'style.css':`/* ${items.length} */`},collections:[{name:'items',access:'public-read',seed:items.map(t=>({t}))}]});
const visible=row=>sqlite.readSiteRecords(row.id,'items','',undefined,row.seed_epoch).map(r=>r.data.t);
const get=row=>registry.getSiteProject(row.id,1);
function gate(){
  let release;
  const promise=new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('fixture barrier timed out')),10000);
    timeout.unref();release=()=>{clearTimeout(timeout);resolve();};
  });
  return {promise,release};
}
async function draft(row,...items){
  const {revision}=await store.saveSiteBuild(row.id,input(...items));
  row=await registry.updateSiteProject(row,{stage:'preview',draft_revision:revision},'build');
  row=await registry.updateSiteProject(row,{},'smoke_passed',row.id);
  return (await act(row,'approve',{revision})).project;
}
function crash(row,action){
  const child=spawnSync(process.execPath,['-r','./register.cjs',__filename,action,row.id],{encoding:'utf8',timeout:20000});
  assert.equal(child.status,77,child.stderr);
}
if(process.argv[2]){
  // Immediate process exit: no JS finally, no PG commit, no compensation.
  compat.prepareLiveSeeds=(...args)=>{sqlite.prepareLiveSeeds(...args);process.exit(77);};
  const remove=store.removeSiteFiles;
  store.removeSiteFiles=async id=>{await remove(id);process.exit(77);};
  if(process.argv[2]==='cleanup'){
    const removeRevision=store.removeSiteRevision;
    // Exit after one real file removal but before the registry commit.
    store.removeSiteRevision=async(id,rev)=>{const existed=await removeRevision(id,rev);if(existed)process.exit(77);return existed;};
  }
  get({id:process.argv[3]}).then(row=>act(row,process.argv[2])).catch(e=>{console.error(e);process.exit(1);});
} else require('node:test')('release visibility, concurrent writes, cleanup fencing and deletion recovery on independent PG connections',async t=>{
  t.after(()=>db.destroy());
  const info=(await sql`select current_setting('data_directory') as dir, version() as version`.execute(db)).rows[0];
  assert.equal(info.dir,root+'/cluster');console.log(info.version.split(' on ')[0]);
  await sql`create table users(id integer primary key); insert into users values(1); create table agent(id text,tool_allowlist jsonb)`.execute(db);
  const migrations=require('../src/lib/db/site-hosting-migration');
  await migrations.migrateSiteHosting(db);
  // Exercise the original schema before any newer columns exist.
  let row=await db.insertInto('site_projects').values({id:require('node:crypto').randomUUID(),owner_id:1,
    name:'fixture',brief:'fixture',subdomain:'fixture',history_json:JSON.stringify([{action:'created',revision:null}])})
    .returningAll().executeTakeFirstOrThrow();
  const uuid=require('node:crypto').randomUUID;
  const [past,abandonedDraft,retained,upgrade]=[uuid(),uuid(),uuid(),uuid()];
  await db.insertInto('site_projects').values({id:upgrade,owner_id:1,name:'old',brief:'old',subdomain:'old',
    live_revision:past,history_json:JSON.stringify([{action:'created',revision:null},{action:'build',revision:past},
      {action:'deployed',revision:past},{action:'build',revision:abandonedDraft},{action:'cleanup',revision:null},
      {action:'build',revision:retained},{action:'revise',revision:null}])}).execute();
  await migrations.migrateSiteReleaseCoordination(db);
  await migrations.migrateSiteStorageCheckpoint(db);
  await migrations.migrateSiteRevisionInventory(db);
  row=await get(row);assert.equal(row.storage_checkpoint,'unbuilt');assert.equal(row.revision_inventory,'{}');
  row=await get(row);assert.equal(row.seed_epoch,0);assert.equal(row.deleting,false);
  await migrations.migrateSiteRevisionInventory(db);
  const migrated=await registry.getSiteProject(upgrade,1);
  assert.deepEqual(JSON.parse(migrated.revision_inventory),{[past]:true,[retained]:false});
  await act(migrated,'delete');
  await t.test('Dev saves private website revisions with fresh gates and retained files and data policy',async()=>{
    const {createWebsite,reviseWebsite}=require('../src/lib/dev/website-storage');
    const {generatePage,initialDesign}=require('../src/lib/dev/website-design');
    const page=generatePage({name:'Studio',brief:'Information',sections:'Events | Fridays',design:initialDesign});
    await assert.rejects(createWebsite(1,'Studio','Information','<main>Missing nav</main>','workshop'));
    const created=await createWebsite(1,'Studio','Information',page,'workshop');
    const project=await registry.getSiteProject(created.site,1);
    assert.equal(project.live_revision,null);
    assert.equal(project.stage,'preview');
    assert.equal(project.draft_revision,created.revision);
    assert.equal((await store.readSiteFile(project.id,created.revision,'/')).content.toString(),page);
    await assert.rejects(act(project,'approve',{revision:created.revision}),/PREVIEW_SMOKE_REQUIRED/);
    await assert.rejects(reviseWebsite(2,project.id,project.version,created.revision,'index.html',page),/SITE_NOT_FOUND/);
    const build={login:true,collections:[{name:'things',access:'private',seed:[]}],
      files:{'index.html':page,'notes.txt':'unchanged','styles.css':'main{color:blue}'}};
    const built=(await act(project,'build',{build})).project;
    const tested=await registry.updateSiteProject(built,{},'smoke_passed',built.id);
    const approved=(await act(tested,'approve',{revision:built.draft_revision})).project;
    const edit=()=>reviseWebsite(1,approved.id,approved.version,approved.draft_revision,'styles.css','main{color:red}');
    const results=await Promise.allSettled([edit(),edit()]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    const revised=await get(approved);
    assert.equal(revised.approved_revision,null);
    assert.notEqual(revised.draft_revision,approved.draft_revision);
    const manifest=await store.readSiteManifest(revised.id,revised.draft_revision);
    assert.equal(manifest.login,true);
    assert.deepEqual(manifest.collections,build.collections);
    for (const path of ['index.html','notes.txt','styles.css']) {
      const bytes=await store.readSiteFile(revised.id,revised.draft_revision,path);
      assert.equal(bytes.content.toString(),path==='styles.css'?'main{color:red}':build.files[path]);
    }
    await assert.rejects(act(revised,'approve',{revision:revised.draft_revision}),/PREVIEW_SMOKE_REQUIRED/);
    await assert.rejects(act(revised,'deploy'),/INVALID_LIFECYCLE_TRANSITION/);
    // After rollback the most recently deployed draft may differ from the
    // visible site. Never revive its files or data policy during maintenance.
    const release=async p=>{
      const checked=await registry.updateSiteProject(p,{},'smoke_passed',p.id);
      const accepted=(await act(checked,'approve',{revision:p.draft_revision})).project;
      return (await act(accepted,'deploy')).project;
    };
    const first=await release(revised);
    const later=await reviseWebsite(1,first.id,first.version,first.live_revision,'notes.txt','later');
    const second=await release(await get(first));
    const restored=(await act(second,'rollback',{revision:first.live_revision})).project;
    assert.equal(restored.draft_revision,later.revision);
    await assert.rejects(reviseWebsite(1,restored.id,restored.version,later.revision,'styles.css','body{}'),/website changed/);
    const result=await reviseWebsite(1,restored.id,restored.version,first.live_revision,'styles.css','body{}');
    assert.equal((await store.readSiteFile(first.id,result.revision,'notes.txt')).content.toString(),'unchanged');
    const final=await get(restored);
    assert.equal(final.live_revision,first.live_revision);
    assert.equal(final.approved_revision,null);
    await act(final,'delete');
  });
  // An existing pre-epoch site keeps its ordinary public records. Reject quota overflow
  // atomically; do not silently commit the prefix that fits, or duplicate a legacy seed.
  let legacy=await registry.createSiteProject(1,'legacy','legacy','legacy');
  const old=await store.saveSiteBuild(legacy.id,input('old'));
  sqlite.initializeSiteDatabase(legacy.id,old.manifest);
  legacy=await registry.updateSiteProject(legacy,{live_revision:old.revision},'deployed');
  legacy=await draft(legacy,...Array.from({length:1000},(_,i)=>`new-${i}`));
  await assert.rejects(act(legacy,'deploy'),/RECORD_QUOTA_EXCEEDED/);
  assert.deepEqual(visible(await get(legacy)),['old']);
  legacy=await draft(legacy,'old','new');legacy=(await act(legacy,'deploy')).project;
  assert.deepEqual(visible(legacy),['old','new']);
  row=await draft(row,'first');
  crash(row,'deploy');assert.equal((await get(row)).live_revision,null);assert.deepEqual(visible(row),[]);
  row=(await act(row,'deploy')).project;assert.deepEqual(visible(row),['first']);
  const first=row;
  await sqlite.provisionSiteUser(row.id,'visitor','synthetic-password');
  const token=await sqlite.loginSiteUser(row.id,'visitor','synthetic-password');
  const visitor=sqlite.siteSession(row.id,token);
  row=await draft(row,'abandoned');const abandoned=row.draft_revision;crash(row,'deploy');
  assert.deepEqual(await get(row),row);assert.deepEqual(visible(row),['first']);
  row=await draft(row,'first','second','third');
  // Real SQLite abort after one insert. The whole candidate, not just that insert, rolls back.
  const file=projectDir(row.id)+'/site.sqlite';const Database=require('better-sqlite3');
  const inject=new Database(file,{fileMustExist:true});
  inject.exec(`CREATE TRIGGER reject_seed BEFORE INSERT ON live_seeds WHEN NEW.value LIKE '%third%' BEGIN SELECT RAISE(ABORT,'fixture-seed-failure'); END`);
  await assert.rejects(act(row,'deploy'),/fixture-seed-failure/);
  assert.equal(inject.prepare('select count(*) as n from live_seeds where epoch=?').get(row.version+1).n,0);
  inject.exec('DROP TRIGGER reject_seed');inject.close();assert.deepEqual(await get(row),row);
  // Reject at PostgreSQL COMMIT, after both the SQLite COMMIT and row UPDATE.
  await sql`create function reject_commit() returns trigger language plpgsql as $$begin raise exception 'fixture-commit-failure'; end;$$;
    create constraint trigger reject_commit after update on site_projects deferrable initially deferred for each row execute function reject_commit()`.execute(db);
  await assert.rejects(act(row,'deploy'),/fixture-commit-failure/);
  assert.deepEqual(await get(row),row);assert.deepEqual(visible(row),['first']);
  await sql`drop trigger reject_commit on site_projects`.execute(db);
  // Hold an uncommitted activation. Other connections see old pointer + old seeds;
  // both a competing owner deploy and a stale delete must lose the CAS after commit.
  const entered=gate(),finish=gate();
  compat.withSiteStorageLock=(p,fn)=>registry.withSiteStorageLock(p,async update=>{const result=await fn(update);entered.release();await finish.promise;return result;});
  const activation=act(row,'deploy');await entered.promise;
  const race=Promise.allSettled([act(row,'deploy'),act(row,'delete')]);
  const prior=await registry.getSiteBySubdomain('fixture');assert.deepEqual(visible(prior),['first']);
  const {NextRequest}=require('next/server');
  const {serveSite}=require('../src/lib/site-hosting/runtime');
  async function publicData(){
    const host='fixture.sites.example.test', path='/__site/data/items';
    return serveSite(new NextRequest(`https://${host}${path}`,{headers:{host,'x-hosted-site-path':path}}),'fixture');
  }
  async function servedSeeds(){const res=await publicData();assert.equal(res.status,200);return (await res.json()).records.map(r=>r.data.t);}
  assert.deepEqual(await servedSeeds(),['first']);
  async function checkAssets(n, revision, previous) {
    const tags = {};
    for (const [path,body] of [['/app.js',`// ${n}`],['/style.css',`/* ${n} */`]]) {
      const host='fixture.sites.example.test';
      const res=await serveSite(new NextRequest(`https://${host}${path}`, {headers:{host,'x-hosted-site-path':path,...(previous && {'if-none-match':previous[path]})}}),'fixture');
      assert.equal(res.status,200);assert.equal(await res.text(),body);
      assert.equal(res.headers.get('cache-control'),'private, no-cache');
      tags[path]=res.headers.get('etag');assert.ok(tags[path].includes(revision));
    }
    return tags;
  }
  const firstTags=await checkAssets(1,first.live_revision);
  const saved=sqlite.writeSiteRecord(row.id,'notes',visitor,{text:'during activation'});
  sqlite.recordSiteHit(row.id,'/');finish.release();row=(await activation).project;
  for(const result of await race){assert.equal(result.status,'rejected');assert.match(result.reason.message,/SITE_CHANGED_RELOAD/);}
  compat.withSiteStorageLock=registry.withSiteStorageLock;
  assert.deepEqual(visible(prior),['first']);assert.deepEqual(visible(row),['first','second','third']);
  assert.deepEqual(await servedSeeds(),['first','second','third']);
  const secondTags=await checkAssets(3,row.live_revision,firstTags);
  row=(await act(row,'rollback',{revision:first.live_revision})).project;
  assert.deepEqual(await checkAssets(1,row.live_revision,secondTags),firstTags);
  assert.deepEqual(visible(row),['first','second','third']);assert.equal(sqlite.siteSession(row.id,token),visitor);
  assert.deepEqual(sqlite.readSiteRecords(row.id,'notes',visitor),[saved]);assert.equal(sqlite.readSiteHits(row.id)[0].count,1);
  assert.ok(existsSync(releaseDir(row.id,first.live_revision)+'/manifest.json'));
  // A targeted edit keeps other files, data policies and the public release.
  let editor=await registry.createSiteProject(1,'editor','editor','editor');
  for (const action of ['plan','design']) editor=(await act(editor,action,{content:'fixture'})).project;
  const original={login:true,collections:[{name:'entries',access:'private',seed:[]}],files:{
    'index.html':'<html><body><nav>Home</nav><main>Home</main></body></html>',
    'about.html':'<html><body><nav>Home</nav><main>About</main></body></html>',
    'style.css':'main { color: blue }','app.js':'// private fixture script',
    'icon.png':{base64:'iVBORw0KGgo='}}};
  editor=(await act(editor,'build',{build:original})).project;
  const baseRevision=editor.draft_revision;
  const opts={revision:baseRevision,path:'about.html'};
  await assert.rejects(manageSiteProject(2,{...opts,id:editor.id,version:editor.version,action:'source'}),/SITE_NOT_FOUND/);
  await assert.rejects(act(editor,'layout',{...opts,revision:uuid()}),/REVISION_MISMATCH/);
  await assert.rejects(act(editor,'source',{...opts,path:'../about.html'}),/PAGE_NOT_FOUND/);
  const layout=await act(editor,'layout',opts);
  assert.deepEqual(layout.pages,['index.html','about.html']);
  assert.ok(layout.assets['icon.png'].startsWith('data:image/png;base64,'));
  assert.ok(!JSON.stringify(layout).includes('private fixture'));
  assert.equal((await act(editor,'source',opts)).source,original.files['about.html']);
  editor=await registry.updateSiteProject(editor,{},'smoke_passed',editor.id);
  editor=(await act(editor,'approve',{revision:baseRevision})).project;
  const approved=editor;
  editor=(await act(editor,'feedback',{content:'about.html title on mobile'})).project;
  assert.equal(editor.stage,'preview');assert.equal(editor.approved_revision,null);
  await assert.rejects(act(approved,'source',opts),/SITE_CHANGED_RELOAD/);
  const change={files:{'style.css':'main { color: red }'}};
  await assert.rejects(act(editor,'build',{baseRevision:uuid(),build:change}),/REVISION_MISMATCH/);
  await assert.rejects(act(editor,'build',{baseRevision,build:{...change,login:false}}),/FILE_CHANGES_REQUIRED/);
  editor=(await act(editor,'build',{baseRevision,build:change})).project;
  assert.notEqual(editor.draft_revision,baseRevision);
  assert.equal(editor.live_revision,null);
  const changed=await act(editor,'layout',{...opts,revision:editor.draft_revision});
  assert.equal(changed.styles['style.css'],change.files['style.css']);
  assert.deepEqual(changed.assets,layout.assets);assert.equal(changed.html,layout.html);
  assert.deepEqual(await act(editor,'layout',opts),layout);
  const manifest=await store.readSiteManifest(editor.id,editor.draft_revision);
  assert.equal(manifest.login,true);assert.deepEqual(manifest.collections,original.collections);
  await assert.rejects(act(editor,'approve',{revision:editor.draft_revision}),/PREVIEW_SMOKE_REQUIRED/);
  await act(editor,'delete');
  // Revision cleanup: fenced against a concurrent backup capture, counts only
  // real removals, and an interrupted run rolls back to a retryable state.
  const latest=row.draft_revision;
  const backupRun=out=>spawnSync('sh',['scripts/backup-sites.sh',out],{env:{...process.env,
    DATABASE_URL:`postgresql://site_fixture@localhost:55439/consistency_fixture?host=${root}/socket`,OUTPUT_DIR:out},encoding:'utf8',timeout:120000});
  const fence=root+'/fenced-backup';
  const held=gate(),resume=gate();
  const removeRevision=store.removeSiteRevision;
  store.removeSiteRevision=async(id,rev)=>{held.release();await resume.promise;return await removeRevision(id,rev);};
  const cleaning=act(row,'cleanup');await held.promise;
  const fenced=backupRun(fence);
  assert.notEqual(fenced.status,0,fenced.stderr);
  assert.match(fenced.stderr,/Site backup failed while opening registry/);
  assert.doesNotMatch(fenced.stdout,/Complete site backup:/);
  assert.deepEqual(readdirSync(fence),[]);
  const pausing=act(row,'pause');
  resume.release();store.removeSiteRevision=removeRevision;
  const done=await cleaning;
  assert.equal(done.removed,1);
  await assert.rejects(pausing,/SITE_CHANGED_RELOAD/);
  assert.ok(!existsSync(releaseDir(row.id,abandoned)));
  assert.ok(existsSync(releaseDir(row.id,first.live_revision)+'/manifest.json'));
  assert.ok(existsSync(releaseDir(row.id,latest)+'/manifest.json'));
  row=done.project;
  const repeat=await act(row,'cleanup');
  assert.equal(repeat.removed,0);assert.equal(repeat.project.version,row.version+1);
  row=repeat.project;
  // Crash after a real file removal but before the registry commit: the row is
  // unchanged and a retry converges without counting phantom removals.
  row=await draft(row,'superseded');const superseded=row.draft_revision;
  row=(await act(row,'revise',{content:'start over'})).project;
  crash(row,'cleanup');
  assert.deepEqual(await get(row),row);
  assert.ok(!existsSync(releaseDir(row.id,superseded)));
  const recovered=await act(row,'cleanup');
  assert.equal(recovered.removed,0);
  row=recovered.project;
  // A complete mixed-project backup and restore of a tree containing a
  // cleaned-up project is covered by site-backup.test.cjs on its own isolated
  // data root; this suite shares DATA_DIR with the release-guards build.
  row=await draft(row,'final');
  // Partially removed tree. Registry must still reserve the slug and reject non-delete operations.
  const remove=store.removeSiteFiles;store.removeSiteFiles=async id=>{await rm(releaseDir(id,row.draft_revision),{recursive:true});throw Error('fixture-cleanup-error');};
  await assert.rejects(act(row,'delete'),/fixture-cleanup-error/);store.removeSiteFiles=remove;
  const pending=await get(row);assert.ok(pending.deleting);assert.equal(await registry.getSiteBySubdomain('fixture'),undefined);
  assert.equal((await publicData()).status,404);
  await assert.rejects(registry.createSiteProject(1,'other','other','fixture'),/SUBDOMAIN_TAKEN/);
  await assert.rejects(act(row,'delete'),/SITE_CHANGED_RELOAD/);await assert.rejects(act(pending,'build'),/SITE_DELETION_PENDING/);
  await assert.rejects(manageSiteProject(1,{action:'delete',id:row.id,version:pending.version}),/EXPLICIT_OWNER_ACTION_REQUIRED/);
  crash(pending,'delete');assert.deepEqual(await get(row),pending);assert.ok(!existsSync(projectDir(row.id)));
  let cleans=0;store.removeSiteFiles=async id=>{cleans++;await remove(id);};
  const retries=await Promise.allSettled([act(pending,'delete'),act(pending,'delete')]);
  assert.equal(retries.filter(r=>r.status==='fulfilled').length,1);assert.equal(cleans,1);
  await assert.rejects(get(row),/SITE_NOT_FOUND/);assert.notEqual((await registry.createSiteProject(1,'replacement','fixture','fixture')).id,row.id);
});
