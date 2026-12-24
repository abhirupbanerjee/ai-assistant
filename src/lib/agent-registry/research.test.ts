import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import * as output from './output';
import * as context from '../request-context';
import * as routing from '../browser/routing';
import { validateAgentResponse } from '../../types/agent';

// Exercise the real contract boundary with an isolated registry and model.
const compiled = ts.transpileModule(readFileSync(new URL('./invoker.ts',import.meta.url),'utf8'),{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
}).outputText;

test('researcher completion requires a matching URL from this invocation, including parallel calls',async()=>{
  const agent = {id:'test',roleFamily:'researcher',enabled:true,toolAllowlist:['web_search','kb_read']};
  const source = 'https://example.org/portal';
  const deps:Record<string,unknown> = {
    './output':output, '../request-context':context, '../browser/routing':routing,
    '@/lib/db/compat/agents':{getAgentById: async()=>agent},
    '@/lib/db/compat/enabled-models':{}, '@/lib/db/compat/config':{}, '@/lib/logger':{logger:console},
    '@/types/agent':{validateAgentResponse}, '@/lib/tools':{AVAILABLE_TOOLS:{}},
    '@/lib/openai':{generateResponseWithTools:async (_system:string,_history:unknown,_context:string,message:string)=>{
      if (message.includes('retrieved')) context.getRequestContext().researchUrls?.add(source);
      await Promise.resolve();
      const url = message.includes('invented') ? source+'-unrelated' : source;
      return {content:JSON.stringify({artifact:{type:'research',content:'Findings',sources:[{title:'Portal',url}]},
        confidence:0.86,suggestedNext:{action:message.includes('handoff')?'handoff':'complete',reason:'done'}})};
    }},
  };
  const runtime = {} as typeof import('./invoker');
  new Function('exports','require',compiled)(runtime,(id:string)=>{assert.ok(id in deps,id);return deps[id];});
  const run = (task:string) => runtime.invokeAgent({agentId:'test',task,modelOverride:'test-model'});
  const cycle = await context.runWithContextAsync({agentPath:['test', 'another']}, () => run('retrieved'));
  assert.match(cycle.error ?? '', /Circular agent delegation stopped/);
  const [verified, unsupported, invented, handoff, unsupportedHandoff] = await context.runWithContextAsync({userMessage:'avoid browser and use search tool'},
    () => Promise.all([run('retrieved'),run('KB only'),run('retrieved but invented'),run('retrieved handoff'),run('handoff')]));
  assert.equal(verified.response.suggestedNext.action,'complete');
  assert.equal(handoff.response.suggestedNext.action,'handoff');
  for (const rejected of [unsupported,invented,unsupportedHandoff]) {
    assert.equal(rejected.response.confidence,0);
    assert.equal(rejected.response.suggestedNext.action,'escalate');
    assert.match(rejected.error ?? '',/Research incomplete/);
  }
  assert.equal((await run('Summarize the knowledge base')).response.suggestedNext.action,'complete');
});
