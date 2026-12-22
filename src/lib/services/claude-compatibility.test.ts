import assert from 'node:assert/strict';
import test from 'node:test';
import { getModelCompatibility } from '../model-compatibility';
import { applyAnthropicRequestPolicy } from '../anthropic-native-state';
import { applyPersistedModelMetadata, applyModelMetadataSpecifications } from '../model-metadata-compatibility';
import { buildThinkingRequestProfile } from '../llm-thinking';
import { checkClaudeModels, requireClaudeCompatibility, ClaudeCompatibilityError } from './claude-compatibility';

for (const family of ['opus', 'sonnet', 'haiku', 'fable', 'mythos']) {
  test(`${family}: inferred requests preserve catalog limits, reject prefills and cannot force tools`, () => {
    for (const version of ['5-7', '5-10', '6', '6-1', '7-2-20271223', '10-1']) {
      const model = `anthropic/claude-${family}-${version}`;
      const spec = getModelCompatibility(model);
      assert.ok(spec?.useCatalogLimits);
      assert.equal(spec.defaultEffort, ['fable', 'mythos'].includes(family) ? 'high' : 'medium');
      const flags = { visionCapable: false, maxInputTokens: 52000, maxOutputTokens: 3072, forcedToolCapable: true };
      for (const fn of [applyModelMetadataSpecifications, applyPersistedModelMetadata]) {
        assert.deepEqual(fn(model, flags), { ...flags, forcedToolCapable: false });
      }
      for (const mode of ['auto', 'quick', 'standard', 'deep', 'off'] as const) {
        const profile = buildThinkingRequestProfile({ modelId: model, effort: { mode }, thinkingCapable: false });
        assert.equal(profile.requiresThinkingStatePreservation, true);
        const result = applyAnthropicRequestPolicy({ model, messages: [{ role: 'user', content: 'q' }],
          ...profile.requestParams, temperature: 0, top_k: 10, top_p: 0.8, tool_choice: { type: 'any' } });
        assert.deepEqual(result.tool_choice, { type: 'auto' });
        assert.deepEqual(profile.requestParams.thinking, { type: 'adaptive', display: 'summarized' });
        for (const key of ['temperature','top_k','top_p']) assert.ok(!(key in result));
      }
      assert.throws(() => applyAnthropicRequestPolicy({ model, messages: [{ role: 'assistant', content: '{' }] }), /prefill/);
    }
  });
}

test('exact overrides, earlier optional thinking, and legacy budgets remain distinct', () => {
  assert.equal(getModelCompatibility('claude-opus-5-6')?.useCatalogLimits, undefined);
  assert.equal(getModelCompatibility('claude-fable-5-2')?.contextWindow, 1000000);
  for (const modelId of ['claude-sonnet-5-5', 'claude-haiku-5-5','claude-opus-4-8']) {
    assert.equal(buildThinkingRequestProfile({ modelId, effort: { mode: 'off' } }).enabled, false);
  }
  for (const id of ['claude-opus-6-preview', 'claude-fable-6-extra', 'claude-sonnet-06', 'claude-haiku-6-07']) {
    assert.equal(getModelCompatibility(id), undefined);
  }
});

test('checks use the app request policy, only count synthetic inputs, bound concurrency and deduplicate', async t => {
  const bodies: Record<string, any>[] = [];
  let active = 0, peak = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages/count_tokens');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(new Headers(init.headers).get('x-api-key'), 'fixture');
    assert.ok(init.signal);
    bodies.push(JSON.parse(String(init.body)));
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return Response.json({ input_tokens: 12 });
  });
  const ids = ['anthropic/claude-opus-6','claude-sonnet-6','claude-fable-6','claude-mythos-6','claude-haiku-6'];
  const results = await checkClaudeModels([...ids, ids[0]], 'fixture');
  assert.equal(results.size, 5);
  for (const id of ids) assert.equal(results.get(id)?.status, 'passed');
  assert.equal(peak, 3);
  assert.equal(bodies.length, 20);
  for (const body of bodies) {
    assert.equal(body.model.startsWith('claude-'), true);
    assert.equal(body.thinking.type, 'adaptive');
    assert.deepEqual(body.messages, [{ role: 'user', content: 'Check compatibility.' }]);
    for (const key of ['temperature','top_k','top_p','max_tokens','stream']) assert.ok(!(key in body));
    if (body.tools) assert.deepEqual(body.tool_choice, { type: 'auto' });
  }
  assert.deepEqual(bodies.filter(b => b.model === 'claude-opus-6').map(b => b.output_config.effort),
    ['medium','high','low','xhigh']);
});

test('a rejected tool check, rate limit, invalid reply or timeout affects only that candidate', async t => {
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const { model, tools } = JSON.parse(String(init.body));
    if (model === 'claude-opus-6' && tools) return new Response('private diagnostic', { status: 400 });
    if (model === 'claude-haiku-6') return Response.json({}, { status: 429 });
    if (model === 'claude-fable-6') throw new Error('private diagnostic');
    if (model === 'claude-mythos-6') return Response.json({ input_tokens: -1 });
    return Response.json({ input_tokens: 4 });
  });
  const checks = await checkClaudeModels(['claude-opus-6','claude-sonnet-6','claude-haiku-6','claude-fable-6','claude-mythos-6'], 'secret');
  assert.equal(checks.get('claude-opus-6')?.status, 'rejected');
  assert.match(checks.get('claude-opus-6')!.message, /Tools.*400/);
  assert.equal(checks.get('claude-sonnet-6')?.status, 'passed');
  for (const family of ['haiku', 'fable', 'mythos']) assert.equal(checks.get('claude-' + family + '-6')?.status, 'unavailable');
  assert.doesNotMatch(JSON.stringify([...checks]), /secret|private/);
});

test('activation ignores client status and retests. Other providers never read the Anthropic key', async t => {
  const candidate = { id: 'claude-opus-6', providerId: 'anthropic', compatibility: { status: 'passed' } };
  const other = { id: 'gpt-6-sol', providerId: 'openai' };
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('redacted', { status: 403 }));
  await requireClaudeCompatibility([other], async () => assert.fail('unexpected credential read'));
  await assert.rejects(requireClaudeCompatibility([candidate], async () => null), ClaudeCompatibilityError);
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(requireClaudeCompatibility([other, candidate], async () => 'fixture'), ClaudeCompatibilityError);
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.mockImplementation(async () => Response.json({ input_tokens: 1 }));
  await requireClaudeCompatibility([candidate], async () => 'fixture');
  assert.equal(fetch.mock.callCount(), 5);
});
