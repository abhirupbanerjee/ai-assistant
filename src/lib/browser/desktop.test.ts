import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as accessChecks from './access';
import * as routing from './routing';
import * as encryption from '../encryption';

// Exercise the actual server modules without touching the operator's Redis or PostgreSQL.
function load<T>(name: string, dependencies: Record<string,unknown>): T {
  const code = ts.transpileModule(readFileSync('src/lib/browser/'+name+'.ts','utf8'), {
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
  }).outputText;
  const result = {};
  new Function('exports','require',code)(result,(id:string)=> {
    assert.ok(id in dependencies,id);
    return dependencies[id];
  });
  return result as T;
}

async function fixture(cloud = false) {
  const kv = new Map<string,string>();
  const events: unknown[][] = [];
  const controls = { desktopScroll:false, autoEnabled:true, version: 1, org:3, enabled:true, restricted:false, categoryDisabled:false, images:true };
  const redis = {
    multi(){return this;},
    async exec(){},
    setEx(k:string,_ttl:number,v:string){kv.set(k,v);return this;},
    get:(k:string)=>kv.get(k),
    getDel(k:string){const value = kv.get(k);kv.delete(k);return value;},
    del(keys:string[]){for (const k of keys) kv.delete(k);},
    set(k:string,v:string,opts:{NX?:boolean}){
      if (opts.NX ? kv.has(k) : !kv.has(k)) return null;
      kv.set(k,v);return 'OK';
    },
    eval(_script:string,options:{keys:string[];arguments:string[]}) {
      const key = options.keys[0];
      return kv.get(key) === options.arguments[0] && kv.delete(key);
    },
  };
  const db = {
    selectFrom(table:string){
      return {select(){return this;},where(){return this;},innerJoin(){return this;},orderBy(){return this;},
        execute(){
          assert.equal(table,'tool_configs');
          return ['browser_task_start','browser_task_continue'].map(tool_name => ({
            id:tool_name,tool_name,version:String(controls.version),is_enabled:Number(controls.enabled),
            config_json:JSON.stringify({desktopScroll:controls.desktopScroll,autoEnabled:controls.autoEnabled,desktopEnabled:true,cloudEnabled:cloud,allowlist:'example.test',screenshotEnabled:controls.images}),
          }));
        },
        executeTakeFirst(){
          if (table==='browser_sessions') return {state:'observing'};
          if (table==='threads') return {user_id:1,organization_id:3};
          if (table==='thread_source_policies' && controls.restricted) return {policy:'{"mode":"selected"}'};
          if (table.startsWith('thread_categories') && controls.categoryDisabled) return {tool_name:'browser_task_start'};
        }};
    },
  };
  const access = load<typeof import('./policy')>('policy',{
    './routing':routing,'./access':accessChecks,
    './profiles':{liveProfile:()=>assert.fail('Desktop must never access Cloud sign-ins')},
    '../db/kysely': {getReadyDb:async()=>db,sql:(_parts:unknown,...values:unknown[])=>({as(){return 'version';},execute(){events.push(values);}})},
    '../org-membership':{resolveActiveOrganizationIdByUserId:()=>controls.org},
  });
  const desktop = load<typeof import('./desktop')>('desktop',{
    'node:crypto':await import('node:crypto'),'../redis':{getRedisClient:async()=>redis},
    '../encryption':encryption,'./policy':access,'./routing':routing,
  });
  const providers = load<typeof import('./providers')>('providers',{
    './client':{isBrowserWorkerConfigured:()=>cloud,getBrowserWorkerClient:()=>({})},'./routing':routing,'./policy':access,'./desktop':desktop,
  });
  return {desktop,providers,kv,events,controls,access};
}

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
