import test from 'node:test';
import assert from 'node:assert/strict';
import * as routing from './routing';
import { fixture } from './desktop-fixture';

test('desktop on a cloud-disabled deployment enforces ownership, tenant, policy and a live grant',async t=>{
  const original = process.env.DATA_SOURCE_ENCRYPTION_KEY;
  process.env.DATA_SOURCE_ENCRYPTION_KEY = 'ab'.repeat(32);
  t.after(()=>{ if (original === undefined) delete process.env.DATA_SOURCE_ENCRYPTION_KEY; else process.env.DATA_SOURCE_ENCRYPTION_KEY=original; });
  const {desktop,providers,kv,events,controls}=await fixture();
  const share={origin:'https://example.test',title:'Reviewed page title',text:'private page text',image:'data:image/jpeg;base64,/9j/TEST',tab:'tab-1'};
  const cancelled=await desktop.challenge(1,'thread','test@example.test');
  await desktop.disconnect(1,'thread',cancelled.id);
  await assert.rejects(desktop.approve(cancelled.code,share));
  const {id,code}=await desktop.challenge(1,'thread','test@example.test');
  await assert.rejects(desktop.inspectPair(code,'https://other.test'));
  assert.equal((await desktop.inspectPair(code,share.origin)).recipient,'test@example.test');
  const {secret}=await desktop.approve(code,share);
  await assert.rejects(desktop.approve(code,share));
  assert.doesNotMatch([...kv.values()].join(' '),/private page text|base64/);
  const session = {sessionId:'sess',threadId:'thread',organizationId:3,state:'observing',provider:'desktop',grantId:id} as const;
  const read = () => providers.command(1, {...session,task:null,routeReason:null,currentUrl:null,pageTitle:null,
    pendingCheckpoint:null,expiresAt:null,createdAt:'',updatedAt:''},{type:'observe'},true);
  const snapshot = (await read()).observation;
  assert.equal(snapshot?.text,share.text);
  assert.equal(snapshot?.title,share.title);
  await assert.rejects(desktop.ownedGrant(2,'thread',id));
  await assert.rejects(desktop.ownedGrant(1,'another',id));
  controls.org=4; await assert.rejects(read()); controls.org=3;
  controls.categoryDisabled=true; await assert.rejects(read()); controls.categoryDisabled=false;
  controls.restricted=true; await assert.rejects(read()); controls.restricted=false;
  controls.images=false; assert.equal((await read()).observation?.screenshotDataUrl,undefined);
  await assert.rejects(desktop.pulse(id,'invalid',true));
  const scope = {userId:1,threadId:'thread',organizationId:3};
  await assert.rejects(desktop.requestDesktopStep({...scope,userId:2},id,0));
  await assert.rejects(desktop.requestDesktopStep(scope,id,1601));
  await desktop.requestDesktopStep(scope,id,0);
  const focus = await desktop.pulse(id,secret,false);
  assert.equal(focus?.deltaY,0);
  await assert.rejects(desktop.requestDesktopStep(scope,id,300));
  assert.equal(await desktop.pulse(id,secret,false,{token:focus!.token,allow:false}),undefined);
  const scroll = (expectedRevision:string) => providers.command(1, {...session,task:null,routeReason:null,currentUrl:null,pageTitle:null,
    pendingCheckpoint:null,expiresAt:null,createdAt:'',updatedAt:''},{type:'scroll',expectedRevision,deltaY:-300});
  await assert.rejects(scroll(id));
  controls.desktopScroll = true;
  await assert.rejects(scroll('wrong-grant'));
  const queued = await scroll(id);
  assert.equal(queued.success,true);
  assert.equal(queued.checkpoint,null);
  assert.match(queued.message!,/queued/);
  assert.equal(queued.observation,undefined);
  const step = await desktop.pulse(id,secret,false);
  const decision = {token:step!.token,allow:true};
  assert.equal((await desktop.pulse(id,secret,false,decision))?.deltaY,-300);
  await assert.rejects(desktop.pulse(id,secret,false,decision));
  await desktop.pulse(id,secret,false);
  kv.delete('browser:desktop:'+id+':live');
  await assert.rejects(read());
  await assert.rejects(desktop.pulse(id,secret,false));
  await desktop.pulse(id,secret,true);
  assert.equal(kv.size,0);
  assert.doesNotMatch(JSON.stringify(events),/private page text|base64|test@example.test/);
  assert.ok(events.some(event=>event.includes('denied')));
});


test('a policy update invalidates pending and approved desktop shares, including between heartbeats', async t => {
  const original = process.env.DATA_SOURCE_ENCRYPTION_KEY;
  process.env.DATA_SOURCE_ENCRYPTION_KEY = 'ab'.repeat(32);
  t.after(()=>{ if (original === undefined) delete process.env.DATA_SOURCE_ENCRYPTION_KEY; else process.env.DATA_SOURCE_ENCRYPTION_KEY=original; });
  const {desktop,controls,kv} = await fixture();
  const pair = () => desktop.challenge(1,'thread','test@example.test');
  const share = {origin:'https://example.test',text:'reviewed snapshot'};
  const pending = await pair();
  const current = await desktop.approve((await pair()).code,share);
  const active = await desktop.approve((await pair()).code,share);
  controls.enabled = false;
  controls.version++;
  await assert.rejects(desktop.pulse(current.id,current.secret,false));
  controls.enabled = true;
  controls.version++;
  await assert.rejects(desktop.inspectPair(pending.code,share.origin));
  await assert.rejects(desktop.approve(pending.code,share));
  await assert.rejects(desktop.ownedGrant(1,'thread',current.id));
  await assert.rejects(desktop.ownedGrant(1,'thread',active.id));
  await assert.rejects(desktop.pulse(active.id,active.secret,false));
  assert.equal(kv.size,0);
  const fresh = await desktop.approve((await pair()).code,share);
  await desktop.pulse(fresh.id,fresh.secret,false);
});

test('cloud interaction requires explicit readOnly false even for older configurations', async () => {
  const {providers,access} = await fixture(true);
  const p = await access.policy(1,'thread','cloud');
  const session = {sessionId:'sess',provider:'cloud'} as Parameters<typeof providers.adapter>[1];
  for (const config of [{},{desktopEnabled:false},{readOnly:true},{readOnly:'false'},{readOnly:null}]) {
    const adapter = providers.adapter({...p,config},session);
    assert.deepEqual(adapter.capabilities,['observe','navigate']);
    await assert.rejects(adapter.execute({type:'click',selector:'button'},false),/disabled by policy/);
  }
  assert.ok(providers.adapter({...p,config:{readOnly:false}},session).capabilities.includes('click'));
});

test('disabling Auto leaves explicit providers available and rejects a stale shared selection', async () => {
  const {access,controls} = await fixture(true);
  assert.equal((await access.chatBrowser({})).selectedBrowser,'auto');
  assert.equal((await access.chatBrowser({browserMode:'off'})).webSearchEnabled,true);
  assert.equal((await access.chatBrowser({browserMode:'cloud',webSearchEnabled:false})).webSearchEnabled,false);
  assert.equal((await access.chatBrowser({webSearchEnabled:true,sourcePolicy:{webEnabled:false}})).webSearchEnabled,false);
  controls.autoEnabled = false;
  assert.equal((await access.chatBrowser({})).selectedBrowser,'off');
  assert.equal((await access.chatBrowser({browserMode:'cloud'})).selectedBrowser,'cloud');
  const blocked = await access.chatBrowser({browserMode:'auto',desktopGrant:'old'});
  assert.ok(blocked.error);
  assert.equal(blocked.desktopGrant,undefined);
  assert.equal((await access.chatBrowser({browserMode:'desktop',desktopGrant:'new'})).desktopGrant,'new');
});

test('agent cannot use owner controls, raw keys or unversioned actions',async()=>{
  const {providers:{validAction}} = await fixture(true);
  const expectedRevision='revision';
  assert.ok(validAction({type:'scroll',deltaY:300,expectedRevision}));
  assert.ok(validAction({type:'key',key:'Tab',expectedRevision}));
  for (const action of [{type:'scroll',deltaY:1601},{type:'key',key:'Enter'},{type:'approve'},
      {type:'upload'},{type:'download'},{type:'newTab'},{type:'pause'},{type:'wait'}]) {
    assert.equal(validAction({...action,expectedRevision}),false);
  }
  assert.equal(validAction({type:'click',selector:'button'}),false);
});

test('temporary exact Desktop access needs the owner decision and never changes Cloud',async t=>{
  const oldKey=process.env.DATA_SOURCE_ENCRYPTION_KEY;
  process.env.DATA_SOURCE_ENCRYPTION_KEY='ab'.repeat(32);
  t.after(()=>{ if (oldKey===undefined) delete process.env.DATA_SOURCE_ENCRYPTION_KEY; else process.env.DATA_SOURCE_ENCRYPTION_KEY=oldKey; });
  const {desktop,controls,events,access,kv}=await fixture(true);
  const origin='https://www.facebook.com';
  const share={origin,text:'Nassau 2016 car'};
  const scope={userId:1,threadId:'thread',organizationId:3};
  const pair=(host?:string)=>desktop.challenge(1,'thread','owner@example.test',host);
  const decide=(id:string,choice='once')=>desktop.decideSite(1,'thread',id,origin,choice);
  await assert.rejects(pair(origin));
  controls.role='super_admin';
  for (const url of ['http://www.facebook.com','https://www.facebook.com/foo',origin+':444','https://127.0.0.1',
    'https://[::1]','https://intranet','https://foo.local','https://a@www.facebook.com','https://*.facebook.com']) {
    await assert.rejects(pair(url),url);
  }
  const first=await pair(origin);
  assert.equal(first.site?.state,'pending');
  await assert.rejects(desktop.approve(first.code,share));
  const denied=await pair();
  const requested=await desktop.inspectPair(denied.code,origin);
  assert.deepEqual(requested,{pending:true,origin,until:denied.until});
  await assert.rejects(desktop.desktopStatus(2,'thread',denied.id));
  await assert.rejects(desktop.decideSite(2,'thread',denied.id,origin,'once'));
  await assert.rejects(desktop.decideSite(1,'other',denied.id,origin,'once'));
  await assert.rejects(desktop.decideSite(1,'thread',denied.id,'https://other.com','once'));
  await assert.rejects(decide(denied.id,'permanent'));
  await decide(denied.id,'deny');
  await assert.rejects(desktop.inspectPair(denied.code,origin));
  await assert.rejects(desktop.approve(denied.code,share));
  const approved=await pair(origin);
  await decide(approved.id);
  await assert.rejects(decide(approved.id,'minutes'));
  await assert.rejects(desktop.inspectPair(approved.code,'https://m.facebook.com'));
  await assert.rejects(desktop.approve(approved.code,{origin:'https://example.test'}));
  const once=await pair(origin);
  await decide(once.id);
  const {id,secret,expires}=await desktop.approve(once.code,share);
  assert.ok(expires<=Date.now()+300000);
  assert.equal((await desktop.readDesktop(scope,id,false,'task-a')).observation.text,share.text);
  await assert.rejects(desktop.readDesktop(scope,id,false,'task-b'));
  await desktop.readDesktop(scope,id,false,'task-a');
  await assert.rejects(desktop.ownedGrant(1,'other',id));
  const cloud=await access.policy(1,'thread','cloud');
  assert.deepEqual(cloud.domains,['example.test']);
  // Cloud accepts public HTTPS independently of the reviewed Desktop grant.
  assert.equal(cloud.origin(origin),origin);
  assert.deepEqual(cloud.publicWeb,{blockedHosts:[],threatFeed:true});
  await desktop.disconnect(1,'thread',id);
  await assert.rejects(desktop.pulse(id,secret,false));
  controls.role='user';
  controls.temporaryDesktopAccess=true;
  controls.temporaryDesktopHosts='amazon.com';
  await assert.rejects(pair(origin));
  controls.temporaryDesktopHosts='www.facebook.com';
  const changed=await pair(origin);
  controls.version++;
  await assert.rejects(decide(changed.id));
  await desktop.disconnect(1,'thread',changed.id);
  const longer=await pair();
  await desktop.inspectPair(longer.code,origin);
  await decide(longer.id,'minutes');
  const live=await desktop.approve(longer.code,share);
  assert.ok(live.expires>Date.now()+890000 && live.expires<=Date.now()+900000);
  assert.equal((await desktop.desktopStatus(1,'thread',live.id)).temporary,'minutes');
  const now=Date.now;
  try {
    Date.now=()=>live.expires;
    await assert.rejects(desktop.readDesktop(scope,live.id,false,'task'));
  } finally { Date.now=now; }
  controls.org=4;
  await assert.rejects(desktop.ownedGrant(1,'thread',live.id));
  assert.equal(kv.size,0);
  for (const event of ['requested','allowed_once','allowed_15min','denied']) {
    assert.ok(events.some(row=>row.includes('site') && row.includes(event) && row.includes(origin)));
  }
  assert.doesNotMatch(JSON.stringify(events),/owner@example|Nassau|marketplace\/item/);
});

test('explicit Desktop requests propose an origin and exclude unrelated searches',()=>{
  const target=routing.requestedDesktopOrigin;
  assert.equal(target('goto facebook marketplace and identify good quality cars in Nassau'),'https://www.facebook.com');
  assert.equal(target('Visit https://www.amazon.com/dp/SAMPLE?ref=private','desktop'),'https://www.amazon.com');
  for (const text of ['What is Facebook Marketplace?', 'Do not search Facebook Marketplace','No tools. Compare Facebook Marketplace ads',
    'Search online for https://example.com', 'Use desktop browser to visit https://127.0.0.1']) assert.equal(target(text),undefined);
  for (const mode of ['off','cloud'] as const) assert.equal(target('Search Facebook Marketplace',mode),undefined);
});

test('automatic pairing follows only the signed-in owner’s latest pending request and fixed deadline',async t=>{
  const original=process.env.DATA_SOURCE_ENCRYPTION_KEY;
  process.env.DATA_SOURCE_ENCRYPTION_KEY='ab'.repeat(32);
  const now=Date.now;
  t.after(()=>{
    Date.now=now;
    if (original===undefined) delete process.env.DATA_SOURCE_ENCRYPTION_KEY;
    else process.env.DATA_SOURCE_ENCRYPTION_KEY=original;
  });
  const {desktop,controls,kv}=await fixture();
  controls.role='super_admin';
  const origin='https://www.facebook.com';
  const start=now();
  Date.now=()=>start;
  const pair=()=>desktop.challenge(1,'thread','owner@example.test',origin);
  const find=()=>desktop.findDesktopPair(1);
  await assert.rejects(find());
  const older=await pair(), current=await pair();
  assert.equal(current.until,start+900000);
  assert.ok(![...kv.values()].join('').includes(current.code));
  await desktop.disconnect(1,'thread',older.id);
  await assert.rejects(desktop.findDesktopPair(2));
  controls.org=4;
  await assert.rejects(find());
  controls.org=3;
  controls.restricted=true;
  await assert.rejects(find());
  controls.restricted=false;
  Date.now=()=>current.until-1000;
  assert.deepEqual(await find(),{code:current.code,reference:current.id.slice(0,8),origin,until:current.until});
  await desktop.decideSite(1,'thread',current.id,origin,'minutes');
  assert.equal((await find()).until,current.until);
  Date.now=()=>current.until;
  await assert.rejects(find());
  await assert.rejects(desktop.inspectPair(current.code,origin));
  await assert.rejects(desktop.approve(current.code,{origin}));
  const denied=await pair();
  await desktop.decideSite(1,'thread',denied.id,origin,'deny');
  await assert.rejects(find());
  const changed=await pair();
  controls.version++;
  await assert.rejects(find());
  await desktop.disconnect(1,'thread',changed.id);
  const once=await pair();
  await desktop.decideSite(1,'thread',once.id,origin,'once');
  Date.now=()=>once.until-1000;
  const grant=await desktop.approve((await find()).code,{origin});
  assert.equal(grant.expires,Date.now()+300000);
  await assert.rejects(find());
  await desktop.disconnect(1,'thread',once.id);
  assert.equal(kv.size,0);
});

test('large Marketplace previews survive a read, reject overflow and keep ordinary pages bounded',async t=>{
  const original=process.env.DATA_SOURCE_ENCRYPTION_KEY;
  process.env.DATA_SOURCE_ENCRYPTION_KEY='ab'.repeat(32);
  t.after(()=>{if (original===undefined) delete process.env.DATA_SOURCE_ENCRYPTION_KEY; else process.env.DATA_SOURCE_ENCRYPTION_KEY=original;});
  const {desktop,controls,kv}=await fixture();
  controls.role='admin';
  const origin='https://www.facebook.com';
  async function share(text:string,marketplace:boolean,site=origin) {
    const pair=await desktop.challenge(1,'thread','owner@example.test',site);
    if (pair.site) await desktop.decideSite(1,'thread',pair.id,site,'minutes');
    return desktop.approve((await desktop.findDesktopPair(1)).code,{origin:site,text,marketplace});
  }
  await assert.rejects(share('x'.repeat(12001),true,'https://example.test'));
  await assert.rejects(share('x'.repeat(12001),false));
  await assert.rejects(share('x'.repeat(64001),true));
  const text='x'.repeat(63990)+'last entry';
  const grant=await share(text,true);
  await assert.rejects(desktop.findDesktopPair(1));
  const read=await desktop.readDesktop({threadId:'thread',organizationId:3,userId:1},grant.id,false);
  assert.equal(read.observation.text,text);
  await desktop.disconnect(1,'thread',grant.id);
  assert.equal(kv.size,0);
});

test('public Cloud starts and resumes with no host list and rejects stale policies',async()=>{
  const {access,controls}=await fixture(true);
  controls.allowlist='';
  const session={sessionId:'sess',provider:'cloud',organizationId:3,threadId:'thread',state:'observing'} as Parameters<typeof access.policy>[4];
  const start=()=>access.policy(1,'thread','cloud');
  const resume=()=>access.policy(1,'thread','cloud',true,session);
  for (const p of [await start(),await resume()]) {
    assert.deepEqual(p.publicWeb,{blockedHosts:[],threatFeed:true});
    assert.equal(p.origin('https://ai.abhirup.app/path'),'https://ai.abhirup.app');
    for (const url of ['http://site.test','https://localhost','https://host.internal','https://user@site.test',
      'https://site.test:444','https://169.254.169.254','https://127.0.0.1']) assert.throws(()=>p.origin(url));
  }
  await assert.rejects(access.policy(1,'thread','desktop'));
  controls.allowlist='ai.abhirup.app';
  controls.champBlockedHosts='abhirup.app';
  const p=await start();
  assert.throws(()=>p.origin('https://ai.abhirup.app'));
  assert.equal(p.origin('https://otherabhirup.app'),'https://otherabhirup.app');
  await assert.rejects(resume(),/policy changed/);
});
