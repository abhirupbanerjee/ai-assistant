import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as origin from '../http-origin';
import * as http from '../site-hosting/http';
import * as site from '../site-hosting/policy';
import * as routing from './routing';

test('profile operations are owner-only, bounded and reject embedded or cross-origin callers',async()=>{
  let signedIn=false;
  const actions:string[]=[];
  const modules:Record<string,unknown>={
    '@/lib/auth':{getCurrentUser:async()=>signedIn?{email:'owner@test'}:null},
    '@/lib/db/compat':{getUserByEmail:async()=>({id:11})},
    '@/lib/db/kysely':{getReadyDb:async()=>({})},
    '@/lib/http-origin':origin,'@/lib/browser/routing':routing,
    '@/lib/site-hosting/http':http,'@/lib/site-hosting/policy':site,
    '@/lib/browser/profiles':Object.fromEntries(['profileList','remember','openProfile','clearProfile'].map(name=>[
      name,(_:unknown,user:number)=>{actions.push(name+'/'+user);return {};},
    ])),
  };
  function load(path:string) {
    const code=ts.transpileModule(readFileSync('src/app/api/browser-sessions/'+path+'.ts','utf8'),{
      compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
    }).outputText;
    const exports={};
    new Function('exports','require',code)(exports,(id:string)=>modules[id]);
    return exports;
  }
  modules['../_helpers']=load('_helpers');
  const route=load('profiles/route') as typeof import('../../app/api/browser-sessions/profiles/route');
  const request=(headers:Record<string,string>,action='list',extra={})=>route.POST(new Request(
    'https://app.test/api/browser-sessions/profiles',{method:'POST',
      headers:{host:'app.test','content-type':'application/json',...headers},
      body:JSON.stringify({action,userId:71,organizationId:99,...extra})}));
  const same={origin:'https://app.test'};
  assert.equal((await request(same)).status,401);
  signedIn=true;
  for (const action of ['list','start','open','remember','clear']) {
    assert.equal((await request({},action)).status,403);
    assert.equal((await request({origin:'https://other.test'},action)).status,403);
    assert.equal((await request({...same,'x-workspace-slug':'fixture'},action)).status,403);
    assert.equal((await request({...same,'x-agent-bot-api-key':'fixture'},action)).status,403);
  }
  assert.equal((await request(same,'start',{extra:'x'.repeat(8192)})).status,413);
  assert.deepEqual(actions,[]);
  for (const action of ['list','start','open','remember','clear']) {
    const result=await request(same,action);
    assert.equal(result.status,['open','start'].includes(action)?201:200);
    assert.match(result.headers.get('cache-control')||'',/private, no-store/);
  }
  assert.deepEqual(actions,['profileList/11','openProfile/11','openProfile/11','remember/11','clearProfile/11']);
});
