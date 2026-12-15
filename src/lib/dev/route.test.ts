import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as origin from '../http-origin';
import * as http from '../site-hosting/http';
import * as policy from '../site-hosting/policy';

test('Dev requires a signed-in owner, native surface, bounded input and same-origin requests',async()=>{
  let authenticated=false;
  const actors:number[]=[];
  const service=(_:unknown,user:number)=>{actors.push(user);return {ok:true};};
  const modules:Record<string,unknown>={
    '@/lib/auth':{getCurrentUser:async()=>authenticated ? {email:'fixture@test'} : null},
    '@/lib/db/compat':{getUserByEmail:async()=>({id:42})},
    '@/lib/http-origin':origin,'@/lib/site-hosting/http':http,'@/lib/site-hosting/policy':policy,
    '@/lib/db/kysely':{getReadyDb:async()=>({})},
    '@/lib/dev/service':{catalog:service,review:service},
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
  const api=load('dev/route') as typeof import('../../app/api/dev/route');
  function call(headers:Record<string,string>,body?:object) {
    const method=body?'POST':'GET';
    return api[method](new Request('https://app.test/api/dev',{
      method,headers:{host:'app.test','content-type':'application/json',...headers},
      body:body?JSON.stringify(body):undefined,
    }));
  }
  const input={action:'review',userId:100,organizationId:3};
  assert.equal((await call({})).status,401);
  authenticated=true;
  for (const header of ['x-agent-bot-api-key','x-workspace-slug']) {
    assert.equal((await call({[header]:'value'})).status,403);
  }
  for (const value of ['','https://unrelated.test','null']) assert.equal((await call({origin:value},input)).status,403);
  assert.equal((await call({},input)).status,403);
  const same={origin:'https://app.test'};
  assert.equal((await call(same,{path:'a'.repeat(4097)})).status,413);
  assert.equal(actors.length,0);
  for (const res of [await call({}),await call(same,input)]) {
    assert.equal(res.status,200);
    assert.equal(res.headers.get('cache-control'),'private, no-store');
  }
  assert.deepEqual(actors,[42,42]);
  modules['@/lib/dev/environments']={environments:service,desktopControl:service,cloudCheck:service,
    agentControl:(_:unknown,token:string)=>({verified:token==='a'.repeat(64)})};
  modules['../../browser-sessions/_helpers']=modules['../browser-sessions/_helpers'];
  modules['@/lib/dev/audit']={auditProject:service};
  const audit=load('dev/audit/route') as typeof import('../../app/api/dev/audit/route');
  const starts:string[]=[];
  modules['next/server']={NextResponse:Response};
  modules['@/lib/db/compat/loadtest-results']={};
  modules['@/lib/dev/load-policy']={};
  modules['@/lib/tools/loadtest']={startTestAsync:(id:string)=>starts.push(id)};
  modules['@/lib/dev/load-approval']={authorizeLoad:(_:unknown,email:string,body:{action:string})=>
    ({action:body.action,id:'fixture',plan:{},config:{apiToken:'private'}})};
  const admin=load('admin/tools/loadtest/run/route') as {POST:(r:Request)=>Promise<Response>};
  const adminRequest=(action:string,extra:Record<string,string>={})=>new Request('https://app.test/api/admin/tools/loadtest/run',{
    method:'POST',headers:{host:'app.test',origin:'https://app.test','content-type':'application/json',...extra},body:JSON.stringify({action}),
  });
  assert.equal((await admin.POST(adminRequest('review'))).status,403);
  modules['@/lib/auth']={getCurrentUser:async()=>({email:'fixture@test',isAdmin:true})};
  const elevated=load('admin/tools/loadtest/run/route') as typeof admin;
  const deniedHeaders:Record<string,string>[]=[{origin:''},{origin:'https://other.test'},{'x-agent-bot-api-key':'x'},{'x-workspace-slug':'x'}];
  for (const headers of deniedHeaders) {
    const request=adminRequest('run',headers);
    assert.equal((await elevated.POST(request)).status,403);
    assert.equal((await audit.POST(request)).status,403);
  }
  const preview=await elevated.POST(adminRequest('review'));
  assert.equal(preview.status,200);
  assert.doesNotMatch(await preview.text(),/private/);
  assert.deepEqual(starts,[]);
  assert.equal((await elevated.POST(adminRequest('run'))).status,200);
  assert.deepEqual(starts,['fixture']);
  modules['@/lib/dev/changes']={changeStep:service};
  modules['@/lib/dev/websites']={websiteAction:service};
  const websites=load('dev/websites/route') as typeof import('../../app/api/dev/websites/route');
  const changes=load('dev/changes/route') as typeof import('../../app/api/dev/changes/route');
  const desktop=load('dev/agent/route') as typeof import('../../app/api/dev/agent/route');
  const environment=load('dev/environments/route') as typeof import('../../app/api/dev/environments/route');
  const headers={'content-type':'application/json',authorization:'Bearer '+'a'.repeat(64)};
  const post=(extra:Record<string,string>)=>new Request('https://app.test/api/dev/agent',{
    method:'POST',headers:{...headers,...extra},body:'{"action":"poll"}',
  });
  for (const header of ['origin','cookie','x-agent-bot-api-key','x-workspace-slug','authorization']) {
    assert.equal((await desktop.POST(post({[header]:'invalid'}))).status,403);
  }
  assert.deepEqual(await (await desktop.POST(post({}))).json(),{verified:true});
  assert.equal((await websites.POST(post({}))).status,403);
  assert.equal((await websites.POST(post({origin:'https://other.test',host:'app.test'}))).status,403);
  assert.equal((await changes.POST(post({}))).status,403);
  assert.equal((await changes.POST(post({origin:'https://other.test',host:'app.test'}))).status,403);
  assert.equal((await environment.POST(post({}))).status,403);
  assert.equal((await environment.POST(post({origin:'https://other.test',host:'app.test'}))).status,403);
});
