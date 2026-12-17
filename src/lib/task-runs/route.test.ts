import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as origin from '../http-origin';
import * as http from '../site-hosting/http';
import * as site from '../site-hosting/policy';
import * as routing from '../browser/routing';

test('task endpoints authenticate the owner and reject cross-site, embedded and oversized mutations',async()=>{
  let loggedIn=false;
  const actors:number[]=[];
  const modules:Record<string,unknown>={
    '@/lib/auth':{getCurrentUser:async()=>loggedIn ? {email:'fixture@test'} : null},
    '@/lib/db/compat':{getUserByEmail:async()=>({id:42})},
    '@/lib/http-origin':origin, '@/lib/site-hosting/http':http,
    '@/lib/site-hosting/policy':site, '@/lib/browser/routing':routing,
    '@/lib/db/kysely':{getReadyDb:async()=>({})},
    '@/lib/task-runs/scheduler':{
      createSchedule(_:unknown,user:number) { actors.push(user); return 'scheduled'; },
      disableSchedule(_:unknown,user:number) { actors.push(user); },
    },
    '@/lib/task-runs/inbox':{
      overview(_:unknown,user:number) { actors.push(user); return {}; },
      badge(_:unknown,user:number) { actors.push(user); return {}; },
      preferences(_:unknown,user:number) { actors.push(user); },
    },
    '@/lib/task-runs/store':{
      listRuns(_:unknown,user:number) { actors.push(user); return {runs:[]}; },
      enqueue(_:unknown,user:number) { actors.push(user); return 'run'; },
      control(_:unknown,user:number) { actors.push(user); },
    },
  };
  function load(path:string) {
    const code=ts.transpileModule(readFileSync('src/app/api/'+path+'.ts','utf8'),{
      compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
    }).outputText;
    const exports={};
    new Function('exports','require',code)(exports,(id:string)=>modules[id]);
    return exports;
  }
  modules['../browser-sessions/_helpers']=load('browser-sessions/_helpers');
  const api=load('task-runs/route') as typeof import('../../app/api/task-runs/route');
  function request(headers:Record<string,string>,body?:object,query='') {
    const method=body ? 'POST' : 'GET';
    return api[method](new Request('https://app.test/api/task-runs?threadId=owned'+query,{
      method,headers:{host:'app.test','content-type':'application/json',...headers},
      body:body ? JSON.stringify(body) : undefined,
    }));
  }
  const same={origin:'https://app.test'};
  const payload={action:'compare',threadId:'owned',userId:71,organizationId:99};
  assert.equal((await request({})).status,401);
  loggedIn=true;
  assert.equal((await request({'x-workspace-slug':'x'})).status,403);
  assert.equal((await request({'x-agent-bot-api-key':'x'})).status,403);
  assert.equal((await request({},payload)).status,403);
  assert.equal((await request({origin:'https://other.test'},payload)).status,403);
  assert.equal((await request(same,{...payload,term:'x'.repeat(17000)})).status,413);
  assert.equal(actors.length,0);
  assert.match((await request({})).headers.get('cache-control') || '',/private, no-store/);
  assert.equal((await request(same,payload)).status,202);
  assert.equal((await request(same,{...payload,action:'cancel'})).status,200);
  assert.equal((await request(same,{...payload,action:'schedule'})).status,201);
  for (const action of ['disableSchedule','mute','read']) {
    assert.equal((await request({}, {...payload,action})).status,403);
    assert.equal((await request(same, {...payload,action})).status,200);
  }
  for (const view of ['overview','badge']) {
    assert.equal((await request({},undefined,'&view='+view)).status,200);
    assert.equal((await request({'x-agent-bot-api-key':'fake'},undefined,'&view='+view)).status,403);
  }
  assert.deepEqual(actors,Array(9).fill(42));
  actors.length=0;
  modules['@/lib/task-runs/champ']={
    myDay(_:unknown,user:number) {actors.push(user);return {};},
    getReport(_:unknown,user:number) {actors.push(user);return {};},
    chatRequest(_:unknown,user:number) {actors.push(user);return {};},
    responsibility(_:unknown,user:number) {actors.push(user);return {};},
  };
  modules['@/lib/task-runs/test-champ-url']={
    testChampUrl(_:unknown,user:number,input:Record<string,unknown>,signal:AbortSignal) {
      assert.equal(input.action,'testUrl');
      assert.ok(signal instanceof AbortSignal);
      actors.push(user);
      return {reader:'static',result:{status:'failed'}};
    },
  };
  const champ=load('champ/route') as typeof import('../../app/api/champ/route');
  function call(headers:Record<string,string>,body?:object,query='') {
    const method=body?'POST':'GET';
    return champ[method](new Request('https://app.test/api/champ'+query,{
      method,headers:{host:'app.test','content-type':'application/json',...headers},body:body?JSON.stringify(body):undefined,
    }));
  }
  loggedIn=false;
  assert.equal((await call({})).status,401);
  loggedIn=true;
  assert.equal((await call({'x-agent-bot-api-key':'x'})).status,403);
  assert.equal((await call({'x-workspace-slug':'x'})).status,403);
  assert.equal((await call({origin:'https://other.test'},payload)).status,403);
  assert.equal((await call(same,{...payload,objective:'x'.repeat(17000)})).status,413);
  assert.equal(actors.length,0);
  assert.match((await call({})).headers.get('cache-control') || '',/private, no-store/);
  assert.equal((await call({},undefined,'?report=private')).status,200);
  for (const action of ['draft','testUrl','preview','save','delete','suspend']) {
    assert.equal((await call({}, {...payload,action})).status,403);
    const reply=await call(same, {...payload,action});
    assert.equal(reply.status,200);
    assert.equal(reply.headers.get('cache-control'),'private, no-store');
    if (action==='testUrl') assert.equal((await reply.json()).reader,'static');
  }
  assert.deepEqual(actors,Array(8).fill(42));
  actors.length=0;
  modules['../../browser-sessions/_helpers']=modules['../browser-sessions/_helpers'];
  modules['@/lib/dev/handoff']={handoff(_:unknown,user:number){actors.push(user);return {state:'review'};}};
  const link=load('champ/handoff/route') as typeof import('../../app/api/champ/handoff/route');
  const handoff=(headers:Record<string,string>,data=payload)=>link.POST(new Request('https://app.test/api/champ/handoff',{
    method:'POST',headers:{host:'app.test','content-type':'application/json',...headers},body:JSON.stringify(data),
  }));
  loggedIn=false;
  assert.equal((await handoff(same)).status,401);
  loggedIn=true;
  assert.equal((await handoff({})).status,403);
  assert.equal((await handoff({origin:'https://other.test'})).status,403);
  assert.equal((await handoff({...same,'x-agent-bot-api-key':'x'})).status,403);
  assert.equal((await handoff({...same,'x-workspace-slug':'x'})).status,403);
  assert.equal((await handoff(same,{...payload,threadId:'x'.repeat(4100)})).status,413);
  assert.equal((await handoff(same)).headers.get('cache-control'),'private, no-store');
  assert.deepEqual(actors,[42]);
});
