import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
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

async function fixture() {
  const kv = new Map<string,string>();
  const events: unknown[][] = [];
  const controls = { org:3, enabled:true, restricted:false, categoryDisabled:false, images:true };
  const redis = {
    multi(){return this;},
    async exec(){},
    setEx(k:string,_ttl:number,v:string){kv.set(k,v);return this;},
    get:(k:string)=>kv.get(k),
    getDel(k:string){const value = kv.get(k);kv.delete(k);return value;},
    del(keys:string[]){for (const k of keys) kv.delete(k);},
    set(k:string,v:string){if (!kv.has(k)) return null;kv.set(k,v);return 'OK';},
  };
  const db = {
    selectFrom(table:string){
      return {select(){return this;},where(){return this;},innerJoin(){return this;},
        executeTakeFirst(){
          if (table==='threads') return {user_id:1,organization_id:3};
          if (table==='thread_source_policies' && controls.restricted) return {policy:'{"mode":"selected"}'};
          if (table.startsWith('thread_categories') && controls.categoryDisabled) return {tool_name:'browser_task_start'};
        }};
    },
  };
  const access = load<typeof import('./policy')>('policy',{
    './routing':routing,
    '../db/kysely': {getReadyDb:async()=>db,sql:(_parts:unknown,...values:unknown[])=>({execute(){events.push(values);}})},
    '../org-membership':{resolveActiveOrganizationIdByUserId:()=>controls.org},
    '../db/compat/tool-config':{getToolConfig:()=>({isEnabled:controls.enabled,
      config:{desktopEnabled:true,cloudEnabled:false,allowlist:'example.test',screenshotEnabled:controls.images}})},
  });
  const desktop = load<typeof import('./desktop')>('desktop',{
    'node:crypto':await import('node:crypto'),'../redis':{getRedisClient:async()=>redis},
    '../encryption':encryption,'./policy':access,'./routing':routing,
  });
  const providers = load<typeof import('./providers')>('providers',{
    './client':{isBrowserWorkerConfigured:()=>false},'./routing':routing,'./policy':access,'./desktop':desktop,
  });
  return {desktop,providers,kv,events,controls};
}

test('desktop on a cloud-disabled deployment enforces ownership, tenant, policy and a live grant',async t=>{
  const original = process.env.DATA_SOURCE_ENCRYPTION_KEY;
  process.env.DATA_SOURCE_ENCRYPTION_KEY = 'ab'.repeat(32);
  t.after(()=>{ if (original === undefined) delete process.env.DATA_SOURCE_ENCRYPTION_KEY; else process.env.DATA_SOURCE_ENCRYPTION_KEY=original; });
  const {desktop,providers,kv,events,controls}=await fixture();
  const share={origin:'https://example.test',text:'private page text',image:'data:image/jpeg;base64,/9j/TEST',tab:'tab-1'};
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
  assert.equal((await read()).observation?.text,share.text);
  await assert.rejects(desktop.ownedGrant(2,'thread',id));
  await assert.rejects(desktop.ownedGrant(1,'another',id));
  controls.org=4; await assert.rejects(read()); controls.org=3;
  controls.categoryDisabled=true; await assert.rejects(read()); controls.categoryDisabled=false;
  controls.restricted=true; await assert.rejects(read()); controls.restricted=false;
  controls.enabled=false; await assert.rejects(read()); controls.enabled=true;
  controls.images=false; assert.equal((await read()).observation?.screenshotDataUrl,undefined);
  await assert.rejects(desktop.pulse(id,'invalid',true));
  await desktop.pulse(id,secret,false);
  kv.delete('browser:desktop:'+id+':live');
  await assert.rejects(read());
  await assert.rejects(desktop.pulse(id,secret,false));
  await desktop.pulse(id,secret,true);
  assert.equal(kv.size,0);
  assert.doesNotMatch(JSON.stringify(events),/private page text|base64|test@example.test/);
  assert.ok(events.some(event=>event.includes('denied')));
});
