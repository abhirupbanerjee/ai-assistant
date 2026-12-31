import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import * as routing from '../browser/routing';
import * as policy from '../site-hosting/policy';

test('Dev captures only a consented public reference and closes both resources even when policy changes',async()=>{
  let created=0,terminated=0,closed=0;
  let revoke=false;
  let origin='https://example.test';
  const scope={context:'v1',org:1,websites:true,references:true,policyRevision:'a'};
  const image='data:image/jpeg;base64,/9j/abcd';
  const modules:Record<string,unknown>={
    'node:crypto':{},kysely:{},'../site-hosting/policy':policy,'../browser/routing':routing,
    './website-storage':{},'./service':{devAccess:async()=>scope},
    '../db/compat/browser-sessions':{
      createBrowserSession:async()=>({sessionId:String(++created)}),
      terminateBrowserSession:async()=>{terminated++;},
    },
    '../browser/policy':{audit:async()=>{},policy:async()=>({images:true,organizationId:1,revision:'a',
      domains:['example.test'],publicWeb:{blockedHosts:[],threatFeed:true},
      config:{},origin:(url:string)=>routing.publicBrowserOrigin(url,[])})},
    '../browser/providers':{adapter:(access:{domains:string[];publicWeb?:unknown;config:{readOnly:boolean;fileTransfers:boolean}})=>{
      assert.equal(access.publicWeb,undefined);
      assert.deepEqual(access.domains,['example.test']);
      assert.ok(access.config.readOnly && !access.config.fileTransfers);
      return {initialize:async()=>{},execute:async(action:unknown)=>{
        assert.deepEqual(action,{type:'navigate',url:'https://example.test/page'});
        if (revoke) scope.context='v2';
        return {success:true,observation:{state:'observing',url:origin,screenshotDataUrl:image}};
      },terminate:async()=>{closed++;}};
    }},
  };
  const code=ts.transpileModule(readFileSync('src/lib/dev/websites.ts','utf8'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
  }).outputText;
  const module={} as typeof import('./websites');
  new Function('exports','require',code)(module,(id:string)=>modules[id]);
  const run=(args:object={})=>module.websiteAction({} as never,1,{action:'reference',approved:true,
    context:'v1',url:'https://example.test/page',...args});
  for (const args of [{approved:false},{action:'deploy'},{url:'http://example.test/'},{url:'https://other.test'},
    {url:'https://127.0.0.1/'},{url:'https://example.test/?key=x'},{url:'https://owner@example.test/'},{profile:'session'}])
    await assert.rejects(run(args));
  assert.equal(created,0);
  assert.deepEqual(await run(),{image});
  origin='https://other.test';
  await assert.rejects(run());
  origin='https://example.test';revoke=true;
  await assert.rejects(run(),/Access changed/);
  assert.deepEqual([created,terminated,closed],[3,3,3]);
});
