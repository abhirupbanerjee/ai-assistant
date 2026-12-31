import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as schema from './gemini-schema';

// Run the adapter against deterministic provider chunks without SDK credentials or network access.
const compiled = ts.transpileModule(readFileSync(new URL('./gemini.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
function harness(chunks: object[], signal?: AbortSignal) {
  const adapter = {} as typeof import('./gemini');
  const client = { models: { generateContentStream: () => (async function* () { yield* chunks; })() } };
  const dependencies: Record<string,unknown> = {
    './gemini-schema': schema,
    '../../provider-client-factory': { clientCredentialId: () => 'test-credential' },
    '../../request-context': { getRequestContext: () => signal ? {generation: {signal}} : {} },
    '../../provider-credential': {
      resolveProviderCredentialForRequest: async () => ({ apiKey: 'mock' }),
      sharedProviderClientFactory: { getClient: () => ({ kind: 'google-genai', client }) },
    },
    '@/lib/streaming/utils': { getStreamingConfigMs: async () => ({ TOOL_TIMEOUT_MS: 500 }) },
  };
  new Function('exports','require',compiled)(adapter, (name: string) => {
    assert.ok(name in dependencies, name);
    return dependencies[name];
  });
  return adapter;
}

const call = {functionCall:{name:'pptx_gen',args:{slides:[]}},thoughtSignature:'signature'};
const chunk = (parts: object[], finishReason?: string) => ({
  candidates:[{content:{parts},finishReason}], usageMetadata:{totalTokenCount:401},
});

test('Gemini replays signed native calls and groups parallel responses by real function name', async () => {
  const parts = [{thought:true,text:'thinking'},call,{functionCall:{name:'lookup',args:{},id:'second'}}];
  const api = harness([chunk(parts),chunk([],'STOP')]);
  const visible: string[] = [];
  const first = await api.streamGeminiCompletion('gemini-test',[],{onChunk:s=>visible.push(s)});
  assert.deepEqual(visible,[]);
  assert.equal(first.totalTokens,401);
  assert.equal(first.tool_calls?.length,2);
  assert.doesNotMatch(JSON.stringify(first.tool_calls), /signature/);
  const {contents} = api.convertMessagesToGemini([
    {role:'assistant',tool_calls:first.tool_calls},
    ...first.tool_calls!.map(tc=>({role:'tool',tool_call_id:tc.id,content:'{"ok":true}'})),
  ]);
  assert.deepEqual(contents[0].parts,parts);
  assert.equal(contents.length,2);
  assert.deepEqual(contents[1].parts.map(p=>p.functionResponse?.name),['pptx_gen','lookup']);
  assert.deepEqual(contents[1].parts.map(p=>p.functionResponse?.id),[undefined,'second']);
});

test('Gemini refuses truncated, blocked, empty, thought-only and malformed turns before dispatch', async () => {
  for (const chunks of [
    [chunk([call],'MAX_TOKENS')], [chunk([call],'MALFORMED_FUNCTION_CALL')], [chunk([call])],
    [chunk([{text:'private',thought:true}],'STOP')], [chunk([],'STOP')], [],
    [{promptFeedback:{blockReason:'SAFETY'}}], [chunk([{functionCall:{name:'',args:{}}}],'STOP')],
  ]) {
    const api = harness(chunks);
    await assert.rejects(api.streamGeminiCompletion('gemini-test',[]), /incomplete|Invalid Gemini/);
  }
});

test('Neon dispatches decoded slides but replays the signed wire envelope verbatim', async () => {
  const slide = {type:'title',title:'Trial'};
  const args = {title:'Trial', slidesJson:[JSON.stringify(slide)]};
  const parts = [{...call,functionCall:{name:'pptx_gen',args}}];
  const api = harness([chunk(parts,'STOP')]);
  const response = await api.streamGeminiCompletion('gemini-4-neon',[],{});
  assert.deepEqual(JSON.parse(response.tool_calls![0].function.arguments), {title:'Trial',slides:[slide]});
  assert.deepEqual(api.convertMessagesToGemini([{role:'assistant',tool_calls:response.tool_calls}]).contents[0].parts,parts);
  const invalid = harness([chunk([{functionCall:{name:'pptx_gen',args:{...args,slidesJson:['{']}}}],'STOP')]);
  await assert.rejects(invalid.streamGeminiCompletion('gemini-4-neon',[],{}), /Invalid Gemini presentation JSON/);
});

test('Gemini rejects a stopped chat before opening the provider stream', async () => {
  const api = harness([], AbortSignal.abort(new Error('Generation stopped.')));
  await assert.rejects(api.streamGeminiCompletion('gemini-test', []), /Generation stopped/);
});
