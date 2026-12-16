import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { browserFollowUp, preferredBrowserTool, permittedOrigin, selectedSession } from './routing';
import * as routing from './routing';
import * as evidence from './evidence';
import * as settings from './settings';
import type { Message } from '../../types';
import type { RequestContext } from '../request-context';

const id = '3da3dbf8-d561-4021-8a83-11b0f05a92ca';
const tools = ['browser_task_start','browser_task_continue','web_extract'];

test('selected tab follow-ups use the continuation tool without capturing unrelated turns', () => {
  assert.equal(selectedSession(id, 'cloud'), id);
  assert.equal(selectedSession(id, 'off'), undefined);
  assert.equal(selectedSession('untrusted text', 'auto'), undefined);
  for (const message of [
    'Use the browser screenshot tool on this same open Cloud tab',
    'Continue the existing Cloud browser session on https://example.test/ using vision',
    'In that same open Cloud tab, observe the current page again',
    'Continue the active browser session. Observe the current page first.',
  ]) {
    for (const mode of ['cloud','auto'] as const) {
      assert.equal(preferredBrowserTool(message,mode,false,tools,true),'browser_task_continue');
      assert.equal(preferredBrowserTool(message,mode,false,tools.slice(2),true),undefined);
    }
  }
  assert.equal(browserFollowUp('Open a new browser session at https://example.test/'),false);
  assert.equal(browserFollowUp('Make a PDF of this page without browsing using the last observation. Do not browse.'),false);
  assert.equal(preferredBrowserTool('Read https://example.test/','auto',false,tools,true),'web_extract');
  assert.equal(preferredBrowserTool('Use this tab','off',false,tools,true),undefined);
});

test('active alias uses only the selected owner and thread, including rechecks after termination', async () => {
  const ctx: RequestContext = {browserSessionId:id, browserMode:'cloud', userId:'owned', threadId:'qa',browserEvidence:new Map()};
  const session = {sessionId:id,threadId:'qa',provider:'cloud',organizationId:1};
  let alive=true, commands=0;
  const deps: Record<string,unknown> = {
    '../request-context': {getRequestContext:()=>ctx},
    '../browser/evidence':evidence, '../browser/routing':routing, '../browser/settings':settings,
    '../browser/policy':{},
    '../browser/providers':{validAction:()=>true,command:async (user:number,current:unknown)=>{
      assert.equal(user,1); assert.equal(current,session);
      if (!alive) throw new routing.BrowserPolicyError('Session unavailable.');
      commands++;
      return {success:true,state:'observing'};
    }},
    '../db/compat':{getUserByEmail:async()=>({id:1}),
      getBrowserSessionForUser:async (key:string,user:number)=>key===id && user===1 ? session : undefined,
      updateBrowserSession:async()=>session},
  };
  const code=ts.transpileModule(readFileSync('src/lib/tools/browser.ts','utf8'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
  }).outputText;
  const loaded={} as {browserTaskContinueTool:{execute:(args:unknown)=>Promise<string>}};
  new Function('exports','require',code)(loaded,(name:string)=>{assert.ok(name in deps,name);return deps[name];});
  const observe = async () => JSON.parse(await loaded.browserTaskContinueTool.execute({sessionId:'active',action:{type:'observe'}}));
  assert.equal((await observe()).success,true);
  ctx.threadId='different'; assert.equal((await observe()).success,false);
  ctx.threadId='qa'; ctx.browserMode='desktop'; assert.equal((await observe()).success,false);
  ctx.browserMode='auto'; ctx.desktopGrant='other'; assert.equal((await observe()).success,false);
  delete ctx.desktopGrant; alive=false; assert.equal((await observe()).success,false);
  delete ctx.browserSessionId; assert.equal((await observe()).success,false);
  assert.equal(commands,1);
});

test('a later PDF can cite a prior public Cloud page without carrying image, table, query or grant data', () => {
  const observations = new Map<string,evidence.BrowserEvidence>();
  const observedAt='2026-12-16T02:03:53.819Z';
  const page = {state:'observing' as const, checkpoint:null, title:'private-title',aria:[],
    observedAt, url:'https://example.test/fees?q=private#hidden',revision:'r1',
    screenshotDataUrl:'data:image/jpeg;base64,private',tables:[[['private-table']]]};
  evidence.recordEvidence(observations,page,{provider:'cloud',organizationId:4});
  const answer:Message={id:'a',role:'assistant',content:'Dark blue header',timestamp:new Date(),
    sources:JSON.parse(JSON.stringify(evidence.browserSources(observations)))};
  const prior=evidence.priorBrowserSources([answer],'Prepare a PDF from the last page');
  const citation=evidence.citationContext(prior,4,url=>permittedOrigin(url,['example.test']));
  assert.ok(citation.includes('https://example.test/fees') && citation.includes(observedAt));
  assert.doesNotMatch(JSON.stringify(answer.sources),/private|hidden|base64/);
  assert.equal(evidence.citationContext(prior,5,url=>new URL(url).origin),'');
  assert.equal(evidence.citationContext(prior,4,url=>permittedOrigin(url,[])),'');
  assert.deepEqual(evidence.priorBrowserSources([answer, {...answer,sources:[]}],'create PDF'),[]);
  assert.deepEqual(evidence.priorBrowserSources([answer],'write a haiku'),[]);
  for (const scope of [{provider:'desktop',organizationId:4},{provider:'cloud',organizationId:4,profileBound:true}] as const) {
    observations.clear();
    evidence.recordEvidence(observations,page,scope);
    assert.equal(evidence.browserSources(observations)[0].browserObservation,undefined);
  }
});
