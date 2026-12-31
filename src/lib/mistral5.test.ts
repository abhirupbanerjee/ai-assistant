import test from 'node:test';
import assert from 'node:assert/strict';
import { Mistral } from '@mistralai/mistralai';
import { mistralHttp, mistralText } from './llm/providers/mistral-messages';
import { getTemperatureForModel, buildThinkingRequestProfile } from './llm-thinking';
import { resolveEffort } from './effort';
import { applyPersistedModelMetadata, getKnownModelMetadata, mistral5Rates } from './model-metadata-compatibility';

for (const variant of ['nano', 'flash']) {
  const model = 'mistral-5-' + variant;
  test(model + ' metadata, aliases, budgets and mandatory reasoning', () => {
    for (const id of [model, 'mistral/' + model, 'mistral-5-0-' + variant]) {
      assert.equal(getTemperatureForModel(id, 0.3), undefined);
      assert.deepEqual(getKnownModelMetadata(id), {
        maxInputTokens: 1048576, maxOutputTokens: 262144,
        toolCapable: true, visionCapable: true, thinkingCapable: true,
        parallelToolCapable: true, forcedToolCapable: true,
      });
      assert.deepEqual(mistral5Rates(id), variant === 'nano'
        ? { inputCostPer1M: 0.105, outputCostPer1M: 0.3 }
        : { inputCostPer1M: 0.21, outputCostPer1M: 0.6 });
      const smaller = applyPersistedModelMetadata(id, { maxOutputTokens: 8000, inputCostPer1M: 8 });
      assert.equal(smaller.maxOutputTokens, 8000);
      assert.equal(smaller.inputCostPer1M, 8);
      for (const [mode, level] of [['quick','low'],['off','low'],['standard','high'],['deep','max']] as const) {
        assert.deepEqual(resolveEffort(id, { mode }).params, { reasoning_effort: level });
      }
      assert.deepEqual(buildThinkingRequestProfile({ modelId: id, forcePlain: true }).requestParams, { reasoning_effort: 'low' });
    }
  });

  for (const stream of [true, false]) {
    test(model + ' SDK request with stream=' + stream, async () => {
      for (const effort of [undefined, 'none', 'medium', 'low', 'high', 'max']) {
        const client = new Mistral({ apiKey: 'fixture', httpClient: mistralHttp(effort, async input => {
          const wire = await new Request(input).json();
          assert.equal(wire.model, model);
          assert.equal(Object.hasOwn(wire, 'temperature'), false);
          assert.equal(wire.reasoning_effort, effort === 'high' || effort === 'max' ? effort : 'low');
          assert.equal(wire.max_tokens, 2048);
          assert.equal(wire.tools[0].function.name, 'lookup');
          assert.equal(wire.tool_choice.function.name, 'lookup');
          if (stream) return new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
          return Response.json({ id: 'fixture', object: 'chat.completion', created: 1, model, choices: [],
            usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } });
        }) });
        const req = { model, temperature: 0.3, maxTokens: 2048,
          messages: [{ role: 'user' as const, content: 'Test' }],
          tools: [{ type: 'function' as const, function: { name: 'lookup', parameters: { type: 'object' } } }],
          toolChoice: { type: 'function' as const, function: { name: 'lookup' } },
        };
        if (stream) {
          const result = await client.chat.stream(req);
          for await (const chunk of result) assert.fail(JSON.stringify(chunk));
        } else await client.chat.complete(req);
      }
    });
  }
}

test('other Mistral families and gateways keep their own defaults', async () => {
  for (const id of ['mistral-5-beta', 'fireworks/mistral-5-flash', 'mistral-5-nano-test', 'mistral-small-2603']) {
    assert.equal(getTemperatureForModel(id, 0.3), 0.3);
    assert.equal(getKnownModelMetadata(id), undefined);
    assert.equal(mistral5Rates(id), undefined);
  }
  assert.deepEqual(mistralText([{ type: 'thinking', thinking: [{ type: 'text', text: 'private' }] },
    { type: 'text', text: 'answer' }]), { text: 'answer', thinking: 'private' });
});
