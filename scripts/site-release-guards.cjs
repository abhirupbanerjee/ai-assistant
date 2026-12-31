// Run only inside the disposable --full harness. Simulate registry CAS and the
// worker transport; real management code, revision files, login sessions and SQLite.
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const db = require('../src/lib/db/compat/site-runtime');
const {saveSiteBuild} = require('../src/lib/site-hosting/store');
const {smokeStatus} = require('../src/lib/site-hosting/lifecycle-policy');

test('owner-only versioned smoke reservation, authenticated runtime, redaction and stale completion', async () => {
  // This fixture mocks a standalone thread. The project continuity suite uses real project scopes.
  Object.assign(process.env, {PRIVATE_PROJECTS_ENABLED:'false', SITE_HOSTING_ENABLED:'true', SITE_BASE_URL:'https://sites.example.test', NEXTAUTH_URL:'https://app.example.test', SITE_SIGNING_SECRET:'x'.repeat(40)});
  const id = randomUUID();
  const {manifest, revision} = await saveSiteBuild(id, {files:{'index.html':'<main>Protected</main>','about.html':'<main>About</main>'},login:true,collections:[{name:'notes',access:'private',seed:[]}]});
  db.initializeSiteDatabase(id,manifest,revision);
  let row = {id, subdomain:'notes', version:1, seed_epoch:0, stage:'preview', draft_revision:revision, approved_revision:null, live_revision:null, history_json:'[]'};
  function mock(path, exports) { const key = require.resolve(path); require.cache[key] = {id:key, filename:key, loaded:true, exports}; }
  mock('../src/lib/db/compat', {...db, getSiteProject: async () => ({...row}), getSiteBySubdomain:async () => row,
    getToolConfig:async () => ({isEnabled:true}), getThreadOwner:async () => ({user_id:1}), getUserByEmail:async () => ({id:1}),
    withSiteStorageLock:async (old,work) => work((...args) => require('../src/lib/db/compat').updateSiteProject(old,...args)),
    updateSiteProject:async (old,patch,action,note) => {
      if (old.version !== row.version) throw Error('SITE_CHANGED_RELOAD');
      const history = JSON.parse(row.history_json); history.push({action,note,revision:patch.draft_revision ?? row.draft_revision});
      return row = {...row,...patch,version:row.version+1,history_json:JSON.stringify(history)};
    }});
  mock('../src/lib/request-context', {getRequestContext:() => ({userId:'test',threadId:'test'})});
  const {siteProjectTool} = require('../src/lib/tools/site-project');
  const {manageSiteProject} = require('../src/lib/site-hosting/lifecycle');
  const {serveSite} = require('../src/lib/site-hosting/runtime');
  const {NextRequest} = require('next/server');
  const act = (action, extra = {}) => manageSiteProject(1,{id,version:row.version,revision,action,...extra},true);
  for (const action of ['verify','approve','deploy','preview','layout']) {
    const chat = await siteProjectTool.execute({id,version:row.version,revision,action,ownerAction:true});
    assert.equal(JSON.parse(chat).code,'EXPLICIT_OWNER_ACTION_REQUIRED');
  }
  await act('preview');
  await assert.rejects(act('approve',{status:'passed'}),/PREVIEW_SMOKE_REQUIRED/);
  await act('verify'); assert.equal(smokeStatus(row),'not_run');
  process.env.BROWSER_WORKER_SHARED_SECRET = 'synthetic-worker-key';
  process.env.BROWSER_WORKER_URL = 'http://worker.invalid';
  let last, respond = job => ({...job,status:'passed'});
  global.fetch = async (_url,init) => { last = JSON.parse(init.body); return Response.json(await respond(last)); };
  respond = job => ({id,revision,run:job.run,status:'not_run',reason:'host'});
  const unavailable = await act('verify');
  assert.match(unavailable.check.message,/preview host/);
  assert.equal(smokeStatus(unavailable.project),'not_run');
  await assert.rejects(act('approve'),/PREVIEW_SMOKE_REQUIRED/);
  respond = job => ({id,revision,run:job.run,status:'not_run',reason:'SYNTHETIC_DO_NOT_PERSIST'});
  assert.ok(!JSON.stringify(await act('verify')).includes('SYNTHETIC_DO_NOT_PERSIST'));
  respond = async job => {
    const host = new URL(job.origin).host;
    const visit = (path, signedIn, method='GET') => serveSite(new NextRequest(job.origin+path,{method,headers:{host,origin:job.origin,'x-hosted-site-path':path,cookie:`site-preview=${job.preview}`+(signedIn?`; site-session=${job.session}`:'')}}),'notes');
    assert.equal((await visit('/',false)).status,401);
    assert.equal(await (await visit('/',true)).text(),'<main>Protected</main>');
    assert.equal(await (await visit('/about',true)).text(),'<main>About</main>');
    assert.deepEqual(await (await visit('/__site/me',true)).json(),{authenticated:true,preview:true});
    assert.deepEqual(await (await visit('/__site/data/notes',true)).json(),{records:[]});
    assert.equal((await visit('/__site/data/notes',true,'POST')).status,403);
    return {id,revision,run:job.run,status:'passed',diagnostic:'SYNTHETIC_DO_NOT_PERSIST'};
  };
  const {project} = await act('verify'); assert.equal(smokeStatus(project),'passed');
  assert.equal(db.siteSession(id,last.session,revision),null);
  for (const sentinel of [last.session,last.preview,process.env.BROWSER_WORKER_SHARED_SECRET,'SYNTHETIC_DO_NOT_PERSIST']) assert.ok(!JSON.stringify(project).includes(sentinel));
  assert.equal(smokeStatus({...project,id:randomUUID()}),'not_run');
  await act('approve'); assert.equal(row.live_revision,null);
  const approvedVersion = row.version;
  for (const [change, expected] of [
    [{run:randomUUID()}, 'not_run'], [{revision:randomUUID()}, 'not_run'], [{id:randomUUID()}, 'not_run'],
    [{status:'SYNTHETIC_DO_NOT_PERSIST'}, 'failed'], [{status:'failed'}, 'failed'],
  ]) {
    respond = job => ({id,revision,run:job.run,status:'passed',...change});
    const {check} = await act('verify');
    assert.equal(check.status,expected);
    assert.equal(smokeStatus(row),expected);
    assert.equal(row.approved_revision,null);
    assert.equal(db.siteSession(id,last.session,revision),null);
    await assert.rejects(act('approve'),/PREVIEW_SMOKE_REQUIRED/);
  }
  respond = () => { throw Error('SYNTHETIC_DO_NOT_PERSIST'); };
  await act('verify'); assert.equal(smokeStatus(row),'not_run'); assert.ok(!row.history_json.includes('SYNTHETIC_DO_NOT_PERSIST'));
  await assert.rejects(act('deploy',{version:approvedVersion}),/SITE_CHANGED_RELOAD/);
  await assert.rejects(act('approve'),/PREVIEW_SMOKE_REQUIRED/);
  // A legacy approval is not evidence, even in the deploy stage.
  row = {...row,stage:'deploy',approved_revision:revision};
  await assert.rejects(act('deploy'),/PREVIEW_SMOKE_REQUIRED/);
  let finish, entered;
  const started = new Promise(r => entered=r);
  respond = job => new Promise(r => { finish=() => r({id,revision,run:job.run,status:'passed'}); entered(); });
  const late = act('verify'); await started;
  await assert.rejects(act('approve'),/PREVIEW_SMOKE_REQUIRED/);
  await act('build',{build:{files:{'index.html':'<!doctype html><html><body><nav>Home</nav><main>Replacement</main></body></html>'}}}); finish();
  await assert.rejects(late,/SITE_CHANGED_RELOAD/); assert.equal(smokeStatus(row),'not_run');
  assert.notEqual(row.draft_revision,revision); assert.equal(row.live_revision,null);
  const newRevision = row.draft_revision;
  respond = job => ({id,revision:newRevision,run:job.run,status:'passed'});
  await act('verify',{revision:newRevision});
  await act('feedback',{content:'smoke_passed'});
  await assert.rejects(act('approve',{revision:newRevision}),/PREVIEW_SMOKE_REQUIRED/);
  await act('verify',{revision:newRevision});
  await act('approve',{revision:newRevision}); assert.equal(row.live_revision,null);
  await act('deploy'); assert.equal(row.live_revision,newRevision);
});
