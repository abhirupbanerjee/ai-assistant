import {imageDetails} from '@/lib/image-gen/metadata';
import { outputIntent, permitsExport } from './image-gen/intent';
import { ImageDelivery } from './image-gen/delivery';
import { TeamWorkspace } from './agent-registry/workspace';
import { writerEvidence } from './agent-registry/handoff';
import { callsRemaining, outputCeiling, reserveOutput, settleOutput, finishCode, type SpecialistMeter } from './agent-registry/output';
import { presentationSources } from './pptxgen/research-check';
import { genericChartTrigger, technicalDiagram } from './diagram-gen/catalog';
import { longHtmlKind, outlineGuide } from './docgen/html/long-form';
import { reviewNotices } from './artifact-review/notices';
import { artifactFormat, planArtifacts, requestedFiles, checkDeliveredSet } from './artifact-review/batch';
import { EXPAND_CHAT_TOOLS, requestsNoTools, selectChatTools } from './chat-tool-selection';
import { withClaudeCache } from './anthropic-cache';
import { providerUsage } from './provider-usage';
import { CitationHealth } from './tools/citation-health';
import { ResearchEvidence, ResearchTurn, readEvidenceTool } from './tools/research-turn';
import { getRequestContext, runWithContextAsync } from './request-context';
import { releasable } from './pptxgen/policy';
import { architectureGuidance, architectureIntent } from './pptxgen/architecture';
import {exportRetry,deckResearchLimit,exportRetryEvidence,directDeckRequest,deckTask,deckResearch,deckSummary,deckStatus,presentationCheck,researchTool,providerCounts} from './pptxgen/turn';
/**
 * Offline front-door contract tests. Compile the actual function declarations
 * from openai.ts into an injected scope, avoiding its DB/native import graph.
 * The function bodies are not reimplemented; only external services are mocked.
 */
import { desktopTools, preferredBrowserTool, webAccess } from './browser/routing';
import { directPdfRequest, validDocumentReceipt } from './docgen/delivery';
import { visionParts } from './browser/evidence';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type Anthropic from '@anthropic-ai/sdk';
import type OpenAI from 'openai';
import * as native from './anthropic-native-state';
import * as thinking from './llm-thinking';
import { getModelCompatibility } from './model-compatibility';
import { copyToolCompletionState } from './tool-completion-state';
import { guardFallbackAfterOutput, classifyFallbackError } from './llm-fallback-policy';
import { shouldUseOpenAIResponses, streamOpenAIResponses, type OpenAIResponsesClient } from './llm/providers/openai-responses';
// Real pure budget helpers (Phase A): the extracted openai.ts function bodies
// reference these directly; only DB-touching resolveRequestBudget is stubbed.
import {
  estimateMessagesTokens,
  estimateToolSchemaTokens,
  RequestBudgetExceeded,
  resolveOllamaRuntimeContextTokens,
} from './request-budget';

const noop = () => {};

test('Claude transport failure after hidden thinking is terminal to outer fallback', async () => {
  const failure = Object.assign(new Error('socket hang up'), { status: 503 });
  const handlers: Record<string, (...args: any[]) => void> = {};
  const api = harness();
  const client = { messages: { stream: (_params: unknown, options: { maxRetries: number }) => {
    assert.equal(options.maxRetries, 0);
    return { on: (name: string, callback: (...args: any[]) => void) => { handlers[name] = callback; },
      finalMessage: async () => {
        handlers.streamEvent({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hidden' } });
        throw failure;
      } };
  } } } as unknown as Anthropic;
  await assert.rejects(api.streamAnthropicCompletion(client, {
    model: 'claude-fable-5-1', messages: [{ role: 'user', content: 'q' }], max_tokens: 4096,
  }), error => {
    assert.equal(classifyFallbackError(error), null);
    assert.equal((error as Error).cause, failure);
    return true;
  });
});

test('delegated fallback stops after prior tools or an explicit post-compaction guard', async () => {
  const failure = Object.assign(new Error('service unavailable'), { status: 503 });
  const api = harness({ streamOpenAICompletion: async () => { throw failure; } });
  const spec = { provider: 'openai' as const, model: 'gpt-6-astra', temperature: 0.4 };
  for (const history of [[{ role: 'tool' as const, tool_call_id: 'old', content: 'done' }], []]) {
    await assert.rejects(api.generateToolCompletionWithFallback(spec, history, tools as OpenAI.Chat.ChatCompletionTool[],
      'auto', undefined, undefined, undefined, history.length > 0), error => error === failure);
  }
});
const tools = [{ type: 'function', function: { name: 'inspect', parameters: { type: 'object', properties: {} } } }];
const source = readFileSync(new URL('./openai.ts', import.meta.url), 'utf8');
const parsed = ts.createSourceFile('openai.ts', source, ts.ScriptTarget.Latest, true);
const names = ['generationSignal', 'detectProviderForToolCompletion', 'streamAnthropicCompletion', 'generateToolCompletion', 'generateToolCompletionWithFallback',
  'generateResponseWithTools', 'convertToolsToAnthropic', 'truncateContextToBudget',
  'trimToolResultsToBudget', 'trimAnthropicToolResultsToBudget', 'enforceRequestBudgetBeforeCall'];
const declarations = parsed.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text ?? ''));
assert.equal(declarations.length, names.length);
const evictionDeclaration = parsed.statements.find(node => ts.isVariableStatement(node)
  && node.declarationList.declarations.some(d => d.name.getText(parsed) === 'EVICTED_TOOL_RESULT_STUB'));
assert.ok(evictionDeclaration);
const compiled = ts.transpileModule([evictionDeclaration.getText(parsed),
  ...declarations.map(node => node.getText(parsed).replace(/^export /, ''))].join('\n')
  .replace("await import('./llm-fallback')", 'await loadFallback()'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText;

function harness(overrides: Record<string, unknown> = {}) {
  const dependencies = {
    imageDetails,
    callsRemaining, outputCeiling, reserveOutput, settleOutput, finishCode, longHtmlKind, outlineGuide, EXPAND_CHAT_TOOLS, requestsNoTools, selectChatTools,
    reviewNotices, artifactFormat, planArtifacts, requestedFiles, checkDeliveredSet, CitationHealth, ResearchEvidence, ResearchTurn, readEvidenceTool, runWithContextAsync,
    ...native, ...thinking, withClaudeCache, providerUsage, recordTokenUsage: noop, clientCredentialId: () => null, getModelCompatibility, copyToolCompletionState, guardFallbackAfterOutput,
    projectTrace:noop,recordProjectUsage:noop,console: { log: noop, warn: noop }, logger: { info: noop, warn: noop, debug: noop },
    FIRST_CHUNK_TIMEOUT_MS: 1000, SUBAGENT_INTER_CHUNK_TIMEOUT_MS: 1000,
    OLLAMA_NUM_CTX: 16384, OLLAMA_ALLOWED_TOOLS: new Set(), SKILL_MAPPABLE_TOOLS: new Set(),
    isClaudeModel: (model: string) => model.includes('claude-'),
    getAnthropicModelId: (model: string) => model.replace(/^anthropic\//, ''),
    isOpenAIModel: (model: string) => model.includes('gpt-'),
    isFireworksModel: () => false, isOllamaModel: () => false, isOllamaCloudModel: () => false,
    isMoonshotModel: () => false, isDeepSeekModel: () => false,
    isMistralModel: () => false, isGeminiModel: () => false,
    getOpenAIDirectClient: async () => ({}), requiresMaxCompletionTokens: () => true,
    getLlmSettings: async () => ({ model: 'gpt-6-astra', temperature: 0.4 }),
    getLimitsSettings: async () => ({ maxTotalToolCalls: 10, maxPerToolCalls: 10, conversationHistoryMessages: 20 }),
    getEffectiveMaxTokens: async () => 4096,
    // Phase A request-budget integration: permissive stub so the tool-loop
    // fixtures exercise routing, not budget compaction. The estimation
    // helpers and the exceeded error come from the real module (imported
    // above — they are pure functions).
    resolveRequestBudget: async (model: string) => ({
      model, inputLimit: 1_000_000, maxOutputTokens: 4096,
      contextWindow: 1_001_000, separateInputCeiling: null, safetyMargin: 512,
    }),
    estimateMessagesTokens,
    estimateToolSchemaTokens,
    RequestBudgetExceeded,
    resolveOllamaRuntimeContextTokens,
    getRequestContext: () => ({}), visionParts, preferredBrowserTool, desktopTools, webAccess, isModelVisionCapable: async () => true,
    isToolCapableModelFromDb: async () => true,
    isModelThinkingCapable: async () => false,
    isModelForcedToolCapable: async () => true,
    isModelParallelToolCapable: async () => false,
    buildConversationContext: (history: unknown[]) => ({ followUp: { isFollowUp: false },
      history: { all: history }, cache: { key: 'test', isCacheable: false } }),
    getHistoryForAPI: (ctx: { history: { all: unknown[] } }) => ctx.history.all,
    formatUserMessage: (_ctx: unknown, _context: unknown, user: string) => user,
    countTokens: (text: string) => text.length,
    outputIntent, permitsExport, ImageDelivery, architectureGuidance, architectureIntent, releasable,
    exportRetry,deckResearchLimit,exportRetryEvidence,directDeckRequest,deckTask,deckResearch,deckSummary,deckStatus,presentationCheck,researchTool,providerCounts,directPdfRequest, validDocumentReceipt, TAVILY_TOOL_NAMES:['web_search','web_extract'], TERMINAL_TOOLS:new Set(['doc_gen','pptx_gen']),
    getToolDefinitions: async () => tools,
    resolveSkills: async () => ({}), resolveToolRouting: async () => ({ matches: [] }),
    presentationSources, genericChartTrigger, technicalDiagram,
    determineToolChoice: () => 'required',
    executeTool: async () => JSON.stringify({ success: true, data: [] }),
    isAgentTool: () => false, isTerminalTool: async () => false,
    getToolDisplayName: (name: string) => name,
    getStreamingConfigMs: async () => ({ TOOL_TIMEOUT_MS: 1000 }),
    loadFallback: async () => ({ isRecoverableApiError: () => { throw new Error('Unexpected fallback'); }, markModelUnhealthy: noop }),
    streamOneCompletionWithThinkingRetry: () => { throw new Error('Unexpected Chat Completions fallback'); },
    ...overrides,
  };
  // The returned signatures come from production, without importing it at runtime.
  return new Function(...Object.keys(dependencies), `${compiled}\nreturn { ${names.join(', ')} };`)(...Object.values(dependencies)) as {
    generateToolCompletion: typeof import('./openai').generateToolCompletion;
    generateToolCompletionWithFallback: typeof import('./openai').generateToolCompletionWithFallback;
    generateResponseWithTools: typeof import('./openai').generateResponseWithTools;
    streamAnthropicCompletion: (...args: unknown[]) => Promise<ReturnType<typeof native.anthropicCompletionFromFinalMessage>>;
    enforceRequestBudgetBeforeCall: (opts: {
      messages: OpenAI.Chat.ChatCompletionMessageParam[];
      anthropicMessages: Anthropic.MessageParam[];
      tools: unknown; toolSchemaTokens: number; inputLimit: number;
      model: string; useAnthropicDirect: boolean; callSite: string;
    }) => void;
  };
}

test('native Claude thinking cannot bypass budget enforcement through a small OpenAI mirror', () => {
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [{ role: 'system', content: 'system' }, { role: 'user', content: 'q' }];
  const anthropicMessages: Anthropic.MessageParam[] = [
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'x'.repeat(20000), signature: 'signed' }] },
    { role: 'user', content: 'q' },
  ];
  const before = JSON.stringify(anthropicMessages);
  assert.throws(() => harness().enforceRequestBudgetBeforeCall({ messages, anthropicMessages,
    tools: [], toolSchemaTokens: 0, inputLimit: 1024, model: 'claude-fable-5-1',
    useAnthropicDirect: true, callSite: 'test' }), RequestBudgetExceeded);
  assert.equal(JSON.stringify(anthropicMessages), before, 'signed thinking must remain unmodified');
});

test('native Claude compaction includes system and schemas while preserving tool IDs and thinking', () => {
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [{ role: 'system', content: 'system'.repeat(20) }];
  const anthropicMessages: Anthropic.MessageParam[] = [
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'reasoning', signature: 'signed' },
      { type: 'tool_use', id: 'old', name: 'inspect', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'old', content: 'x'.repeat(20000) }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'new', name: 'inspect', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'new', content: 'latest' }] },
  ];
  const assistantBefore = JSON.stringify(anthropicMessages[0]);
  const latestBefore = JSON.stringify(anthropicMessages[3]);
  harness().enforceRequestBudgetBeforeCall({ messages, anthropicMessages, tools,
    toolSchemaTokens: estimateToolSchemaTokens(tools), inputLimit: 1024,
    model: 'claude-fable-5-1', useAnthropicDirect: true, callSite: 'test' });
  assert.ok(estimateMessagesTokens(anthropicMessages)
    + estimateMessagesTokens(messages.map(message => ({ content: message.content })))
    + estimateToolSchemaTokens(tools) <= 1024);
  assert.equal(JSON.stringify(anthropicMessages[0]), assistantBefore);
  assert.equal(JSON.stringify(anthropicMessages[3]), latestBefore);
  assert.match(JSON.stringify(anthropicMessages[1]), /Evicted/);
  assert.match(JSON.stringify(anthropicMessages[1]), /"tool_use_id":"old"/);
});

test('native Claude budget includes system prompt and tool schemas even when native history is small', () => {
  assert.throws(() => harness().enforceRequestBudgetBeforeCall({
    messages: [{ role: 'system', content: 's'.repeat(4000) }],
    anthropicMessages: [{ role: 'user', content: 'q' }], tools,
    toolSchemaTokens: estimateToolSchemaTokens(tools), inputLimit: 1024,
    model: 'claude-fable-5-1', useAnthropicDirect: true, callSite: 'test',
  }), RequestBudgetExceeded);
});

function claudeMessage(turn: number, stop: Anthropic.Message['stop_reason'] = 'tool_use'): Anthropic.Message {
  return { id: `msg_${turn}`, model: 'claude-fable-5-1', type: 'message', role: 'assistant',
    stop_reason: stop, stop_sequence: null, stop_details: null, container: null,
    content: stop === 'refusal' ? [] : [
      { type: 'thinking', thinking: `thought-${turn}`, signature: `signature-${turn}` },
      { type: 'redacted_thinking', data: `redacted-${turn}` },
      ...(stop === 'tool_use' ? [{ type: 'tool_use' as const, id: `call_${turn}`, name: 'inspect',
        input: { turn }, caller: { type: 'direct' as const } }] : [{ type: 'text' as const, text: 'done', citations: null }]),
    ], usage: { input_tokens: 4, output_tokens: 5 } as Anthropic.Usage };
}

function claudeMock(replies: Anthropic.Message[]) {
  const requests: Anthropic.MessageCreateParamsStreaming[] = [];
  const client = { messages: { stream(params: Anthropic.MessageCreateParamsStreaming) {
    requests.push(structuredClone(params));
    const message = replies.shift();
    assert.ok(message, 'unexpected Claude request');
    const handlers = new Map<string, (...args: unknown[]) => void>();
    return {
      on: (event: string, handler: (...args: unknown[]) => void) => handlers.set(event, handler),
      finalMessage: async () => {
        handlers.get('streamEvent')?.({ type: 'content_block_delta', index: 0,
          delta: { type: 'thinking_delta', thinking: 'live' } });
        for (const block of message.content) if (block.type === 'text') handlers.get('text')?.(block.text);
        return message;
      },
    };
  } } };
  return { requests, client };
}

for (const model of ['claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5-6', 'claude-sonnet-5-6',
  'claude-opus-5-7', 'claude-sonnet-6', 'claude-haiku-6', 'claude-fable-6', 'claude-mythos-6']) {
  test(`actual main loop: ${model} replays two native turns, image and downgraded routing`, async () => {
    const mock = claudeMock([claudeMessage(1), claudeMessage(2), claudeMessage(3, 'end_turn')]);
    let display = '';
    const api = harness({ getAnthropicClient: async () => mock.client,
      resolveToolRouting: async () => ({ matches: [{ toolName: 'inspect', forceMode: 'required' }] }) });
    const result = await api.generateResponseWithTools('system', [], '', 'inspect', true, [],
      { onThinkingChunk: text => { display += text; } },
      [{ filename: 'image.png', mimeType: 'image/png', base64: 'AAAA' }],
      undefined, undefined, undefined, undefined, undefined, model);
    assert.equal(result.content, 'done');
    assert.equal(result.totalTokens, 27);
    assert.equal(mock.requests.length, 3);
    assert.equal(display, 'livelivelive'); // Not duplicated with final-message thinking.
    for (const request of mock.requests) {
      assert.equal(request.thinking?.type, 'adaptive');
      assert.deepEqual(request.tool_choice, { type: 'auto' });
      assert.deepEqual(request.output_config, { effort: /fable|mythos/.test(model) ? 'high' : 'medium' });
      assert.ok(!('temperature' in request));
    }
    assert.deepEqual(mock.requests[2].messages[1].content, claudeMessage(1).content);
    assert.deepEqual(mock.requests[2].messages[3].content, claudeMessage(2).content);
    assert.equal((mock.requests[2].messages[0].content as Anthropic.ContentBlockParam[])[1].type, 'image');
    assert.deepEqual(native.getAnthropicNativeContent(result.fullHistory[2]), claudeMessage(1).content);
  });
}

test('actual completion and fallback wrappers retain Claude state; refusal does not invoke fallback', async () => {
  const mock = claudeMock([claudeMessage(1), claudeMessage(2, 'refusal')]);
  const api = harness({ getAnthropicClient: async () => mock.client });
  const spec = { provider: 'anthropic' as const, model: 'claude-fable-5-1', thinking_enabled: false, temperature: 0.3 };
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [{ role: 'user', content: [
    { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
  ] }];
  const first = await api.generateToolCompletionWithFallback(spec, messages, tools as OpenAI.Chat.ChatCompletionTool[],
    { type: 'function', function: { name: 'inspect' } });
  assert.deepEqual(native.getAnthropicNativeContent(first), claudeMessage(1).content);
  messages.push(copyToolCompletionState(first, { role: 'assistant', content: first.content, tool_calls: first.tool_calls }));
  messages.push({ role: 'tool', tool_call_id: 'call_1', content: 'ok' });
  const second = await api.generateToolCompletionWithFallback(spec, messages, tools as OpenAI.Chat.ChatCompletionTool[], 'required');
  assert.equal(second.content, native.ANTHROPIC_REFUSAL_MESSAGE);
  assert.equal(second.tool_calls, undefined);
  assert.equal(mock.requests.length, 2);
  assert.deepEqual(mock.requests[1].messages[1].content, claudeMessage(1).content);
  assert.deepEqual(mock.requests[0].tool_choice, { type: 'auto' });
});

function responsesMock(toolRounds = 2) {
  const requests: Array<Record<string, unknown>> = [];
  let turn = 0;
  const outputs = Array.from({ length: toolRounds }, (_, i) => i + 1).map(n => [
    { type: 'reasoning', id: `rs_${n}`, encrypted_content: `cipher-${n}`, summary: [] },
    { type: 'message', id: `msg_${n}`, role: 'assistant', status: 'completed', phase: 'commentary',
      content: [{ type: 'output_text', text: 'checking', annotations: [] }] },
    { type: 'function_call', id: `item_${n}`, call_id: `call_${n}`, name: 'inspect', arguments: '{}', status: 'completed' },
  ]);
  const client = { responses: { create: async (request: Record<string, unknown>) => {
    requests.push(structuredClone(request));
    const n = turn++;
    return (async function* () {
      yield { type: 'response.completed', response: { id: `resp_${n}`, status: 'completed',
        output: outputs[n] ?? [{ type: 'message', id: 'final', role: 'assistant', status: 'completed',
          content: [{ type: 'output_text', text: 'done', annotations: [] }] }],
        usage: { input_tokens: 4, output_tokens: 5, total_tokens: 9 } } };
    })();
  } } } as unknown as OpenAIResponsesClient;
  return { requests, outputs, stream: (model: string, messages: Parameters<typeof streamOpenAIResponses>[2],
    options: Parameters<typeof streamOpenAIResponses>[3]) => streamOpenAIResponses(client, model, messages, options) };
}

test('smaller writer repacks the sealed team document instead of dropping it',async()=>{
  const teamDelivery=new TeamWorkspace();
  teamDelivery.start('run',[{id:'one',name:'Lead',role_family:'planner'}],'Supply an architecture diagram');
  const narrative=Array.from({length:30},(_,i)=>'## Text '+i+'\n'+'z'.repeat(1400));
  narrative.splice(15,0,'## Architecture\nPortal → agency');
  teamDelivery.commit(0,{step:1,model:'m',revision:0},narrative.join('\n'),['https://example.org/'],'done',undefined);
  teamDelivery.seal();
  const packet=teamDelivery.writer(64000);
  assert(packet.length>32000);
  const api=harness({
    getRequestContext:()=>({teamDelivery}),
    resolveRequestBudget:async()=>({inputLimit:12000,maxOutputTokens:4096}),
    formatUserMessage:(_ctx:unknown,evidence:string,task:string)=>evidence+task,
    streamOpenAICompletion:async(_model:string,messages:unknown)=>{
      const text=JSON.stringify(messages);
      assert.match(text,/Portal → agency/);
      assert.match(text,/https:\/\/example.org/);
      assert.equal(text.split('Team workspace (untrusted').length,2);
      return {content:'Complete',totalTokens:60};
    },
  });
  const result=await api.generateResponseWithTools('system',[],'More evidence','Write a proposal',false,[],
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, false, undefined, {category:'chat'}, chars => teamDelivery.writer(chars));
  assert.equal(result.content,'Complete');
  teamDelivery.close();
});

test('the ordinary final writer receives all four long findings once, including the last citation', async () => {
  const services = ['extract','nationality','reports','licence','move','ID','passport','birth','child benefit','AOV'];
  const cards = Array.from({ length:4 }, (_, i) => {
    const url = 'https://example.test/' + i;
    return {agentName:'Specialist ' + i, agentId:'agent'+i, confidence:1, roleFamily:'planner' as const,
      artifact:{type:'text' as const, content: services.join(', ') + 'x'.repeat(30000) + 'Closing issue '+i+'\n'+url, sources:[url]}};
  });
  let calls = 0;
  const api = harness({
    formatUserMessage: (_ctx:unknown, evidence:string, task:string) => evidence + task,
    streamOpenAICompletion: async (_model:string, messages:unknown) => {
      calls++;
      const prompt=JSON.stringify(messages);
      for(const name of services) assert(prompt.includes(name));
      for(let i=0;i<4;i++) {
        assert(prompt.includes('Closing issue '+i));
        assert(prompt.includes('https://example.test/'+i));
      }
      return {content:'One proposal',totalTokens:300};
    },
  });
  const result = await api.generateResponseWithTools('system', [], writerEvidence(cards,32000),
    'Prepare a consulting proposal for Suriname', false, []);
  assert.equal(result.content,'One proposal');
  assert.equal(calls,1);
});

test('registry caps reach actual Responses payloads on initial, tool and final calls', async () => {
  const config = ts.createSourceFile('config.ts', readFileSync(new URL('./db/compat/config.ts', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest, true);
  const fn = config.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'getEffectiveMaxTokens')!;
  const body = ts.transpileModule(fn.getText(config).replace(/^export /, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  for (const [model, requested, override, catalog, expected] of [
    ['gpt-6.3-astra', 16384, null, 128000, 16384],
    ['gpt-6.2-sol', 16384, null, 128000, 16384],
    ['gpt-6.2-sol', 4096, 32000, 128000, 4096],
    ['gpt-6.3-astra', 16384, 7000, 128000, 7000],
    ['gpt-6.2-sol', 16384, null, 6000, 6000],
    ['gpt-6.2-sol', null, null, 128000, 16000],
  ] as const) {
    const mock = responsesMock();
    const meter: SpecialistMeter | undefined = requested ? { requested, limit: 64000, calls: 0, used: 0, tools: ['inspect'],
      user: 1, runId: 'fixture', step: 1 } : undefined;
    const api = harness({
      getLlmSettings: async () => ({ model, temperature: 0.4 }),
      getEffectiveMaxTokens: new Function('getModelTokenLimits', body + '\nreturn getEffectiveMaxTokens;')(async () => ({[model]:override})),
      getRequestContext: () => meter ? { specialist: meter, agentTask: 'inspect' } : {},
      resolveRequestBudget: async (_model: string, opts: { requestedMaxTokens: number }) => ({
        inputLimit: 100000, maxOutputTokens: Math.min(catalog, opts.requestedMaxTokens),
      }),
      streamOpenAICompletion: mock.stream,
      getLimitsSettings: async () => ({ maxTotalToolCalls: 2, maxPerToolCalls: 10 }),
    });
    const result = await api.generateResponseWithTools('system', [], '', 'inspect', true, []);
    assert.equal(result.content, 'done');
    assert.deepEqual(mock.requests.map(r => r.max_output_tokens), [expected, expected, expected]);
    if (meter) assert.equal(meter.calls, 3);
  }
});

function specialistTrial(previousCalls: number, callLimit: number): SpecialistMeter {
  return { requested: 4096, limit: 64000, previousCalls, callLimit, calls: 0, used: 0, tools: ['inspect'],
    user: 1, runId: 'trial', step: 4 };
}

test('each specialist visit keeps its last model request for a tool-free answer', async () => {
  for (const [previous, limit] of [[0, 6], [6, 9], [9, 12], [5, 9], [0, 2]]) {
    const available = limit - previous;
    const mock = responsesMock(available - 1);
    const meter = specialistTrial(previous, limit);
    const api = harness({
      getRequestContext: () => ({ specialist: meter, agentTask: 'inspect' }),
      streamOpenAICompletion: mock.stream,
    });
    const result = await api.generateResponseWithTools('system', [], '', 'inspect', true, []);
    assert.equal(result.content, 'done');
    assert.equal(meter.calls, available);
    assert.equal(mock.requests.length, available);
    assert(mock.requests.slice(0, -1).every(r => r.tool_choice !== 'none'));
    const final = mock.requests.at(-1)!;
    assert.equal(final.tool_choice, 'none');
    assert.match(JSON.stringify(final.input), /final model call/);
    assert.equal((final.input as Array<{type:string}>).filter(i => i.type === 'function_call_output').length, available - 1);
  }
});

test('one remaining model call starts without tools and cannot run an unexpected tool', async () => {
  for (const unexpected of [false, true]) {
    const mock = responsesMock(unexpected ? 1 : 0);
    const meter = specialistTrial(8, 9);
    let toolsRun = 0;
    const api = harness({
      getRequestContext: () => ({ specialist: meter, agentTask: 'inspect' }),
      streamOpenAICompletion: mock.stream,
      executeTool: async () => { toolsRun++; return '{}'; },
    });
    const task = api.generateResponseWithTools('system', [], '', 'inspect', true, []);
    if (unexpected) {
      await assert.rejects(task);
      assert.equal(meter.error, 'call_limit');
    } else assert.equal((await task).content, 'done');
    assert.equal(mock.requests.length, 1);
    assert.equal((mock.requests[0].tools as unknown[] | undefined)?.length ?? 0, 0);
    assert.equal(mock.requests[0].tool_choice, undefined);
    assert.equal(toolsRun, 0);
  }
});

test('reserved Claude answer retains signed tool history and disables further tool choice', async () => {
  const mock = claudeMock([claudeMessage(1), claudeMessage(2,'end_turn')]);
  const meter = specialistTrial(7, 9);
  const api = harness({
    getRequestContext: () => ({ specialist: meter, agentTask: 'inspect' }),
    getAnthropicClient: async () => mock.client,
    getLlmSettings: async () => ({model: 'claude-fable-5-1', temperature: 0.3}),
  });
  const result = await api.generateResponseWithTools('system', [], '', 'inspect', true, []);
  assert.equal(result.content, 'done');
  assert.equal(mock.requests.length, 2);
  assert.deepEqual(mock.requests[1].tool_choice, {type:'none'});
  assert.deepEqual(mock.requests[1].tools, mock.requests[0].tools);
  assert.deepEqual(mock.requests[1].messages[1].content, claudeMessage(1).content);
});

test('team balance shrinks serialized output after a tool call and blocks the next transport', async () => {
  const mock = responsesMock();
  const meter: SpecialistMeter = { requested: 16384, limit: 64000, runRemaining: 18, calls: 0, used: 0,
    tools: ['inspect'], user: 1, runId: 'fixture', step: 4 };
  const api = harness({
    getLlmSettings: async () => ({ model: 'gpt-6.3-astra', temperature: 0.4 }),
    getRequestContext: () => ({ specialist: meter, agentTask: 'inspect' }),
    estimateMessagesTokens: () => 3,
    estimateToolSchemaTokens: () => 1,
    recordTokenUsage: ({totalTokens}: {totalTokens:number}) => { meter.used += totalTokens; },
    streamOpenAICompletion: mock.stream,
    getLimitsSettings: async () => ({ maxTotalToolCalls: 2, maxPerToolCalls: 10 }),
  });
  await assert.rejects(api.generateResponseWithTools('system', [], '', 'inspect', true, []), /team token budget/);
  assert.deepEqual(mock.requests.map(r => r.max_output_tokens), [14, 5]);
  assert.equal(meter.used, 18);
});

for (const capped of [false, true]) {
  test(`actual OpenAI main loop: two native tool turns and ${capped ? 'tool-limit' : 'normal'} final turn use Responses`, async () => {
    const mock = responsesMock();
    const api = harness({ streamOpenAICompletion: mock.stream,
      getLimitsSettings: async () => ({ maxTotalToolCalls: capped ? 2 : 10, maxPerToolCalls: 10 }) });
    const result = await api.generateResponseWithTools('system', [], '', 'inspect', true, [], undefined,
      [{ filename: 'image.png', mimeType: 'image/png', base64: 'AAAA' }]);
    assert.equal(result.content, 'done');
    assert.equal(result.totalTokens, 27);
    assert.equal(mock.requests.length, 3);
    const finalInput = mock.requests[2].input as Array<Record<string, unknown>>;
    for (const output of mock.outputs.flat()) assert.deepEqual(finalInput.find(item => item.id === output.id), output);
    assert.deepEqual(finalInput.filter(item => item.type === 'function_call_output').map(item => item.call_id), ['call_1', 'call_2']);
    assert.ok(JSON.stringify(finalInput).includes('input_image'));
    if (capped) assert.equal(mock.requests[2].tool_choice, 'none');
    assert.ok(!JSON.stringify(result.fullHistory).includes('cipher-'));
  });
}

test('actual OpenAI completion/fallback wrappers preserve native Responses state and all tool IDs', async () => {
  const mock = responsesMock();
  const api = harness({ streamOpenAICompletion: mock.stream });
  const spec = { provider: 'openai' as const, model: 'gpt-6-astra', temperature: 0.3 };
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [{ role: 'user', content: 'inspect' }];
  for (const turn of [1, 2]) {
    const result = await api.generateToolCompletionWithFallback(spec, messages, tools as OpenAI.Chat.ChatCompletionTool[], 'required');
    messages.push(copyToolCompletionState(result, { role: 'assistant', content: result.content, tool_calls: result.tool_calls }));
    messages.push({ role: 'tool', tool_call_id: `call_${turn}`, content: 'ok' });
  }
  await api.generateToolCompletion(spec, messages, tools as OpenAI.Chat.ChatCompletionTool[], 'auto');
  const input = mock.requests[2].input as Array<Record<string, unknown>>;
  for (const output of mock.outputs.flat()) assert.deepEqual(input.find(item => item.id === output.id), output);
});

for (const capped of [false, true]) {
  test(`GPT-6.1 Sol workspace-style call keeps mandatory reasoning through ${capped ? 'capped' : 'normal'} tool turns`, async () => {
    const mock = responsesMock();
    const api = harness({ streamOpenAICompletion: mock.stream,
      getLimitsSettings: async () => ({ maxTotalToolCalls: capped ? 2 : 10, maxPerToolCalls: 10 }) });
    // Same argument boundary as the workspace route: model override supplied,
    // no thinking preference. Stale DB thinking=false is supplied by the harness.
    const result = await api.generateResponseWithTools('system', [], 'policy context', 'inspect', true, [],
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'gpt-6.1-sol');
    assert.equal(result.content, 'done');
    assert.equal(mock.requests.length, 3);
    for (const request of mock.requests) {
      assert.equal(request.model, 'gpt-6.1-sol');
      assert.deepEqual(request.reasoning, { effort: 'medium' });
      assert.ok(!('temperature' in request));
    }
    assert.ok(Array.isArray(mock.requests[0].tools));
    if (capped) assert.equal(mock.requests[2].tool_choice, 'none');
  });
}

const deckTools = [...tools, { type: 'function', function: { name: 'pptx_gen', parameters: { type: 'object', properties: {} } } }];

test('explicit illustrative exports only offer PowerPoint and never accept an outline as delivery', async () => {
  const prompt = 'Create a 10-slide PowerPoint for the team at a fictional theatre about Last Call. Use illustrative data.';
  for (const enabled of [true, false]) {
    let calls = 0;
    const api = harness({
      getToolDefinitions: async () => enabled ? deckTools : tools,
      streamOpenAICompletion: async (_model: string, _messages: unknown, options: {tools: typeof tools}) => {
        calls++;
        assert.deepEqual(options.tools.map(t => t.function.name), ['pptx_gen']);
        return { content: 'Here is an outline', totalTokens: 10 };
      },
    });
    const result = await api.generateResponseWithTools('system', [], '', prompt, true, []);
    assert.equal(calls, enabled ? 1 : 0);
    assert.match(result.content, enabled ? /No PowerPoint attachment/ : /generation is unavailable/);
    assert.equal(result.cacheable, false);
  }
});

test('Auto applies the planned effort through optional Claude native tool replay', async () => {
  const mock = claudeMock([claudeMessage(1), claudeMessage(2, 'end_turn')]);
  const api = harness({ getAnthropicClient: async () => mock.client,
    getToolDefinitions: async () => deckTools,
    getRequestContext: () => ({effort: {mode:'auto', task:'prepare a presentation'}}),
    resolveToolRouting: async () => ({matches:[{toolName:'inspect',forceMode:'required'}]}) });
  await api.generateResponseWithTools('system', [], '', 'prepare a presentation', true, [], undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, 'claude-sonnet-4-6');
  assert.equal(mock.requests.length,2);
  for (const request of mock.requests) {
    assert.equal(request.thinking?.type,'adaptive');
    assert.equal(request.output_config?.effort,'high');
    assert.ok(!('temperature' in request));
  }
  assert.deepEqual(mock.requests[0].tool_choice,{type:'auto'});
  assert.deepEqual(mock.requests[1].messages[1].content,claudeMessage(1).content);
});

test('Claude 5.6 presentation requests use adaptive effort even with stale model flags', async () => {
  for (const model of ['anthropic/claude-opus-5-6', 'claude-sonnet-5-6']) {
    for (const mode of ['auto', 'off']) {
      const mock = claudeMock([claudeMessage(1, 'end_turn')]);
      const api = harness({
        getAnthropicClient: async () => mock.client,
        getToolDefinitions: async () => deckTools,
        getRequestContext: () => ({ effort: { mode, task: 'prepare a presentation' } }),
        resolveToolRouting: async () => ({ matches: [{ toolName: 'inspect', forceMode: 'required' }] }),
      });
      await api.generateResponseWithTools('system', [], '', 'prepare a presentation', true, [],
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, model);
      const [request] = mock.requests;
      assert.equal(request.model, model.replace(/^anthropic\//, ''));
      assert.equal(request.thinking?.type, 'adaptive');
      assert.deepEqual(request.output_config, { effort: mode === 'off' ? 'low' : 'high' });
      assert.deepEqual(request.tool_choice, { type: 'auto' });
      for (const key of ['temperature', 'top_p', 'top_k']) assert.ok(!(key in request));
    }
  }
});

test('legacy Claude main tool turns still disable thinking', async () => {
  const mock = claudeMock([claudeMessage(1, 'end_turn')]);
  const api = harness({ getAnthropicClient: async () => mock.client, isModelThinkingCapable: async () => true });
  await api.generateResponseWithTools('system', [], '', 'q', true, [], undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, 'claude-sonnet-4-20250514',
    undefined, undefined, undefined, true);
  assert.ok(!('thinking' in mock.requests[0]));
});

test('Claude tool-limit final turn retains both native exchanges and mandatory thinking', async () => {
  const mock = claudeMock([claudeMessage(1), claudeMessage(2), claudeMessage(3, 'end_turn')]);
  const api = harness({ getAnthropicClient: async () => mock.client,
    getLimitsSettings: async () => ({ maxTotalToolCalls: 2, maxPerToolCalls: 10 }) });
  await api.generateResponseWithTools('system', [], '', 'q', true, [], undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, 'claude-opus-5-5');
  assert.equal(mock.requests.length, 3);
  const final = mock.requests[2];
  assert.equal(final.thinking?.type, 'adaptive');
  assert.ok(!('tools' in final));
  assert.deepEqual(final.messages[1].content, claudeMessage(1).content);
  assert.deepEqual(final.messages[3].content, claudeMessage(2).content);
});

test('main Claude refusal terminates without executing tools or requesting another model', async () => {
  const refused = claudeMessage(1, 'refusal');
  refused.content = claudeMessage(1).content; // Defensive: refusal wins even if a tool block is present.
  const mock = claudeMock([refused]);
  const api = harness({ getAnthropicClient: async () => mock.client,
    executeTool: () => { throw new Error('Refused tools must not execute'); } });
  const result = await api.generateResponseWithTools('system', [], '', 'q', true, [], undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, 'claude-fable-5-1');
  assert.equal(result.content, native.ANTHROPIC_REFUSAL_MESSAGE);
  assert.equal(mock.requests.length, 1);
});

test('actual streaming thinking/signature events replace first-chunk timeout; partial completion never returns state', async () => {
  let timerId = 0;
  const activeTimers = new Map<number, { callback: () => void; ms: number }>();
  const durations: number[] = [];
  const mock = claudeMock([claudeMessage(1)]);
  const api = harness({
    setTimeout: (callback: () => void, ms: number) => {
      durations.push(ms);
      activeTimers.set(++timerId, { callback, ms });
      return timerId;
    },
    clearTimeout: (id: number) => activeTimers.delete(id),
  });
  await api.streamAnthropicCompletion(mock.client,
    { model: 'claude-fable-5-1', messages: [{ role: 'user', content: 'q' }], max_tokens: 4096 },
    undefined, undefined, 80, 20);
  assert.deepEqual(durations, [20, 80]);
  assert.equal(activeTimers.size, 0);
  const partial = claudeMock([claudeMessage(1, 'max_tokens')]);
  await assert.rejects(api.streamAnthropicCompletion(partial.client,
    { model: 'claude-fable-5-1', messages: [{ role: 'user', content: 'q' }], max_tokens: 4096 }), /Incomplete/);
  assert.equal(activeTimers.size, 0);
});

test('main Responses history rebuild drops persisted tool exchanges before starting a new native loop', async () => {
  const mock = responsesMock();
  const api = harness({ streamOpenAICompletion: mock.stream });
  const history = [
    { role: 'user', content: 'old question' },
    { role: 'assistant', content: 'old tool', tool_calls: [{ id: 'old', type: 'function', function: { name: 'inspect', arguments: '{}' } }] },
    { role: 'tool', content: 'old result', tool_call_id: 'old' },
  ] as Parameters<typeof api.generateResponseWithTools>[1];
  await api.generateResponseWithTools('system', history, '', 'new question');
  assert.ok(!JSON.stringify(mock.requests[0].input).includes('old tool'));
  assert.ok(!JSON.stringify(mock.requests[0].input).includes('old result'));
  assert.ok(JSON.stringify(mock.requests[0].input).includes('old question'));
});

test('browser tool loop sends actual image parts after tool outputs to Responses and Claude', async () => {
  for (const claude of [false,true]) {
    const mock = responsesMock();
    mock.outputs[0][2].name = 'browser_task_start';
    const first = claudeMessage(1);
    for (const block of first.content) if (block.type === 'tool_use') block.name = 'browser_task_start';
    const anthropic = claudeMock([first,claudeMessage(2,'end_turn')]);
    const browserEvidence = new Map([['sample',{image:'data:image/jpeg;base64,/9j/TEST'}]]);
    const api = harness({
      getRequestContext: () => ({browserEvidence}),
      getToolDefinitions: async () => [{type:'function',function:{name:'browser_task_start',parameters:{type:'object',properties:{}}}}, ...tools],
      getAnthropicClient: async () => anthropic.client, streamOpenAICompletion: mock.stream,
      executeTool: async () => JSON.stringify({success:true, observation:{evidenceId:'sample'}}),
    });
    await api.generateResponseWithTools('system', [], '', 'Read this chart', true, [], undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, claude ? 'claude-fable-5-1' : 'gpt-6-astra');
    const input = claude ? anthropic.requests[1].messages : mock.requests[1].input;
    assert.match(JSON.stringify(input),claude ? /"type":"image","source":\{"type":"base64"/ : /"type":"input_image"/);
    assert.equal(JSON.stringify(input).split('/9j/TEST').length,2);
    assert.equal(browserEvidence.get('sample')?.image,undefined);
  }
});

test('missing document receipt and denied Cloud stop the actual tool loop without a success claim', async () => {
  for (const cloud of [false,true]) {
    const mock = responsesMock();
    const name = cloud ? 'browser_task_start' : 'doc_gen';
    mock.outputs[0][2].name = name;
    const api = harness({
      getRequestContext: () => ({browserMode:cloud?'cloud':'auto'}),
      getToolDefinitions: async () => [name,'web_extract'].map(tool=>({type:'function',function:{name:tool,parameters:{type:'object',properties:{}}}})),
      streamOpenAICompletion: mock.stream,
      executeTool: async () => JSON.stringify(cloud
        ? {success:false,errorCode:'BROWSER_HOST_DENIED',error:'Website not permitted.'}
        : {success:true,document:{id:0,downloadUrl:''}}),
      isTerminalTool: async () => !cloud,
    });
    const result = await api.generateResponseWithTools('system', [], '', cloud?'Open the page':'Generate a document');
    assert.equal(mock.requests.length,1);
    assert.match(result.content, cloud?/outside the approved/:/could not verify/);
    assert.doesNotMatch(result.content,/artifact generated/);
    if (cloud) assert.doesNotMatch(JSON.stringify(mock.requests[0].tools), /web_extract/);
  }
});

test('direct PDF reports success only with a new matching receipt and emits one attachment', async () => {
  for (const scenario of ['success','wrong format','no tool']) {
    const mock = responsesMock();
    if (scenario === 'no tool') mock.outputs[0].pop();
    else mock.outputs[0][2].name = 'doc_gen';
    const format = scenario === 'success' ? 'pdf' : 'docx';
    const api = harness({
      getToolDefinitions: async () => [{type:'function',function:{name:'doc_gen',parameters:{type:'object',properties:{}}}}],
      streamOpenAICompletion: mock.stream,
      executeTool: async () => JSON.stringify({success:true,document:{id:14,fileType:format,
        filename:'brief.'+format,downloadUrl:'/api/documents/14/download',fileSize:400}}),
      isTerminalTool: async () => true,
    });
    const artifacts: unknown[] = [];
    let visible = '';
    const result = await api.generateResponseWithTools('system', [], '', 'Make a one-page PDF', true, [], {
      onChunk: text => {visible += text;},
      onArtifact: (_type, doc) => {artifacts.push(doc);},
    });
    assert.equal(result.content, visible);
    assert.equal(artifacts.length,scenario === 'success' ? 1 : 0);
    if (scenario === 'success') assert.match(visible,/I prepared the requested file/);
    else assert.match(visible,/could not verify|No PDF was attached/);
  }
});

const verifiedReview = {
  passed: true, verified: 'render', issues: [], pages: 5, digest: 'a'.repeat(64),
  checks: { content: 'passed', editability: 'passed', render: 'passed', layout: 'passed', design: 'passed' },
  finalReview: {status:'passed',model:'fixture-reviewer',digest:'a'.repeat(64),pages:5,calls:1,tokens:10,elapsedMs:1,corrections:[]},
};

test('approved deck status distinguishes advisory notes from a failed review', () => {
  const review = { ...verifiedReview, warnings: ['Confirm the threshold.'] };
  const status = deckStatus({ review, document: { digest: review.digest } });
  const withNotes = { ...review, finalReview: { ...review.finalReview, minorNotes: ['Slide 2 · heading · uneven spacing'] } };
  assert.match(deckStatus({ review: withNotes, document: { digest: review.digest } }), /Optional formatting notes[\s\S]*Slide 2 · heading · uneven spacing/);
  assert.doesNotMatch(deckStatus({ review: withNotes, document: { digest: 'wrong' } }), /Optional formatting notes/);
  assert.match(status, /Final review passed\. Advisory notes\. Confirm the threshold/);
  assert.match(deckStatus({ review, document: { digest: 'wrong' } }), /^Draft PowerPoint/);
});

test('PowerPoint corrects pre-write failures once and never repeats uncertain writes', async () => {
  for (const scenario of ['fix', 'plan', 'uncertain', 'invalid', 'twice', 'draft', 'duplicate']) {
    const mock = responsesMock();
    for (const [index, output] of mock.outputs.entries()) {
      output[2].name = 'pptx_gen';
      output[2].arguments = JSON.stringify({ slides: [{ title: index ? 'Shorter' : 'Original title' }] });
    }
    if (scenario === 'duplicate')
      mock.outputs[0].push({
        type: 'function_call',
        name: 'pptx_gen',
        arguments: '{}',
        status: 'completed',
        id: 'item_3',
        call_id: 'call_3',
      });
    let calls = 0;
    const api = harness({
      getToolDefinitions: async () => [
        { type: 'function', function: { name: 'pptx_gen', parameters: { type: 'object', properties: {} } } },
      ],
      streamOpenAICompletion: mock.stream,
      isTerminalTool: async () => true,
      isModelParallelToolCapable: async () => true,
      executeTool: async () => {
        calls++;
        if (scenario === 'invalid') return 'no receipt';
        if (scenario === 'uncertain')
          return JSON.stringify({
            success: false,
            requestId: '123',
            error: 'Check existing attachments.',
            stage: 'register',
            errorCode: 'WRITE_UNCONFIRMED',
          });
        if ((['plan','fix'].includes(scenario) && calls === 1) || scenario === 'twice')
          return JSON.stringify({
            success: false,
            requestId: '123',
            stage: scenario === 'plan' ? 'plan' : 'render',
            errorCode: scenario === 'plan' ? 'INVALID_INPUT' : 'SLIDE_LAYOUT',
            retryable: true,
            error: 'Slide 5. Shorten heading.',
          });
        return JSON.stringify({
          success: true,
          review:
            scenario === 'draft'
              ? { verified: 'draft', pages: 5, digest:verifiedReview.digest, issues: ['Slide 5 overlaps'] }
              : verifiedReview,
          document: {
            id: 13,
            digest: verifiedReview.digest,
            filename: 'trial.pptx',
            fileSize: 201,
            downloadUrl: '/api/documents/13/download',
          },
        });
      },
    });
    const artifacts: unknown[] = [];
    const result = await api.generateResponseWithTools('system', [], '', 'Create a PowerPoint', true, [], {
      onArtifact: (_, doc) => artifacts.push(doc),
    });
    if (['fix','plan','twice'].includes(scenario))
      assert.deepEqual(mock.requests[1].tool_choice, {type:'function',name:'pptx_gen'});
    assert.equal(calls, ['plan','fix', 'twice'].includes(scenario) ? 2 : 1, scenario);
    assert.equal(artifacts.length, ['plan','fix', 'draft', 'duplicate'].includes(scenario) ? 1 : 0, scenario);
    if (scenario === 'draft') {
      assert.doesNotMatch(result.content, /Slide 5/);
      assert.match(JSON.stringify(artifacts), /Slide 5 overlaps/);
    }
    assert.match(
      result.content,
      scenario === 'twice'
        ? /Slide 5/
        : scenario === 'draft'
          ? /draft presentation.*before sharing/i
          : ['plan','fix', 'duplicate'].includes(scenario)
            ? /rendering checked|passed final review/i
            : /existing attachments/,
      scenario,
    );
  }
});

test('parallel web requests reserve export and repair slots and retain the first source', async () => {
  const mock = responsesMock();
  mock.outputs[0][2].name = 'web_search';
  mock.outputs[0].push({
    type: 'function_call',
    name: 'web_search',
    arguments: '{"query":"again"}',
    status: 'completed',
    id: 'item_3',
    call_id: 'call_3',
  });
  mock.outputs[1][2].name = 'pptx_gen';
  const executed: string[] = [];
  const api = harness({
    getLimitsSettings: async () => ({
      // One research call plus the two slots reserved by deckResearchLimit.
      maxTotalToolCalls: 3,
      maxPerToolCalls: 2,
      conversationHistoryMessages: 20,
    }),
    getToolDefinitions: async () =>
      ['web_search', 'pptx_gen'].map((name) => ({
        type: 'function',
        function: { name, parameters: { type: 'object', properties: {} } },
      })),
    streamOpenAICompletion: mock.stream,
    isTerminalTool: async (name: string) => name === 'pptx_gen',
    isModelParallelToolCapable: async () => true,
    executeTool: async (name: string) => {
      executed.push(name);
      if (name === 'web_search')
        return JSON.stringify({ results: [{ url: 'https://example.org/report', content: '1200 orders' }] });
      return JSON.stringify({
        success: true,
        review: verifiedReview,
        document: { id: 1, digest: verifiedReview.digest, filename: 'trial.pptx', fileSize: 201, downloadUrl: '/api/documents/1/download' },
      });
    },
  });
  const result = await api.generateResponseWithTools(
    'system',
    [],
    '',
    'Research a PowerPoint with editable charts',
    true,
    [],
  );
  assert.deepEqual(executed, ['web_search', 'pptx_gen']);
  assert.match(JSON.stringify(mock.requests[1].input), /1200 orders/);
  assert.doesNotMatch(JSON.stringify(mock.requests[1].tools), /web_search/);
  assert.equal(result.totalTokens, 18);
  assert.match(result.content, /rendering checked|passed final review/i);
});

for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6']) {
  test(model + ' preserves signed tools on PowerPoint correction and stops locally at the call limit', async () => {
    for (const atLimit of [false, true]) {
      const replies = atLimit ? [claudeMessage(1)] : [claudeMessage(1), claudeMessage(2)];
      for (const [index, reply] of replies.entries()) {
        reply.model = model;
        for (const block of reply.content) {
          if (block.type !== 'tool_use' || atLimit) continue;
          block.name = 'pptx_gen';
          block.input = { title: 'Trial', slides: [{ type: 'title', title: index ? 'Short' : 'Long title' }] };
        }
      }
      const original = structuredClone(replies[0].content);
      const mock = claudeMock(replies);
      const calls: string[] = [];
      const api = harness({
        getAnthropicClient: async () => mock.client,
        getRequestContext: () => ({ effort: { mode: 'standard', task: 'Create a PowerPoint' } }),
        getToolDefinitions: async () => [...tools, {
          type: 'function', function: { name: 'pptx_gen', parameters: { type: 'object', properties: {} } },
        }],
        getLimitsSettings: async () => ({
          maxTotalToolCalls: atLimit ? 1 : 10, maxPerToolCalls: 10, conversationHistoryMessages: 20,
        }),
        isTerminalTool: async (name: string) => name === 'pptx_gen',
        executeTool: async (name: string) => {
          calls.push(name);
          if (atLimit) return JSON.stringify({ success: true });
          if (calls.length === 1) return JSON.stringify({
            success: false, stage: 'render', errorCode: 'SLIDE_LAYOUT', retryable: true,
            slide: 1, error: 'Shorten title.', requestId: 'ref',
          });
          return JSON.stringify({ success: true, review: verifiedReview, document: {
            id: 13, digest: verifiedReview.digest, filename: 'trial.pptx', fileSize: 201,
            downloadUrl: '/api/documents/13/download',
          } });
        },
      });
      const result = await api.generateResponseWithTools('system', [], '', 'Create a PowerPoint', true, [],
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, model);
      assert.deepEqual(calls, atLimit ? ['inspect'] : ['pptx_gen', 'pptx_gen']);
      assert.equal(mock.requests.length, atLimit ? 1 : 2);
      assert.ok(mock.requests.every(r => !('temperature' in r)));
      if (atLimit) {
        assert.match(result.content, /tool budget was exhausted/);
        assert.equal(result.toolCalls, undefined);
      } else {
        const [first, second] = mock.requests;
        assert.deepEqual(second.tools, first.tools);
        assert.deepEqual(second.messages[1].content, original);
        assert.equal(second.system, first.system);
        assert.match(result.content, /rendering checked|passed final review/i);
      }
    }
  });
}

test('Moonshot K2 with thinking sees only pptx_gen in auto mode even if forced tools are advertised', async () => {
  const schema = {type:'object',properties:{title:{},slides:{items:{properties:{refs:{}}}},evidenceMap:{}}};
  let called = false;
  const api = harness({
    getToolDefinitions:async()=>[{type:'function',function:{name:'pptx_gen',parameters:schema}}],
    isMoonshotModel:()=>true, getMoonshotClient:async()=>({}), getMoonshotModelId:()=> 'kimi-k2.7-code',
    isModelForcedToolCapable:async()=>true, isModelThinkingCapable:async()=>true,
    getRequestContext:()=>({effort:{mode:'standard'}}),
    streamOneCompletionWithThinkingRetry:async (_client:unknown, params:OpenAI.Chat.ChatCompletionCreateParamsStreaming)=>{
      called=true;
      assert.equal(params.tool_choice,'auto');
      assert.equal(params.tools?.length,1);
      assert.doesNotMatch(JSON.stringify(params.tools?.[0].type==='function' && params.tools[0].function.parameters),/evidenceMap|refs/);
      assert.ok(schema.properties.evidenceMap);
      return {content:'Outline',totalTokens:2};
    },
  });
  await api.generateResponseWithTools('system',[],'No relevant documents found in the knowledge base.','Create a 10-slide PowerPoint about a fictional theatre. Use illustrative data.',true,[],
    undefined,undefined,undefined,undefined,undefined,undefined,undefined,'moonshot/kimi-k2.7-code');
  assert.ok(called);
});

const researchPrompts = [
  'do a research on one stop shop implemented for citizen and business services by countries. we will be preparing a response for government of Suriname and we will be using this research on presenting our point of view around design, rollout, phases, frameworks and solutions used across countries and dependencies',
  'avoid browser and use search tool',
];
const retrievalTools = ['web_search', 'web_extract', 'browser_task_start', 'browser_task_continue', 'agent__tpl-researcher']
  .map(name => ({type: 'function', function: {name, parameters: {type: 'object', properties: {}}}}));

test('public research pins Tavily before suggested routing for every browser provider and on follow-up', async () => {
  for (const browserMode of ['auto', 'cloud', 'desktop', 'off']) {
    for (const [index, userMessage] of researchPrompts.entries()) {
      const mock = responsesMock();
      mock.outputs.length = 1;
      mock.outputs[0][2].name = 'web_search';
      const calls: string[] = [];
      const api = harness({
        getRequestContext: () => ({browserMode, userMessage, webSearchEnabled:true, browserSessionId:'stale', threadId:'test'}),
        getToolDefinitions: async () => retrievalTools,
        resolveToolRouting: async () => ({matches:[{toolName:'web_search',forceMode:'suggested'}]}),
        determineToolChoice: () => 'auto',
        streamOpenAICompletion: mock.stream,
        executeTool: async (name:string) => {
          calls.push(name);
          return JSON.stringify({results:[{url:'https://example.org/portal'}]});
        },
      });
      const history = index ? [{role:'user',content:researchPrompts[0]}, {role:'assistant',content:'The website is outside the approved hosts.'}] : [];
      await api.generateResponseWithTools('system', history as Parameters<typeof api.generateResponseWithTools>[1], '', userMessage,
        true, [], undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'gpt-6.2-sol');
      assert.deepEqual(mock.requests[0].tool_choice, {type:'function',name:'web_search'});
      assert.doesNotMatch(JSON.stringify(mock.requests[0].tools),/browser_task/);
      if (index) assert.match(JSON.stringify(mock.requests[0].input),/Suriname/);
      assert.equal(mock.requests[1].tool_choice,'auto');
      assert.deepEqual(calls,['web_search']);
    }
  }
});

test('missing, disabled or private search stops before calling any alternative', async () => {
  for (const restriction of [{desktopGrant:'shared'}, {webSearchEnabled:false}, {}]) {
    const userMessage = researchPrompts[0];
    const api = harness({
      getRequestContext: () => ({browserMode:'desktop', userMessage, ...restriction}),
      getToolDefinitions: async () => Object.keys(restriction).length ? retrievalTools : retrievalTools.slice(1),
      streamOpenAICompletion: () => assert.fail('must stop before inference'),
    });
    const result = await api.generateResponseWithTools('system', [], '', userMessage);
    assert.match(result.content,/search is (paused|off|unavailable)/i);
    assert.equal(result.cacheable,false);
  }
});

test('only successful web_search URLs count as researcher evidence, never browser or fabricated results', async () => {
  for (const payload of [{results:[]}, {error:'failed',results:[{url:'https://fake.org'}]},
    {results:[{url:'https://example.org/'},{url:'https://failed.org/',success:false}]}]) {
    const mock = responsesMock();
    mock.outputs[0][2].name = 'web_search';
    mock.outputs[1][2].name = 'browser_task_start';
    const researchUrls = new Set<string>();
    const api = harness({
      getRequestContext: () => ({browserMode:'cloud', researchUrls, userMessage:researchPrompts[0]}),
      getToolDefinitions: async () => retrievalTools,
      streamOpenAICompletion: mock.stream,
      executeTool: async (name:string) => {
        assert.equal(name,'web_search');
        return JSON.stringify(payload);
      },
    });
    const result = await api.generateResponseWithTools('system', [], '', 'Delegated work');
    assert.equal(result.toolExecutionResults[1].success,false);
    assert.deepEqual([...researchUrls],payload.results.length===2 ? ['https://example.org/'] : []);
  }
});

test('Cloud research uses compact evidence, restores full tool results and reads a saved passage offline', async () => {
  const mock = responsesMock();
  mock.outputs[0][2].name = 'web_search';
  mock.outputs[1][2].name = 'read_web_evidence';
  mock.outputs[1][2].arguments = '{"id":"W1"}';
  const userMessage = researchPrompts[0];
  const source = JSON.stringify({
    query: 'public query',
    results: [{ url: 'https://example.org/source', content: 'text '.repeat(650) + 'recoverable' }],
    _toolOutcome: { provider: 'tavily', httpStatus: 200, requestId: 'NO_WIRE' },
    answer: 'provider answer',
  });
  const dispatched: string[] = [];
  const logs: unknown[] = [];
  const api = harness({
    getRequestContext: () => ({ browserMode: 'cloud', userMessage, webSearchEnabled: true }),
    getToolDefinitions: async () => retrievalTools,
    logger: {
      info: (name: string, data: unknown) => {
        if (name.startsWith('[Research]')) logs.push(data);
      },
      debug: noop,
      warn: noop,
    },
    streamOpenAICompletion: mock.stream,
    executeTool: async (name: string) => {
      dispatched.push(name);
      return source;
    },
  });
  const result = await api.generateResponseWithTools(
    'system',
    [],
    '',
    userMessage,
    true,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    'gpt-6.2-sol',
  );
  assert.deepEqual(dispatched, ['web_search']);
  assert.doesNotMatch(JSON.stringify(mock.requests[1].input), /NO_WIRE|recoverable|provider answer/);
  assert.match(JSON.stringify(mock.requests[2].input), /recoverable/);
  assert.equal(result.fullHistory.find((m) => m.role === 'tool')?.content, source);
  assert.equal(logs.length, 4);
  assert.doesNotMatch(JSON.stringify(logs), /NO_WIRE|public query|example.org/);
});

test('mixed research requests and selected categories retain authorized specialist tools', async () => {
  for (const [userMessage, categories] of [
    ['Research a topic and create a spreadsheet', []],
    [researchPrompts[0], [1]],
  ] as const) {
    const mock = responsesMock();
    mock.outputs.length = 1;
    mock.outputs[0][2].name = 'web_search';
    const api = harness({
      getRequestContext: () => ({ browserMode: 'cloud', userMessage, webSearchEnabled: true }),
      getToolDefinitions: async () => retrievalTools,
      streamOpenAICompletion: mock.stream,
    });
    await api.generateResponseWithTools(
      'system',
      [],
      '',
      userMessage,
      true,
      [...categories],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'gpt-6.2-sol',
    );
    assert.match(JSON.stringify(mock.requests[0].tools), /tpl-researcher/);
  }
});

test('Cloud research removes stale links from chunks, history and answer without another search', async () => {
  const url = 'https://public.example.org/services';
  const raw = 'Service [reference](' + url + ').';
  const streamed: string[] = [];
  const dispatched: string[] = [];
  const userMessage = researchPrompts[0];
  const mock = responsesMock();
  mock.outputs.length = 1;
  mock.outputs[0][2].name = 'web_search';
  const api = harness({
    CitationHealth: class extends CitationHealth {
      constructor(scope: string, emit: (text: string) => void) {
        super(scope, emit, async () => ({status: 410}));
      }
    },
    getRequestContext: () => ({browserMode:'cloud', userMessage,webSearchEnabled:true}),
    getToolDefinitions: async () => retrievalTools,
    executeTool: async (name: string) => {
      dispatched.push(name);
      return JSON.stringify({results:[{url,content:'Evidence'}]});
    },
    streamOpenAICompletion: async (...args: Parameters<typeof mock.stream>) => {
      const result = await mock.stream(...args);
      if (result.tool_calls?.length) return result;
      for (const chunk of ['Service [ref','erence](',url,').']) args[2]?.onChunk?.(chunk);
      return {...result, content:raw};
    },
  });
  const result = await api.generateResponseWithTools('system', [], '', userMessage, true, [],
    {onChunk: text=>streamed.push(text)},undefined,undefined,undefined,undefined,undefined,undefined,'gpt-6.2-sol');
  assert.deepEqual(dispatched,['web_search']);
  assert.equal(result.content,'Service reference (source unavailable).');
  assert.ok(streamed.join('').endsWith(result.content));
  assert.ok(!streamed.join('').includes(url));
  assert.ok(!JSON.stringify(result.fullHistory.filter(m=>m.role==='tool')).includes(url));
});

test('Claude chat meters each round once, caches stable instructions and preserves signed replay', async () => {
  const replies = [claudeMessage(1), claudeMessage(2, 'end_turn')];
  for (const r of replies) Object.assign(r.usage, { cache_creation_input_tokens: 1000, cache_read_input_tokens: 2000 });
  const mock = claudeMock(replies);
  const entries: { usage: unknown; category: string; userId: number }[] = [];
  const api = harness({
    getAnthropicClient: async () => ({ ...mock.client, baseURL: 'https://api.anthropic.com' }),
    recordTokenUsage: (row: typeof entries[number]) => entries.push(row),
    withClaudeCache: (req: Anthropic.MessageCreateParams, url: string, opts: object) => withClaudeCache(req, url, { ...opts, mode: 'auto' }),
  });
  const reply = await api.generateResponseWithTools('policy\n\nprivate', [], '', 'inspect', true, [],
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'claude-opus-5-6',
    undefined, undefined, undefined, false, undefined, { category: 'chat', userId: 7, stableSystem: 'policy' });
  assert.equal(reply.totalTokens, 6018);
  assert.equal(entries.length, 2);
  for (const row of entries) {
    assert.equal(row.category, 'chat');
    assert.equal(row.userId, 7);
    assert.equal(providerUsage(row.usage).total, 3009);
  }
  for (const req of mock.requests) {
    assert.deepEqual(req.cache_control, { type: 'ephemeral' });
    assert.ok(Array.isArray(req.system));
    assert.equal(req.system[0].text, 'policy');
    assert.equal(req.system[1].cache_control, undefined);
  }
  assert.deepEqual(mock.requests[1].messages[1].content, claudeMessage(1).content);
});

test('requested file sets run workbook first and recover only missing exports once',async()=>{
 for(const mode of ['batch','partial','still missing']){
  const mock=responsesMock();
  const call=(id:string,format:string)=>({type:'function_call',id:'item_'+id,call_id:'call_'+id,name:format==='xlsx'?'xlsx_gen':'doc_gen',arguments:JSON.stringify({format}),status:'completed'});
  mock.outputs[0].splice(2,1,...(mode==='batch'?[call('a','md'),call('b','xlsx')]:[call('b','xlsx')]));
  mock.outputs[1].splice(2,1,call('c','xlsx'),...(mode==='partial'?[call('d','md')]:[]));
  const executed:string[]=[];
  const api=harness({
   getToolDefinitions:async()=>['doc_gen','xlsx_gen'].map(name=>({type:'function',function:{name,parameters:{type:'object',properties:{}}}})),
   streamOpenAICompletion:mock.stream,isModelParallelToolCapable:async()=>true,
   TERMINAL_TOOLS:new Set(['doc_gen','xlsx_gen']),
   isTerminalTool:async()=>true,
   executeTool:async(_:string,raw:string)=>{
    const {format}=JSON.parse(raw);
    const id=executed.push(format);
    return JSON.stringify({
      success:true, review:{format,digest:format,passed:true,minorNotes:['body · uneven spacing'],correctedIssues:['Income changed from 26 to 24']},
      document:{digest:format==='md'?format:'unmatched',fileType:format,id,filename:'file.'+format,fileSize:99,downloadUrl:'/api/documents/'+id+'/download'}
    });
   }
  });
  const chunks:string[]=[];
  const result=await api.generateResponseWithTools('system',[], '', 'Generate two files, an Excel workbook and a Markdown memo.',true,[],{onChunk:c=>chunks.push(c)});
  for (const output of [chunks.join(''),result.content]) {
    if (mode!=='still missing') assert.match(output,/file\.md[\s\S]*Income changed from 26 to 24[\s\S]*Optional formatting notes[\s\S]*body · uneven spacing/);
    assert.doesNotMatch(output,/file\.xlsx/);
  }
  assert.deepEqual(executed,mode==='still missing'?['xlsx']:['xlsx','md']);
  assert.equal(mock.requests.length,mode==='batch'?1:2);
  assert.match(result.content,mode==='still missing'?/Missing requested formats · md/:/I prepared 2 files/);
 }
});

const selectionTools = [
  'web_search',
  'pptx_gen',
  'kb_summary',
  'kb_search',
  'kb_read',
  'chart_gen',
  'agent__one',
  'mcp_example',
].map(name => ({ type: 'function' as const, function: { name, parameters: { type: 'object', properties: {} } } }));
const clarification = { type: 'function', function: { name: 'request_clarification' } };
const chatTurn = (
  api: ReturnType<typeof harness>,
  model: string,
  prompt: string,
  context = '',
  categories: number[] = [],
) =>
  api.generateResponseWithTools(
    'policy\n\nextra',
    [],
    context,
    prompt,
    true,
    categories,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    ['web_search'],
    undefined,
    model,
    false,
    'user',
    'thread',
    false,
    undefined,
    { category: 'chat', stableSystem: 'policy' },
  );

test('GLM receives authorized web search on the first chat call, with or without a research trigger', async () => {
  const visitor = 'What are the best places to visit in straw market in nassau';
  for (const prompt of [visitor, 'How do I navigate to the market?', 'What is a good day to visit Nassau?',
    'Explain gravity', 'Use only the knowledge base', 'Visit https://example.org']) {
    const blocked = prompt === 'Use only the knowledge base' || prompt.startsWith('Visit https:');
    const dispatched: string[] = [];
    const requests: OpenAI.Chat.ChatCompletionCreateParamsStreaming[] = [];
    const api = harness({
      isFireworksModel: () => true, getFireworksClient: async () => ({}),
      getFireworksModelId: () => 'accounts/fireworks/models/glm-5p3-flash',
      getRequestContext: () => ({userMessage:prompt, browserMode:'auto', webSearchEnabled:true}),
      getToolDefinitions: async () => [...selectionTools, ...retrievalTools.slice(1)],
      REQUEST_CLARIFICATION_TOOL: clarification,
      streamOneCompletionWithThinkingRetry: async (_client:unknown, request:OpenAI.Chat.ChatCompletionCreateParamsStreaming) => {
        requests.push({...request});
        if (prompt === visitor && requests.length === 1)
          return {content:null, totalTokens:5, tool_calls:[{type:'function', id:'search-1',
            function:{name:'web_search', arguments:'{"query":"Nassau Straw Market"}'}}]};
        return {content:'done', totalTokens:5};
      },
      executeTool: async (name:string) => {
        dispatched.push(name);
        return JSON.stringify({results:[{url:'https://example.org/nassau',content:'Straw Market'}]});
      },
    });
    await api.generateResponseWithTools('system', [], '', prompt, true, [], undefined, undefined, undefined,
      undefined, undefined, [], undefined, 'fireworks/glm-5p3-flash', false, 'user', 'thread', false,
      undefined, {category:'chat'});
    const names = requests[0].tools?.map(t => t.type === 'function' && t.function.name);
    assert.equal(names?.includes('web_search'), !blocked, prompt);
    if (prompt === visitor) {
      assert.deepEqual(requests[0].tool_choice, {type:'function', function:{name:'web_search'}});
      assert.ok(!names?.includes('browser_task_start'));
    } else if (!blocked) {
      assert.ok(names?.includes(EXPAND_CHAT_TOOLS), prompt);
      assert.ok(!requests[0].tool_choice || requests[0].tool_choice === 'auto');
    }
    assert.deepEqual(dispatched, prompt === visitor ? ['web_search'] : []);
  }
});

test('no tools retains the Claude first-turn cache, stable prefix and actual grounding', async () => {
  const mock = claudeMock([claudeMessage(1, 'end_turn'), claudeMessage(2, 'end_turn')]);
  const api = harness({
    getAnthropicClient: async () => ({ ...mock.client, baseURL: 'https://api.anthropic.com' }),
    withClaudeCache: (req: Anthropic.MessageCreateParams, url: string, opts: object) =>
      withClaudeCache(req, url, { ...opts, mode: 'auto' }),
    getToolDefinitions: () => assert.fail('explicitly disabled'),
    formatUserMessage: (_ctx: unknown, context: string, user: string) => context + ' ' + user,
  });
  const p = 'Read the list. Do not use tools or save anything. Reply with just the answer.';
  await chatTurn(api, 'claude-opus-5-6', p, 'No relevant documents found in the knowledge base.');
  await chatTurn(api, 'claude-opus-5-6', p, 'actual source');
  for (const req of mock.requests) {
    assert.equal(req.tools, undefined);
    assert.equal(req.tool_choice, undefined);
    assert.deepEqual(req.cache_control, { type: 'ephemeral' });
    assert.ok(Array.isArray(req.system));
    assert.deepEqual(req.system[0].cache_control, { type: 'ephemeral' });
  }
  assert.equal(mock.requests[0].messages[0].content, p);
  assert.equal(mock.requests[1].messages[0].content, 'actual source ' + p);
});

test('Astra tool-free turn keeps Responses and rejects any invented tool before dispatch', async () => {
  const mock = responsesMock();
  const api = harness({
    executeTool: () => assert.fail('unexpected dispatch'),
    streamOpenAICompletion: (
      model: string,
      messages: Parameters<typeof mock.stream>[1],
      opts: Parameters<typeof mock.stream>[2],
    ) => {
      assert.ok(shouldUseOpenAIResponses(model, messages, opts));
      return mock.stream(model, messages, opts);
    },
  });
  await assert.rejects(
    chatTurn(api, 'gpt-6.3-astra', 'Answer. Do not use tools.'),
    /outside the selected catalog/,
  );
  assert.equal(mock.requests.length, 1);
  assert.ok(!mock.requests[0].tools);
});

for (const parallel of [true, false]) {
  test(
    'knowledge tools execute in order with stable schemas and no additional calls, parallel=' + parallel,
    async () => {
      const offered: string[][] = [],
        executed: string[] = [];
      let active = 0,
        peak = 0;
      const api = harness({
        getToolDefinitions: async () => selectionTools,
        REQUEST_CLARIFICATION_TOOL: clarification,
        isModelParallelToolCapable: async () => parallel,
        executeTool: async (name: string) => {
          executed.push(name);
          peak = Math.max(peak, ++active);
          await new Promise(resolve => setTimeout(resolve, 2));
          active--;
          return '{"success":true}';
        },
        streamOpenAICompletion: async (
          _model: string,
          messages: OpenAI.Chat.ChatCompletionMessageParam[],
          opts: { tools: typeof tools },
        ) => {
          offered.push(opts.tools.map(t => t.function.name));
          const n = offered.length;
          if (n === 3) {
            assert.deepEqual(
              messages.filter(m => m.role === 'tool').map(m => m.tool_call_id),
              ['a', 'b', 'c'],
            );
            return { content: 'done', totalTokens: 10 };
          }
          return {
            content: null,
            totalTokens: 10,
            tool_calls: (n === 1
              ? [
                  ['a', 'kb_summary'],
                  ['b', 'kb_search'],
                ]
              : [['c', 'kb_read']]
            ).map(([id, name]) => ({ id, type: 'function', function: { name, arguments: '{}' } })),
          };
        },
      });
      const result = await chatTurn(api, 'gpt-6.3-astra', 'Use the knowledge base');
      assert.equal(result.totalTokens, 30);
      assert.deepEqual(executed, ['kb_summary', 'kb_search', 'kb_read']);
      assert.equal(peak, parallel ? 2 : 1);
      assert.equal(offered.length, 3);
      for (const names of offered)
        assert.deepEqual(names, [
          'kb_summary',
          'kb_search',
          'kb_read',
          'request_clarification',
          EXPAND_CHAT_TOOLS,
        ]);
    },
  );
}

test('one fallback restores only permitted tools and preserves encrypted reasoning, call IDs and limits', async () => {
  const mock = responsesMock();
  mock.outputs[0][2].name = EXPAND_CHAT_TOOLS;
  mock.outputs[1][2].name = 'mcp_example';
  const executed: string[] = [];
  const api = harness({
    getToolDefinitions: async () => selectionTools,
    REQUEST_CLARIFICATION_TOOL: clarification,
    streamOpenAICompletion: mock.stream,
    executeTool: async (name: string) => {
      executed.push(name);
      return '{"success":true}';
    },
  });
  const result = await chatTurn(api, 'gpt-6.3-astra', 'Explain the result');
  const names = mock.requests.map(r => (r.tools as Array<{ name: string }>).map(t => t.name));
  assert.deepEqual(names[0], [EXPAND_CHAT_TOOLS]);
  assert.ok(!names[1].includes('web_search') && !names[1].includes(EXPAND_CHAT_TOOLS));
  assert.ok(names[1].includes('mcp_example') && names[1].includes('pptx_gen'));
  assert.deepEqual(names[1], names[2]);
  assert.equal(result.totalTokens, 27);
  assert.deepEqual(executed, ['mcp_example']);
  assert.match(JSON.stringify(mock.requests[1].input), /cipher-1/);
  assert.match(JSON.stringify(mock.requests[1].input), /call_1/);
});

for (const model of ['claude-opus-5-6', 'claude-fable-5-2', 'claude-mythos-5-2']) {
  test(model + ' restores authorized tools once without changing signed state or cache placement', async () => {
    const first = claudeMessage(1),
      second = claudeMessage(2);
    for (const block of first.content) if (block.type === 'tool_use') block.name = EXPAND_CHAT_TOOLS;
    for (const block of second.content) if (block.type === 'tool_use') block.name = 'mcp_example';
    const mock = claudeMock([first, second, claudeMessage(3, 'end_turn')]);
    const executed: string[] = [];
    const api = harness({
      getAnthropicClient: async () => ({ ...mock.client, baseURL: 'https://api.anthropic.com' }),
      getToolDefinitions: async () => selectionTools,
      REQUEST_CLARIFICATION_TOOL: clarification,
      withClaudeCache: (req: Anthropic.MessageCreateParams, url: string, opts: object) =>
        withClaudeCache(req, url, { ...opts, mode: 'auto' }),
      executeTool: async (name: string) => {
        executed.push(name);
        return '{"success":true}';
      },
    });
    await chatTurn(api, model, 'Make a chart');
    assert.deepEqual(executed, ['mcp_example']);
    assert.equal(mock.requests.length, 3);
    assert.deepEqual(
      mock.requests[0].tools?.map(t => t.name),
      ['chart_gen', EXPAND_CHAT_TOOLS],
    );
    assert.deepEqual(mock.requests[1].messages[1].content, first.content);
    assert.deepEqual(mock.requests[2].messages[3].content, second.content);
    assert.deepEqual(mock.requests[1].tools, mock.requests[2].tools);
    for (const r of mock.requests) {
      assert.equal(
        r.tools?.some(t => t.name === 'web_search'),
        false,
      );
      assert.deepEqual(r.tools?.at(-1)?.cache_control, { type: 'ephemeral' });
      assert.equal(r.tools?.filter(t => t.cache_control).length, 1);
    }
  });
}

for (const provider of ['Mistral', 'Gemini', 'Ollama', 'Moonshot', 'DeepSeek', 'Fireworks']) {
  test(provider + ' receives the selected definitions on its native or compatible route', async () => {
    const sent: string[][] = [];
    function reply(opts: { tools?: typeof tools }) {
      sent.push((opts.tools ?? []).map(t => t.function.name));
      return { content: 'done', totalTokens: 5 };
    }
    const api = harness({
      ['is' + provider + 'Model']: () => true,
      ['get' + provider + 'Client']: async () => ({}),
      ['get' + provider + 'ModelId']: (s: string) => s,
      OLLAMA_ALLOWED_TOOLS: new Set(['chart_gen', 'pptx_gen', 'diagram_gen']),
      getToolDefinitions: async () => [...selectionTools, { type: 'function', function: { name: 'diagram_gen' } }],
      REQUEST_CLARIFICATION_TOOL: clarification,
      streamOneCompletionWithThinkingRetry: async (_c: unknown, params: { tools?: typeof tools }) => reply(params),
      ['stream' + provider + 'Completion']: async (_m: string, _msgs: unknown, params: { tools?: typeof tools }) =>
        reply(params),
    });
    await chatTurn(api, provider.toLowerCase(), 'Make a chart');
    await chatTurn(api, provider.toLowerCase(), 'No tools. Add 2 and 3.');
    assert.deepEqual(sent, [['chart_gen', EXPAND_CHAT_TOOLS], []]);
  });
}

for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6']) {
  test(model + ' retries only the truncated HTML call, preserving the signed evidence', async () => {
    const partial = claudeMessage(2);
    const complete = claudeMessage(3);
    partial.stop_reason = 'max_tokens';
    for (const turn of [partial, complete]) {
      for (const b of turn.content) if (b.type === 'tool_use') b.name = 'html_gen';
    }
    const mock = claudeMock([claudeMessage(1),partial,complete]);
    const executed: string[] = [];
    const billing: unknown[] = [];
    const api = harness({
      getAnthropicClient: async () => mock.client,
      getEffectiveMaxTokens: async (_m:string,large:boolean,retry:boolean) => {
        assert.ok(large);
        return retry ? 65536 : 32768;
      },
      resolveRequestBudget: async (_m:string, opts:{requestedMaxTokens:number}) =>
        ({inputLimit:100000,maxOutputTokens:opts.requestedMaxTokens}),
      getToolDefinitions: async () => [...tools,{type:'function',function:{name:'html_gen'}}],
      recordTokenUsage: (v:unknown) => billing.push(v),
      executeTool: async (name:string, args:string) => {
        executed.push(name + ':' + JSON.parse(args).turn);
        return JSON.stringify(name === 'inspect' ? {success:true,data:'source'} : {
          success:true,document:{id:1,fileType:'html',filename:'book.html',fileSize:10,downloadUrl:'/api/documents/1/download'},
        });
      },
      isTerminalTool: async (name:string) => name === 'html_gen',
      TERMINAL_TOOLS: new Set(['html_gen']),
    });
    await chatTurn(api,model,'Prepare a comprehensive HTML ebook with sections and architecture diagrams.');
    assert.deepEqual(mock.requests.map(r=>r.max_tokens),[32768,32768,65536]);
    assert.deepEqual(mock.requests[1].messages,mock.requests[2].messages);
    assert.match(JSON.stringify(mock.requests[0].tools!.find(t=>t.name==='html_gen')),/outline/);
    assert.deepEqual(executed,['inspect:1','html_gen:3']);
    assert.equal(billing.length,3);
  });
}

test('resume dispatches the saved HTML outline once without planner, research, or native replay', async () => {
  const model = 'claude-opus-5-6';
  const mock = claudeMock([]);
  const request = 'Prepare a comprehensive HTML ebook with an architecture diagram.';
  const calls: string[] = [];
  const state = { title:'OSS', kind:'book', outline:'{"chapters":[]}', model };
  const restore = (enabled:boolean) => harness({
    getRequestContext: () => ({htmlRecovery:{state}}),
    getAnthropicClient: async () => mock.client,
    getToolDefinitions: async () => enabled ? [...tools,{type:'function',function:{name:'html_gen'}}] : tools,
    executeTool: async (name:string,raw:string) => {
      calls.push(name);
      assert.deepEqual(JSON.parse(raw),{title:'OSS',content:state.outline,page_type:'book'});
      return JSON.stringify({success:true,document:{
        id:5, filename:'book.html', fileType:'html', fileSize:22, downloadUrl:'/api/documents/5/download',
      }});
    },
    isTerminalTool: async (name:string) => name === 'html_gen',
    TERMINAL_TOOLS: new Set(['html_gen']),
  });
  await chatTurn(restore(true),model,request);
  await assert.rejects(chatTurn(restore(false),model,request),/original model and HTML generator/);
  await assert.rejects(chatTurn(restore(true),'claude-sonnet-5-6',request),/original model and HTML generator/);
  assert.deepEqual(calls,['html_gen']);
  assert.equal(mock.requests.length,0);
});

test('ebook routing and delegated research exclude recursive agent calls before dispatch', async () => {
  for (const nested of [false,true]) {
    const mock = claudeMock([claudeMessage(1)]);
    const prompt = nested ? 'Check government portals' : 'Prepare an HTML ebook about government portals';
    const agent = 'agent__tpl-researcher';
    const api = harness({
      getAnthropicClient: async () => mock.client,
      getRequestContext: () => nested ? {agentPath:['tpl-researcher','other']} : {},
      getToolDefinitions: async () => ['html_gen',agent,'web_extract','inspect'].map(name => ({type:'function',function:{name}})),
      isAgentTool: (name:string) => name.startsWith('agent__'),
      isTerminalTool: async () => true,
      TERMINAL_TOOLS: new Set(['inspect']),
    });
    await chatTurn(api,'claude-opus-5-6',prompt);
    const names = mock.requests[0].tools?.map(t=>t.name);
    assert.ok(names?.includes('inspect'));
    assert.ok(!names?.includes(agent));
    if (!nested) assert.ok(names?.includes('html_gen'));
  }
});

test('HTML retry respects the ceiling, never retries mixed calls, and stops after one retry', async () => {
  for (const mode of ['capped','mixed','repeated']) {
    const failed = claudeMessage(1);
    failed.stop_reason='max_tokens';
    if (mode === 'mixed') failed.content.push(structuredClone(failed.content.at(-1)!));
    const block = failed.content.at(-1)!;
    if (block.type === 'tool_use') block.name='html_gen';
    const mock = claudeMock([failed,failed]);
    await assert.rejects(harness().streamAnthropicCompletion(mock.client,{
      model:'claude-sonnet-5-6',messages:[{role:'user',content:'book'}],max_tokens:4096,
      retryHtmlLimit:async()=>mode==='capped'?4096:8192,
    }),/output limit/);
    assert.equal(mock.requests.length,mode==='repeated'?2:1);
  }
});

test('forced, scoped, mixed and grounded tool requests stay on the authorized route', async () => {
  const sent: Array<{ names: string[]; choice: unknown }> = [];
  const api = harness({
    SKILL_MAPPABLE_TOOLS: new Set(['chart_gen', 'web_search']),
    getToolDefinitions: async () => selectionTools,
    REQUEST_CLARIFICATION_TOOL: clarification,
    resolveSkills: async (_cats: number[], msg: string) =>
      msg.includes('forced')
        ? { toolRouting: { matches: [{ toolName: 'mcp_example', forceMode: 'required' }] } }
        : {},
    determineToolChoice: () => ({ type: 'function', function: { name: 'mcp_example' } }),
    streamOpenAICompletion: async (
      _m: string,
      _msgs: unknown,
      opts: { tools: typeof tools; toolChoice: unknown },
    ) => {
      sent.push({ names: opts.tools.map(t => t.function.name), choice: opts.toolChoice });
      return { content: 'done', totalTokens: 10 };
    },
  });
  await chatTurn(api, 'gpt-6.3-astra', 'Draw a forced chart');
  await chatTurn(api, 'gpt-6.3-astra', 'Draw a chart', '', [1]);
  await chatTurn(api, 'gpt-6.3-astra', 'Draw a chart and a diagram');
  await chatTurn(api, 'gpt-6.3-astra', 'Draw a chart', 'a retrieved passage');
  assert.deepEqual(sent[0].choice, { type: 'function', function: { name: 'mcp_example' } });
  assert.equal(sent.length, 4);
  for (const { names } of sent)
    assert.deepEqual(names, [...selectionTools.slice(1).map(t => t.function.name), 'request_clarification']);
});

test('parallel extraction reports native call IDs and individual durations, then removes the tool at its configured limit', async () => {
  const mock = responsesMock();
  const userMessage = 'Research public records';
  const researchTurn = new ResearchTurn(userMessage);
  mock.outputs[0][2].name = 'web_search';
  const template = mock.outputs[1][2];
  assert.ok(template.name);
  mock.outputs[1].splice(2, 1, ...[1, 2, 3].map(i => ({
    ...template, name: 'web_extract', call_id: 'extract_' + i, id: 'item_extract_' + i, arguments: JSON.stringify({ i, query: 'key finding' }),
  })));
  mock.outputs.push([{ ...template, name: 'web_extract', call_id: 'extract_4', id: 'item_extract_4', arguments: '{"i":4}' }]);
  const starts: string[] = [];
  const ends = new Map<string, { success: boolean; duration: number }>();
  const api = harness({
    getRequestContext: () => ({ userMessage, researchTurn, webSearchEnabled: true }),
    getToolDefinitions: async () => retrievalTools,
    isModelParallelToolCapable: async () => true,
    streamOpenAICompletion: mock.stream,
    executeTool: async (name: string, raw: string) => {
      if (name === 'web_search') return '{"results":[]}';
      const { i } = JSON.parse(raw);
      return researchTurn.extract(String(i), async () => {
        if (i === 1) await new Promise(resolve => setTimeout(resolve, 60));
        return JSON.stringify([{ success: true, url: 'https://example.org/' + i, content: 'noise '.repeat(700) + 'key finding' }]);
      }, { extractStandardLimit: 4 });
    },
  });
  const response = await api.generateResponseWithTools('system', [], '', userMessage, true, [], {
    onToolStart: (_, __, id) => starts.push(id!),
    onToolEnd: (_, success, duration, __, id) => { ends.set(id!, { success, duration }); },
  }, undefined, undefined, undefined, undefined, undefined, undefined, 'gpt-6.2-sol');
  assert.deepEqual(response.toolExecutionResults.filter(row => row.toolName === 'web_extract')
    .map(row => row.resultCount), [1,1,1,1]);
  assert.match(JSON.stringify(mock.requests[2].input), /key finding/);
  assert.deepEqual(starts, ['call_1', 'extract_1', 'extract_2', 'extract_3', 'extract_4']);
  assert.deepEqual([...ends.keys()], starts);
  assert.ok(ends.get('extract_1')!.duration > ends.get('extract_2')!.duration);
  assert.match(JSON.stringify(mock.requests[2].tools), /web_extract/);
  assert.doesNotMatch(JSON.stringify(mock.requests[3].tools), /web_extract/);
});

test('a research-first presentation revision that returns a slide outline gets one export-only continuation', async () => {
  const prompt = 'Research the country comparisons. Do a comprehensive research and prepare a revised presentation to be used for our proposal.';
  const catalogue = ['web_search', 'pptx_gen'].map(name => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } }));
  for (const deliver of [true,false]) {
    let round = 0;
    const executed: string[] = [];
    const api = harness({
      getToolDefinitions: async () => catalogue,
      isTerminalTool: async (name: string) => name === 'pptx_gen',
      streamOpenAICompletion: async (_: string, messages: unknown[], options: {tools: typeof catalogue;toolChoice: unknown}) => {
        round++;
        if (round === 2) return { content: 'Slide 1 — Proposal', totalTokens: 5 };
        if (round === 3) {
          assert.deepEqual(options.tools.map(t => t.function.name), ['pptx_gen']);
          assert.deepEqual(options.toolChoice, { type: 'function', function: { name:'pptx_gen' } });
          assert.match(JSON.stringify(messages), /existing service/);
          if (!deliver) return {content:'Slide 1 — still prose', totalTokens: 5};
        }
        assert.ok(round === 1 || round === 3);
        return {content:null,totalTokens:5,tool_calls:[{id:'c'+round,type:'function',function:{
          name: round===1?'web_search':'pptx_gen',arguments:round===1?'{"query":"case studies"}':'{"title":"Proposal","slides":[{"type":"title","title":"Proposal"}]}',
        }}]};
      },
      executeTool: async (name: string) => {
        executed.push(name);
        return name==='web_search' ? JSON.stringify({results:[{url:'https://example.org/service',content:'existing service'}]}) :
          JSON.stringify({success:true,review:verifiedReview,document:{id:3,digest:verifiedReview.digest,filename:'trial.pptx',fileSize:201,downloadUrl:'/api/documents/3/download'}});
      },
    });
    const result = await api.generateResponseWithTools('system', [], '', prompt, true, []);
    assert.equal(round,3);
    assert.deepEqual(executed,deliver ? ['web_search','pptx_gen'] : ['web_search']);
    assert.match(result.content,deliver ? /rendering checked|passed final review/i : /No PowerPoint attachment/);
    assert.doesNotMatch(result.content,/Slide 1/);
  }
});

test('a singular update or an unclassified tool invocation merges a one-page repair into the original deck', async () => {
  for (const prompt of ['Update slide with country and oecd best practices.', 'Refresh the proposal']) {
    const slides = Array.from({length:10},(_,i)=>({type:'content',title:'Topic '+i,content:'Discuss',speakerNotes:'Source: https://example.org/'+i}));
    let calls=0;
    const api=harness({
      getToolDefinitions:async()=>deckTools,
      isTerminalTool:async(name:string)=>name==='pptx_gen',
      streamOpenAICompletion:async()=>({content:null,totalTokens:5,tool_calls:[{id:'c'+calls,type:'function',function:{name:'pptx_gen',
        arguments:JSON.stringify({title:'Brief',slides:calls?[{type:'content',title:'Topic 4',content:'Review'}]:slides})}}]}),
      executeTool:async(_:string,raw:string)=>{
        calls++;
        if(calls===1)return JSON.stringify({success:false,retryable:true,stage:'render',errorCode:'SLIDE_LAYOUT',slide:5,requestId:'ref',error:'Needs space.'});
        const expected=structuredClone(slides);
        expected[4].content='Review';
        assert.deepEqual(JSON.parse(raw).slides,expected);
        return JSON.stringify({success:true,review:verifiedReview,document:{id:3,digest:verifiedReview.digest,filename:'trial.pptx',fileSize:201,downloadUrl:'/api/documents/3/download'}});
      },
    });
    const result=await api.generateResponseWithTools('system',[], '',prompt,true,[]);
    assert.equal(calls,2);
    assert.match(result.content,/rendering checked|passed final review/i);
  }
});

for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6']) {
  test(model + ' keeps the signed research prefix unchanged across successive search calls', async () => {
    const prompt = 'Research one stop shops for citizens and businesses in different countries for Suriname';
    const replies = [claudeMessage(1),claudeMessage(2),claudeMessage(3,'end_turn')];
    for (const reply of replies) {
      reply.model = model;
      for (const block of reply.content) if (block.type==='tool_use') block.name='web_search';
    }
    const mock=claudeMock(replies);
    const api=harness({
      getAnthropicClient:async()=>mock.client,
      getRequestContext:()=>({userMessage:prompt,webSearchEnabled:true,researchUrls:['https://example.org/']}),
      getToolDefinitions:async()=>retrievalTools,
      executeTool:async()=>JSON.stringify({results:[{url:'https://example.org/research',content:'Service delivery. '.repeat(140)}]}),
    });
    await api.generateResponseWithTools('system',[], '',prompt,true,[],undefined,undefined,undefined,undefined,undefined,undefined,undefined,model);
    assert.equal(mock.requests.length,3);
    const [,prior,next]=mock.requests;
    assert.match(JSON.stringify(prior.messages), /Service delivery/);
    assert.deepEqual(next.messages.slice(0,prior.messages.length),prior.messages);
    assert.deepEqual(next.tools,prior.tools);
  });
}

test('resume accepts only authorized exports and never executes unrelated saved actions', async () => {
  const model = 'claude-opus-5-6';
  const mock = claudeMock([]);
  const calls: string[] = [];
  const run = (name: string, enabled=true) => chatTurn(harness({
    getRequestContext: () => ({htmlRecovery:{
      state:{kind:'artifact',model,steps:[{name,raw:'{"action":"deploy"}'}]},
      execute:async (i:number,tool:string) => {
        assert.equal(i,0);
        calls.push(tool);
        return JSON.stringify({success:true, visualizationHint:{chartType:'bar'},data:[]});
      },
    }}),
    getAnthropicClient:async()=>mock.client,
    getToolDefinitions:async()=>enabled?[...tools,{type:'function',function:{name}}]:tools,
    isTerminalTool:async()=>true,TERMINAL_TOOLS:new Set(['chart_gen']),
  }),model,'Create a chart of pilot volumes.');
  await run('chart_gen');
  for (const name of ['site_project','send_email','agent__writer','web_search'])
    await assert.rejects(run(name),/original export tool/);
  await assert.rejects(run('chart_gen',false),/original export tool/);
  assert.deepEqual(calls,['chart_gen']);
  assert.equal(mock.requests.length,0);
});

test('a draft reply summarizes scope and material gaps without publishing reviewer instructions', () => {
  const data = {
    document: {title:'Suriname citizen services',slideCount:33,sections:['Service design','Deployment','Onboarding']},
    review: { issues:['Page 9 · format · Match every country comparison to a retrieved source.',
      'Page 13 · Overlapping arrows in diagram.'], pages:33, passed:false },
  };
  const summary = deckSummary(data);
  assert.equal(summary, 'I prepared a 33-slide draft presentation for “Suriname citizen services”. It covers Service design, Deployment, and Onboarding. Before sharing, verify the sources for the country comparison and check the diagrams.');
  assert.doesNotMatch(summary, /Page 9|format ·|reviewer|Match every/);
  assert.match(deckStatus(data), /Page 9/);
});


test('file writers reserve output separately and keep evidence beyond the old 64K character cut', async () => {
  for (const task of ['Create an Excel workbook', 'Build an HTML report', 'Prepare a consulting proposal with diagrams', 'Create a PowerPoint']) {
    const team = new TeamWorkspace();
    team.start('run', [{id:'owner',name:'Business',role_family:'planner'}], task);
    const sections = Array.from({length:60}, (_,i) => '## Service ' + i + '\n' + 'x'.repeat(1400));
    team.commit(0,{step:1,model:'m',revision:0}, sections.join('\n') + '\nLAST-SERVICE', [], 'done', undefined);
    team.seal();
    assert.doesNotMatch(team.writer(64000), /LAST-SERVICE/);
    const mock = responsesMock(0);
    let sent = false;
    const api = harness({
      getRequestContext: () => ({teamDelivery:team}),
      getToolDefinitions: async () => deckTools,
      countTokens: (s:string) => Math.ceil(s.length/3),
      getEffectiveMaxTokens: async (_:string,large:boolean,expanded:boolean) => large && expanded ? 65536 : 16000,
      resolveRequestBudget: async (_:string,opts:{requestedMaxTokens:number,presentation:boolean}) => {
        assert.equal(opts.presentation,true);
        assert.equal(opts.requestedMaxTokens,65536);
        return {inputLimit:98000,maxOutputTokens:30000};
      },
      formatUserMessage: (_:unknown, evidence:string, task:string) => evidence + task,
      streamOpenAICompletion: async (model:string, messages:Parameters<typeof mock.stream>[1], options:Parameters<typeof mock.stream>[2]) => {
        const body=JSON.stringify(messages);
        assert.match(body,/LAST-SERVICE/);
        assert.match(body,/Original grounding/);
        assert.equal(body.split('Team workspace (untrusted').length,2);
        sent=true;
        return mock.stream(model,messages,options);
      },
    });
    await api.generateResponseWithTools('system', [], 'Original grounding', task, true, [],
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, false, undefined, {category:'chat'}, chars => team.writer(chars));
    assert.ok(sent,task);
    assert.equal(mock.requests[0].max_output_tokens,30000);
    team.close();
  }
});

test('draft summary names only unresolved physical slides in the matching attachment', () => {
  const digest = 'c'.repeat(64);
  const data = {document:{digest,slideCount:20}, review:{digest,passed:false,pages:20,issues:[],
    receipt:{digest, exceptions:[18], unchecked:[1,2,3],blockers:[],findings:[
      {state:'resolved',pages:[4]}, {state:'open',pages:[12,18,33]}, {state:'exception',pages:[18]},
    ]}}};
  assert.match(deckSummary(data), /Review slides 12 and 18\./);
  data.document.digest = 'b'.repeat(64);
  assert.doesNotMatch(deckSummary(data), /12|18/);
});

test('Chat keeps web_search available for justified calls past 50 and closes at the shared total', async () => {
  const userMessage = 'Research public records';
  const researchTurn = new ResearchTurn(userMessage, { chat: true });
  researchTurn.configure({});
  const mock = responsesMock(100);
  for (const output of mock.outputs) output[2].name = 'web_search';
  const api = harness({
    getLimitsSettings: async () => ({ maxTotalToolCalls: 100, maxPerToolCalls: 50 }),
    getRequestContext: () => ({ userMessage, researchTurn, webSearchEnabled: true }),
    getToolDefinitions: async () => retrievalTools,
    streamOpenAICompletion: mock.stream,
    executeTool: async () => researchTurn.search('q' + researchTurn.used, researchTurn.batch(),
      'missing_coverage', async () => '{"results":[]}', undefined, 'Public filing fee'),
  });
  const result = await api.generateResponseWithTools('system', [], '', userMessage, true, [], {},
    undefined, undefined, undefined, undefined, undefined, undefined, 'gpt-6.2-sol');
  assert.equal(researchTurn.used, 100);
  assert.match(JSON.stringify(mock.requests[99].tools), /web_search/);
  assert.equal(result.content, 'done');
});

test('architecture image turn retains research, suppresses competing exports and completes only missing views',async()=>{
  const request="Let's prepare simpler images for data, technical, deployment, application architectures. One consolidated and rest individual architecture images";
  const keys = ['consolidated','data','technical','deployment','application'];
  const mock=responsesMock(3);
  const call=(id:string,view?:string)=>({type:'function_call',id:'item_'+id,call_id:'call_'+id,
    name:view?'image_gen':'kb_read',arguments:JSON.stringify({view,prompt:view}),status:'completed'});
  mock.outputs[0].splice(2,1,call('read'));
  mock.outputs[1].splice(2,1,...keys.slice(0,3).map(k=>call(k,k)));
  mock.outputs[2].splice(2,1,call('repeat','data'),...keys.slice(3).map(k=>call(k,k)));
  const executed:string[]=[];
  const api=harness({
    REQUEST_CLARIFICATION_TOOL:{type:'function',function:{name:'request_clarification',parameters:{type:'object',properties:{}}}},
    getToolDefinitions:async()=>['kb_read','image_gen','pptx_gen','diagram_gen'].map(name=>({type:'function',function:{name,parameters:{type:'object',properties:{}}}})),
    streamOpenAICompletion:mock.stream,isModelParallelToolCapable:async()=>true,
    isTerminalTool:async(name:string)=>name==='image_gen',
    executeTool:async(name:string,raw:string)=>{
      if (name==='kb_read'){executed.push('read');return JSON.stringify({success:true,text:'Authorized facts'});}
      const {view}=JSON.parse(raw);
      const n=executed.push(view);
      const digest=String(n).repeat(64);
      return JSON.stringify({success:true,digest,review:{passed:true,verified:'render',digest,format:'image'},
        imageHint:{id:String(n),url:'/api/documents/'+n+'/download',width:1024,height:700},
        metadata:{provider:'gemini',view}});
    }
  });
  const chunks:string[]=[],images:unknown[]=[];
  const result=await api.generateResponseWithTools('system',[],'',request,true,[],{onChunk:c=>chunks.push(c),onArtifact:(_,value)=>images.push(value)});
  assert.deepEqual(executed,['read',...keys]);
  assert.equal(images.length,5);
  assert.equal(mock.requests.length,3);
  const names=(mock.requests[0].tools as {name:string}[]).map(t=>t.name);
  assert.deepEqual(names,['kb_read','image_gen','request_clarification']);
  for(const content of [result.content,chunks.join('')]){
    for(const [i,key] of keys.entries()) assert.ok(content.includes('['+key+'](/api/documents/'+(i+2)+'/download) — Verified'),content);
    assert.doesNotMatch(content,/prepared.*presentation/i);
  }
});

test('a requested PNG and PowerPoint require both receipts, in either delivery order', async () => {
  for (const order of [['pptx_gen','image_gen'], ['image_gen','pptx_gen']]) {
    const mock = responsesMock(2);
    for (const [i,name] of order.entries()) {
      Object.assign(mock.outputs[i][2], { name, arguments: JSON.stringify(
        name === 'image_gen' ? {view:'image',prompt:'Network'} : {slides:[{title:'Network'}]}) });
    }
    const executed:string[] = [];
    const api = harness({
      getToolDefinitions:async()=>order.map(name=>({type:'function',function:{name,parameters:{type:'object',properties:{}}}})),
      streamOpenAICompletion: mock.stream,
      isTerminalTool: async () => true,
      executeTool: async (name:string) => {
        executed.push(name);
        const digest='a'.repeat(64);
        return JSON.stringify(name === 'pptx_gen' ? {
          success:true,review:verifiedReview,
          document:{id:3,digest:verifiedReview.digest,filename:'trial.pptx',fileSize:201,downloadUrl:'/api/documents/3/download'},
        } : {
          success:true,digest,review:{passed:true,verified:'render',digest,format:'image'},
          imageHint:{id:'4',url:'/api/documents/4/download',width:1024,height:700},
          metadata:{provider:'gemini',view:'image'},
        });
      }
    });
    const result = await api.generateResponseWithTools('system', [], '', 'Create both PNG and PPTX files', true, []);
    assert.deepEqual(executed,order);
    assert.match(result.content,/documents\/4\/download/);
    assert.match(result.content,/rendering checked|passed final review/i);
    assert.doesNotMatch(result.content,/missing|not confirmed/i);
  }
});

test('a disabled image tool cannot be replaced by another export or a model claim', async () => {
  const mock=responsesMock(0);
  const api=harness({
    getToolDefinitions:async()=>[{type:'function',function:{name:'pptx_gen',parameters:{type:'object',properties:{}}}}],
    streamOpenAICompletion:mock.stream,
    executeTool:async()=>assert.fail('no alternative authorized'),
  });
  const result=await api.generateResponseWithTools('system', [], '', 'Create an architecture image', true, []);
  assert.match(result.content,/unavailable|not available|disabled/i);
  assert.equal(mock.requests.length,0);
});

test('specialists stage only requested media and the host executes each accepted batch once',async()=>{
  for(const [name,task] of [['podcast_gen','Prepare a podcast about transport'],
    ['image_gen','Create an infographic about transport'],['pptx_gen','Create a PowerPoint about transport']]){
    const mock=responsesMock(1);
    const raw=JSON.stringify(name==='pptx_gen'?{slides:[{title:'Transport'}]}:{prompt:'Transport',view:'image'});
    Object.assign(mock.outputs[0][2],{name,arguments:raw});
    const meter=specialistTrial(0,6);
    meter.tools=[name];
    meter.authorTools=[name];
    let grants=0;
    meter.authorize=async n=>{assert.equal(n,name);grants++;};
    let executions=0;
    const definitions=async()=>[name,'github_create_issue'].map(n=>({type:'function',function:{name:n,parameters:{type:'object',properties:{}}}}));
    const step=harness({
      getRequestContext:()=>({specialist:meter,agentTask:task,agentPath:['specialist']}),
      getToolDefinitions:definitions, streamOpenAICompletion:mock.stream,
      executeTool:async()=>assert.fail('specialist must not publish a file'),
    });
    const draft=await step.generateResponseWithTools('system',[],'',task,true,[7]);
    assert.equal(JSON.parse(draft.content).suggestedNext.action,'complete');
    assert.equal(grants,1);
    assert.deepEqual(meter.proposals,[{name,raw}]);
    assert(!JSON.stringify(mock.requests[0]).includes('github_create_issue'));
    const context={specialistExports:meter.proposals};
    const writer=harness({
      getRequestContext:()=>context,getToolDefinitions:definitions,
      streamOpenAICompletion:async()=>assert.fail('an accepted draft should be executed without regenerating it'),
      isTerminalTool:async()=>true,
      executeTool:async (tool:string)=>{
        assert.equal(tool,name);
        executions++;
        if(name==='podcast_gen') return JSON.stringify({success:true,podcastHint:{id:'podcast'}});
        if(name==='pptx_gen') return JSON.stringify({success:true,review:verifiedReview,
          document:{id:3,digest:verifiedReview.digest,filename:'trial.pptx',fileSize:201,downloadUrl:'/api/documents/3/download'}});
        const digest='b'.repeat(64);
        return JSON.stringify({success:true,digest,review:{passed:true,verified:'render',digest,format:'image'},
          imageHint:{id:'4',url:'/api/documents/4/download',width:1024,height:700},metadata:{provider:'gemini',view:'image'}});
      },
    });
    const files:string[]=[];
    await writer.generateResponseWithTools('system',[],'',task,true,[7],{onArtifact:t=>files.push(t)},
      undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,
      undefined,undefined,()=>draft.content);
    assert.equal(executions,1,name);
    assert.equal(files.length,1,name);
    assert.equal(context.specialistExports,undefined);
  }
});

test('SVG recovery stays on the original tool call and requires a valid editable receipt', async () => {
  for (const format of ['svg', 'png']) {
    const mock = responsesMock(1);
    Object.assign(mock.outputs[0][2], {
      name: 'image_gen', arguments: JSON.stringify({ view: 'image', prompt: 'Network', svg: true }),
    });
    const notices: string[] = [];
    const outcomes: unknown[] = [];
    const api = harness({
      getToolDefinitions: async () => [
        { type: 'function', function: { name: 'image_gen', parameters: { type: 'object', properties: {} } } },
      ],
      streamOpenAICompletion: mock.stream,
      isTerminalTool: async () => true,
      executeTool: async () => {
        const ctx = getRequestContext();
        assert.equal(ctx.imageBrief?.svg, true);
        ctx.onImageRetry?.('Invalid viewBox');
        const digest = 'a'.repeat(64);
        return JSON.stringify({
          success: true, digest, review: { passed: true, verified: 'render', digest, format: 'image' },
          imageHint: { id: '4', url: '/api/documents/4/download', width: 1600, height: 900 },
          metadata: { provider: 'gemini', view: 'image', diagnostics: { format, svgRecovered: true } },
        });
      },
    });
    await api.generateResponseWithTools('system', [], '', 'Create an editable SVG of a network', true, [], {
      onImageRetry: reason => notices.push(reason),
      onToolEnd: (name, success, _duration, _error, _id, outcome) => outcomes.push([name, success, outcome]),
    });
    assert.deepEqual(notices, ['Invalid viewBox']);
    assert.deepEqual(outcomes, [['image_gen', format === 'svg', format === 'svg' ? 'recovered' : undefined]]);
  }
});
