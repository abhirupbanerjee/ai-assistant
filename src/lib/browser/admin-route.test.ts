import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as origin from '../http-origin';
import * as http from '../site-hosting/http';
import * as site from '../site-hosting/policy';
import * as routing from './routing';

// Exercise the Next handlers with real request parsing and disposable identities.
function fixture() {
  const calls: unknown[][] = [];
  let actor: null | { email: string; isAdmin: boolean } = null;
  const modules: Record<string,unknown> = {
    '@/lib/auth': { getCurrentUser: async () => actor },
    '@/lib/db/compat/users': { getUserByEmail: async () => ({id:72}) },
    '@/lib/http-origin': origin, '@/lib/site-hosting/http': http,
    '@/lib/site-hosting/policy': site, '@/lib/browser/routing': routing,
    '@/lib/browser/admin': {
      dashboard() { calls.push(['read']); return { sessions:[] }; },
      administer(...args:unknown[]) { calls.push(args); },
      saveSettings(...args:unknown[]) { calls.push(args); },
    },
  };
  const code = ts.transpileModule(readFileSync('src/app/api/admin/browser/route.ts','utf8'), {
    compilerOptions: {target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
  }).outputText;
  const routes = {} as typeof import('../../app/api/admin/browser/route');
  new Function('exports','require',code)(routes,(id:string) => modules[id]);
  function request(headers:Record<string,string>, body?: object) {
    const method = body ? 'POST' : 'GET';
    return routes[method](new Request('https://app.test/api/admin/browser', { method,
      headers:{ host:'app.test', 'content-type':'application/json', ...headers }, body:body ? JSON.stringify(body) : undefined }));
  }
  return {calls,request,login(isAdmin:boolean) { actor = {isAdmin,email:'operator@example.test'}; }};
}

test('browser dashboard rejects unauthenticated, non-admin, embedded and cross-site requests before any operation',async()=>{
  const {calls,request,login} = fixture();
  const same = {origin:'https://app.test'};
  const mutation = {action:'terminate',id:'fixture',userId:1};
  assert.equal((await request({})).status,401);
  login(false);
  assert.equal((await request({})).status,403);
  assert.equal((await request(same,mutation)).status,403);
  login(true);
  assert.equal((await request({'x-workspace-slug':'test'})).status,403);
  assert.equal((await request({'x-agent-bot-api-key':'test'})).status,403);
  assert.equal((await request({},mutation)).status,403);
  assert.equal((await request({origin:'https://other.test'},mutation)).status,403);
  assert.equal((await request(same,{...mutation,extra:'x'.repeat(65536)})).status,413);
  assert.deepEqual(calls,[]);
  assert.match((await request({})).headers.get('cache-control') || '',/no-store/);
  assert.equal((await request(same,mutation)).status,200);
  assert.deepEqual(calls,[['read'],['terminate','fixture',72]]);
  for (const action of ['cancelRun','stopSchedule']) {
    assert.equal((await request(same,{...mutation,action,generation:7})).status,200);
    assert.deepEqual(calls.at(-1),[action,'fixture',72,7]);
  }
});
