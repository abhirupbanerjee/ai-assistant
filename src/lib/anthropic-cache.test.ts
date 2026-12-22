import test from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { withClaudeCache } from './anthropic-cache';
import { providerUsage, cacheSavingsTokens } from './provider-usage';

const baseURL = 'https://api.anthropic.com';
const request: Anthropic.MessageCreateParamsNonStreaming = {
  model: 'claude-opus-5-6', max_tokens: 1024, system: 'Stable\n\nDynamic',
  messages: [{ role: 'user', content: 'question' }],
  tools: ['first', 'last'].map(name => ({ name, input_schema: { type: 'object' } })),
};
const options = { stableSystem: 'Stable', conversation: true, mode: 'auto' };
const marker = { type: 'ephemeral' };
test('generation-only policy preserves dynamic text, tools, history and caller markers', () => {
  const before = structuredClone(request);
  const cached = withClaudeCache(request, baseURL, options);
  assert.deepEqual(request, before);
  assert.equal(cached.messages, request.messages);
  assert.deepEqual(cached.cache_control, marker);
  assert.deepEqual(cached.system, [{ type: 'text', text: 'Stable', cache_control: marker },
    { type: 'text', text: '\n\nDynamic' }]);
  assert.equal(cached.tools![0], request.tools![0]);
  assert.deepEqual(cached.tools![1], { ...request.tools![1], cache_control: marker });
  assert.equal(withClaudeCache(cached, baseURL, options), cached);
  assert.equal(withClaudeCache(request, baseURL, { ...options, mode: 'off' }), request);
  assert.equal(withClaudeCache(request, baseURL + '.example', options), request);
  assert.equal(withClaudeCache(request, baseURL, { ...options, stableSystem: 'other' }).system, request.system);
  assert.equal(withClaudeCache(request, baseURL, { ...options, mode: 'prefix' }).cache_control, undefined);
  assert.equal(withClaudeCache(request, baseURL, { ...options, conversation: false }).cache_control, undefined);
});

test('SDK serializes stable markers for every supported family with no transport calls outside the stub', async () => {
  const models = ['opus-4-1', 'opus-4-5', 'opus-4-6', 'opus-4-7', 'opus-4-8', 'opus-5', 'opus-5-5', 'opus-5-6',
    'sonnet-4-5', 'sonnet-4-6', 'sonnet-5', 'sonnet-5-5', 'sonnet-5-6', 'haiku-4-5-20251001', 'haiku-5-5',
    'fable-5', 'fable-5-1', 'fable-5-2', 'mythos-5', 'mythos-5-1', 'mythos-5-2'];
  let calls = 0;
  const client = new Anthropic({ apiKey: 'offline', baseURL, maxRetries: 0, fetch: async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body.cache_control, marker);
    assert.deepEqual(body.system[0].cache_control, marker);
    assert.equal(body.system[1].cache_control, undefined);
    assert.deepEqual(body.tools[1].cache_control, marker);
    assert.equal(body.messages[0].cache_control, undefined);
    calls++;
    return Response.json({ content: [], stop_reason: 'end_turn' });
  } });
  for (const id of models) {
    await client.messages.create(withClaudeCache({ ...request, model: 'claude-' + id }, client.baseURL, options));
  }
  assert.equal(calls, models.length);
});

test('cache arithmetic includes write premiums, preserves losses, excludes incomplete counters', () => {
  const u = providerUsage({ input_tokens: 11, cache_creation_input_tokens: 1000, cache_read_input_tokens: 2000, output_tokens: 9 });
  assert.equal(u.total, 3020);
  assert.equal(cacheSavingsTokens('anthropic/claude-opus-5-6', u), 1650);
  assert.equal(cacheSavingsTokens('claude-sonnet-5-5', u), 1650);
  assert.equal(cacheSavingsTokens('claude-fable-5-2', u), 1700);
  assert.equal(cacheSavingsTokens('claude-haiku-4-5-20251001', u), 1550);
  assert.equal(cacheSavingsTokens('claude-opus-5-6', { ...u, hour: 500 }), 1275);
  assert.equal(cacheSavingsTokens('claude-opus-5-6', { ...u, cachedInput: 0 }), -250);
  assert.equal(cacheSavingsTokens('claude-opus-5-6', { ...u, writtenInput: null }), null);
  assert.equal(cacheSavingsTokens('claude-opus-5-6', { ...u, input: 1 }), null);
  const astra = providerUsage({ input_tokens: 3011, output_tokens: 9, input_tokens_details: { cached_tokens: 2000, cache_write_tokens: 1000 } });
  assert.equal(astra.total, 3020);
  assert.equal(cacheSavingsTokens('gpt-6.3-astra', astra), 1650);
  assert.equal(cacheSavingsTokens('gpt-6.3-astra', providerUsage({ prompt_tokens: 20, prompt_tokens_details: { cached_tokens: 10 }, completion_tokens: 2 })), null);
});
