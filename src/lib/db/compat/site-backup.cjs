// Operational companion to backup-sites.sh. Do not log connection strings, SQL or site data.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Client } = require('pg');
const Database = require('better-sqlite3');
const stage = process.argv[2];
const root = path.resolve(process.env.DATA_DIR, 'sites');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
let step = 'opening registry';
function need(ok) { if (!ok) throw Error(); }
function command(bin, args, env = process.env) {
  need(spawnSync(bin, args, {env, stdio:'ignore'}).status === 0);
}
function regular(file) {
  need(fs.realpathSync(file) === file && fs.statSync(file).isFile());
}
function destination(area, rel) {
  const file = path.join(stage, area, 'sites', rel);
  fs.mkdirSync(path.dirname(file), {recursive:true});
  return file;
}
function immutable(rel) {
  const source = path.join(root, rel);
  regular(source);
  fs.copyFileSync(source, destination('immutable', rel), fs.constants.COPYFILE_EXCL);
}
async function snapshot(rel) {
  step = `snapshotting ${rel}`;
  const source = path.join(root, rel);
  regular(source);
  const target = destination('databases', rel);
  const db = new Database(source, {readonly:true, fileMustExist:true});
  try { await db.backup(target); } finally { db.close(); }
  const copy = new Database(target, {fileMustExist:true});
  try {
    // Standalone snapshot, no sidecars needed at restore time.
    copy.pragma('journal_mode = DELETE');
    need(copy.pragma('integrity_check', {simple:true}) === 'ok');
    copy.prepare('select id from records limit 0').all();
  } finally { copy.close(); }
}
async function backup() {
  const url = new URL(process.env.DATABASE_URL);
  need(['postgresql:', 'postgres:'].includes(url.protocol) && url.pathname.length > 1);
  const client = new Client({connectionString:url.href, connectionTimeoutMillis:10000});
  await client.connect();
  try {
    // EXCLUSIVE still permits reads/pg_dump, but fences row-locking builds,
    // deletion and release activation. The exported snapshot binds the dump to this inventory.
    await client.query("BEGIN; SET LOCAL lock_timeout='5s'; LOCK TABLE public.site_projects IN EXCLUSIVE MODE");
    const {rows} = await client.query('SELECT id,draft_revision,approved_revision,live_revision,history_json,deleting,storage_checkpoint,revision_inventory FROM public.site_projects');
    need(rows.length > 0);
    const snap = (await client.query('SELECT pg_export_snapshot() AS id')).rows[0].id;
    step = 'dumping registry (pg_dump required)';
    const env = {...process.env};
    if (url.password || url.searchParams.has('password')) env.PGPASSWORD = url.searchParams.get('password') ?? decodeURIComponent(url.password);
    url.password = ''; url.searchParams.delete('password');
    const dump = path.join(stage, 'site_projects.sql');
    command('pg_dump', ['-w','--lock-wait-timeout=5s','--snapshot',snap,'--data-only','--table=public.site_projects','--file',dump,'--dbname',url.href], env);
    // Plain pg_dump escapes embedded newlines in COPY rows. Count without
    // logging or loading registry contents into memory as a single string.
    let copying = false, ended = false, count = 0;
    const lines = require('node:readline').createInterface({input:fs.createReadStream(dump), crlfDelay:Infinity});
    for await (const line of lines) {
      if (copying) {
        if (line === '\\.') { copying = false; ended = true; } else count++;
      } else if (line.startsWith('COPY public.site_projects (') && line.endsWith(' FROM stdin;')) copying = true;
    }
    need(ended && !copying && count === rows.length);
    step = 'checking registry against sites directory';
    need(fs.realpathSync(root) === root);
    const dirs = fs.readdirSync(root);
    const ids = new Set(rows.map(r => r.id));
    need(dirs.length && dirs.every(id => ids.has(id)));
    let revisions = 0;
    for (const row of rows) {
      const {id} = row;
      need(uuid.test(id) && !row.deleting);
      const history = JSON.parse(row.history_json);
      const releases = history.filter(e => ['deployed','rolled_back'].includes(e.action));
      const retained = JSON.parse(row.revision_inventory);
      need(retained && typeof retained === 'object' && !Array.isArray(retained) && Object.values(retained).every(v => typeof v === 'boolean'));
      const required = [...Object.keys(retained),row.live_revision,row.draft_revision,row.approved_revision,...releases.map(e => e.revision)].filter(Boolean);
      if (!dirs.includes(id)) { need(!required.length && row.storage_checkpoint === 'unbuilt'); continue; } // registry-only plan
      step = `checking revisions of ${id}`;
      const revs = fs.readdirSync(path.join(root,id,'revisions'));
      // The storage checkpoint never overrides active or retained releases.
      need(required.every(rev => revs.includes(rev)));
      // Preserve the empty directory in the archive so a restore recreates it
      // and the restored tree stays a valid input for the next backup.
      if (!revs.length) {
        need(row.storage_checkpoint === 'cleaned' || row.storage_checkpoint === 'unbuilt');
        fs.mkdirSync(path.join(stage,'databases','sites',id,'revisions'),{recursive:true});
      }
      if (row.live_revision || fs.existsSync(path.join(root,id,'site.sqlite'))) await snapshot(`${id}/site.sqlite`);
      for (const rev of revs) {
        step = `checking immutable files of ${id}`;
        need(uuid.test(rev));
        const dir = `${id}/revisions/${rev}`;
        immutable(`${dir}/manifest.json`);
        const {files} = JSON.parse(fs.readFileSync(path.join(stage,'immutable/sites',dir,'manifest.json'),'utf8'));
        need(Array.isArray(files) && files.includes('index.html'));
        for (const file of files) {
          need(typeof file === 'string' && file.split('/').every(p => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(p)) && /\.(html|css|js|json|txt|png|jpg|jpeg|webp|gif|ico|woff2)$/.test(file));
          immutable(`${dir}/files/${file}`);
        }
        await snapshot(`${dir}/preview.sqlite`);
        revisions++;
      }
    }
    need(revisions > 0);
    await client.query('COMMIT');
  } finally { await client.end(); }
  step = 'archiving immutable files';
  command('tar',['-czf',path.join(stage,'immutable.tar.gz'),'-C',path.join(stage,'immutable'),'sites']);
}
backup().catch(() => { console.error(`Site backup failed while ${step}.`); process.exitCode = 1; });
