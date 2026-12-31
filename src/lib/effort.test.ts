import test from 'node:test';
import assert from 'node:assert/strict';
import { Mistral } from '@mistralai/mistralai';
import { readEffort, resolveEffort, selectEffort, effortControl, type EffortMode } from './effort';
import { buildThinkingRequestProfile } from './llm-thinking';
import { buildOpenAIResponsesRequest } from './llm/providers/openai-responses';
import { mistralHttp, mistralText } from './llm/providers/mistral-messages';

test('Auto uses the stage and actual task, manual preferences survive migration', () => {
  assert.equal(readEffort(undefined), 'auto');
  assert.equal(readEffort(undefined, false), 'off');
  assert.equal(readEffort(undefined, true), 'standard');
  assert.equal(readEffort('auto', false), 'auto');
  assert.equal(selectEffort({ mode: 'auto', task: 'Prepare an executive presentation' }), 'deep');
  assert.equal(selectEffort({ mode: 'auto', task: 'Define tax' }), 'quick');
  assert.equal(selectEffort({ mode: 'auto', stage: 'draft' }), 'standard');
  assert.equal(selectEffort({ mode: 'auto', stage: 'plan' }), 'deep');
  assert.equal(selectEffort({ mode: 'quick', stage: 'critic' }), 'quick');
});

const ranges: Record<string, unknown[]> = {
  'gpt-6.3-astra': ['low', 'medium', 'high', 'low'],
  'gpt-6.2-sol': ['low', 'medium', 'high', 'low'],
  'gpt-6.1-terra': ['low', 'medium', 'high', 'none'],
  'anthropic/claude-opus-5-5': ['low', 'medium', 'high', 'low'],
  'anthropic/claude-opus-5-6': ['low', 'medium', 'high', 'low'],
  'claude-sonnet-5-6': ['low', 'medium', 'high', 'low'],
  'claude-sonnet-4-6': ['low', 'medium', 'high', 'none'],
  'claude-haiku-4-5': [1024, 2048, 3072, 'none'],
  'deepseek/deepseek-flash': ['low', 'high', 'high', 'none'],
  'deepseek-v4-pro': ['low', 'high', 'high', 'none'],
  'moonshot/kimi-k3.1-pro': ['low', 'high', 'high', 'low'],
  'moonshot/kimi-k2.6': [false, true, true, 'none'],
  'mistral/mistral-large-4-0': ['low', 'medium', 'high', 'low'],
  'mistral-medium-3-5': ['none', 'high', 'high', 'none'],
  'mistral-small-2603': ['none', 'high', 'high', 'none'],
  'mistral/zai-glm-5-3': ['low', 'high', 'high', 'low'],
  'gemini-3.1-pro-preview': ['low', 'medium', 'high', 'low'],
  'gemini-3.5-flash': ['minimal', 'medium', 'high', 'minimal'],
  'gemini-2.5-flash': [512, 2048, 8192, 'none'],
  'ollama-cloud/qwen3:8b': [false, true, true, 'none'],
  'ollama/gpt-oss:20b': ['low', 'medium', 'high', 'low'],
  'fireworks/kimi-k3p2-flash': ['low', 'medium', 'high', 'low'],
  'fireworks/glm-5p4': ['low', 'medium', 'high', 'low'],
  'fireworks/models/gpt-oss-120b': ['low', 'medium', 'high', 'low'],
};
for (const [model, expected] of Object.entries(ranges))
  test('effort levels for ' + model, () => {
    const modes: EffortMode[] = ['quick', 'standard', 'deep', 'off'];
    assert.deepEqual(
      modes.map((mode) => resolveEffort(model, { mode }).value),
      expected,
    );
  });

test('provider-specific fields, explicit minimum and guarded review escalation', () => {
  const params = (modelId: string, mode: EffortMode = 'auto', maxTokens = 4096) =>
    buildThinkingRequestProfile({ modelId, toolsEnabled: true, effort: { mode, stage: 'critic' }, maxTokens })
      .requestParams;
  assert.deepEqual(params('unknown'), {});
  assert.deepEqual(params('fireworks/gpt-6-astra'), {});
  assert.deepEqual(params('deepseek-v4-flash', 'off'), { thinking: { type: 'disabled' } });
  assert.deepEqual(params('deepseek-v4-pro', 'auto', 16000), {
    thinking: { type: 'enabled' },
    reasoning_effort: 'max',
  });
  assert.deepEqual(params('kimi-k2.6'), { thinking: { type: 'enabled', keep: 'all' } });
  assert.deepEqual(params('kimi-k3', 'off'), { reasoning_effort: 'low' });
  assert.deepEqual(params('gemini-2.5-flash', 'off'), { thinkingConfig: { thinkingBudget: 0 } });
  assert.deepEqual(params('gemini-3.1-pro-preview'), { thinkingConfig: { thinkingLevel: 'HIGH' } });
  assert.deepEqual(params('ollama-cloud/gpt-oss:120b'), { think: 'high' });
  assert.deepEqual(params('claude-opus-5-5').output_config, { effort: 'high' });
  assert.deepEqual(params('claude-fable-5-2', 'auto', 16000).output_config, { effort: 'xhigh' });
  assert.deepEqual(effortControl('gpt-6.3-astra')?.levels, ['low', 'medium', 'high', 'xhigh', 'max']);
  for (const model of ['gpt-5.4', 'gpt-6.3-astra']) {
    const wire = buildOpenAIResponsesRequest(model, [{ role: 'user', content: 'Prepare the deck' }], {
      reasoningEffort: params(model).reasoning_effort as string,
    });
    assert.equal(wire.reasoning?.effort, 'high');
  }
});

test('Mistral SDK actually transmits effort and isolates reasoning from visible output', async () => {
  let body;
  const client = new Mistral({
    apiKey: 'fixture',
    httpClient: mistralHttp('high', async (input) => {
      body = await new Request(input).json();
      return new Response(
        JSON.stringify({
          id: 'test',
          object: 'chat.completion',
          created: 1,
          model: 'mistral-large-4-0',
          choices: [],
          usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
        }),
        { headers: { 'Content-Type': 'application/json' } },
      );
    }),
  });
  await client.chat.complete({ model: 'mistral-large-4-0', messages: [{ role: 'user', content: 'test' }] });
  assert.equal((body as unknown as Record<string, unknown>).reasoning_effort, 'high');
  assert.deepEqual(
    mistralText([
      { type: 'thinking', thinking: [{ type: 'text', text: 'private' }] },
      { type: 'text', text: 'result' },
    ]),
    { text: 'result', thinking: 'private' },
  );
});
