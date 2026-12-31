import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { z } from 'zod';
import { providerUsage } from './provider-usage';
import { fireworksDefaults, fireworksRates } from './fireworks-models';
import { billingProviders, type BillingProvider } from './billing-providers';

// Keep fake keys, cache and fetch local to each test. Never load runtime credentials.
function fixture(responses: unknown[]) {
  const requests: URL[] = [];
  const options: RequestInit[] = [];
  const env: Record<string, string> = { OPENAI_ADMIN_API_KEY: 'test-openai', ANTHROPIC_ADMIN_API_KEY: 'test-claude' };
  const cache = new Map<string, string>();
  const modules: Record<string, unknown> = {
    zod: { z },
    './billing-providers': { billingProviders },
    './billing-credentials': { resolveBillingKey: async (id: BillingProvider) =>
      ({ key: env[billingProviders[id].env], revision: 'fixture' }) },
    './db/kysely': { getDb: async () => ({}) },
    './provider-credential': { resolvePlatformProviderCredential: async () => ({ apiKey: 'test-platform' }) },
    './moonshot-config': { DEFAULT_MOONSHOT_BASE_URL: 'https://api.moonshot.ai/v1' },
    './redis': { getRedisClient: async () => ({
      get: (key: string) => cache.get(key),
      setEx: (key: string, _: number, value: string) => cache.set(key, value),
    }) },
  };
  const js = ts.transpileModule(readFileSync(new URL('./provider-balance.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const api = {} as typeof import('./provider-balance');
  const fetch = async (url: URL, init: RequestInit) => {
    options.push(init);
    requests.push(new URL(url));
    const next = responses.shift();
    if (typeof next === 'number') return new Response('sensitive provider error', { status: next });
    return Response.json(next);
  };
  new Function('exports', 'require', 'process', 'fetch', js)(api, (key: string) => modules[key], { env }, fetch);
  return { api, requests, env, options };
}
const now = new Date('2026-12-31T02:03:04.000Z');
const page = (amount: unknown) => ({ data: [{ results: [{ amount }] }], has_more: false });

test('Mistral reports distinct calls, never treats quantities as dollars, and isolates test keys', async () => {
  const totals = { aggregates: { total_api_calls: 31, total_value: 9000 } };
  const { api, env, requests, options } = fixture([totals, 403, totals]);
  env.MISTRAL_ADMIN_API_KEY = 'test-mistral';
  const result = await api.getProviderBalance('mistral', false, now);
  assert.equal(result.accountCalls, 31);
  assert.equal(result.usageThisMonth, null);
  assert.equal(requests[0].href, 'https://api.mistral.ai/v1/admin/usage/query');
  assert.equal(options[0].method, 'POST');
  assert.equal(new Headers(options[0].headers).get('x-api-key'), 'test-mistral');
  assert.equal(JSON.parse(String(options[0].body)).start, '2026-12-01T00:00:00.000Z');
  assert.match((await api.testBillingKey('mistral', 'candidate')).error!, /403/);
  assert.equal(new Headers(options[1].headers).get('x-api-key'), 'candidate');
  assert.equal((await api.getProviderBalance('mistral', false, now)).accountCalls, 31);
  assert.equal(requests.length, 2);
});

test('Claude decimal cents, paged reports, UTC boundaries, refresh and month rollover', async () => {
  const { api, requests } = fixture([
    { ...page('5800'), has_more: true, next_page: 'b/2' }, page('80.939900'), page('0'), page('5'),
  ]);
  const get = (refresh = false, at = now) => api.getProviderBalance('anthropic', refresh, at);
  assert.equal((await get()).usageThisMonth, 58.809399);
  assert.equal(requests[0].searchParams.get('starting_at'), '2026-12-01T00:00:00.000Z');
  assert.equal(requests[1].searchParams.get('page'), 'b/2');
  await get();
  assert.equal(requests.length, 2);
  assert.equal((await get(true)).usageThisMonth, 0);
  assert.equal((await get(false, new Date('2027-01-01T00:01:00Z'))).usageThisMonth, 0.05);
});

test('OpenAI dollars and safe errors, with no inference key fallback', async () => {
  const { api, env, requests } = fixture([page({ currency: 'usd', value: 0.93 }), 401, 403, page({}), {}, { ...page('10'), has_more: true }]);
  const get = () => api.readProviderReport('openai', now);
  assert.equal((await get()).usageThisMonth, 0.93);
  assert.equal(requests[0].searchParams.get('start_time'), String(Date.parse('2026-12-01') / 1000));
  assert.match((await get()).error!, /401.*OPENAI_ADMIN_API_KEY/);
  assert.match((await get()).error!, /403.*permissions/);
  for (const id of ['openai', 'openai', 'anthropic'] as const) {
    const result = await api.readProviderReport(id, now);
    assert.equal(result.usageThisMonth, null);
    assert.ok(result.error && !result.error.includes('sensitive'));
  }
  delete env.OPENAI_ADMIN_API_KEY;
  assert.match((await get()).error!, /Set OPENAI_ADMIN_API_KEY/);
  assert.equal(requests.length, 6);
});

test('Fireworks selects a sole account, sums only line items and rejects ambiguous accounts', async () => {
  const { api, requests } = fixture([
    { accounts: [{ name: 'accounts/one' }] },
    { lineItems: [{ totalCost: { units: '5', nanos: 125000000, currencyCode: 'USD' } }], usageBuckets: [{}] },
    { accounts: [{ name: 'accounts/one' }, { name: 'accounts/two' }] },
  ]);
  assert.equal((await api.readProviderReport('fireworks', now)).usageThisMonth, 5.125);
  assert.equal(requests[1].pathname, '/v1/accounts/one/billing/summary');
  assert.equal(requests[1].searchParams.get('endTime'), '2027-01-01T00:00:00.000Z');
  assert.match((await api.readProviderReport('fireworks', now)).error!, /FIREWORKS_ACCOUNT_ID/);
});

test('wallets retain currencies, zero balances and cash without inventing monthly spend', async () => {
  const { api } = fixture([
    { balance_infos: [{ currency: 'USD', total_balance: '0' }, { currency: 'CNY', total_balance: '41' }] },
    { code: 0, data: { available_balance: 7, cash_balance: 5, voucher_balance: 2 } },
  ]);
  const deep = await api.readProviderReport('deepseek', now);
  assert.deepEqual(deep.wallets?.map(w => w.balance), [0, 41]);
  assert.equal(deep.usageThisMonth, null);
  const moon = await api.readProviderReport('moonshot', now);
  assert.deepEqual(moon.wallets, [{ balance: 7, currency: 'USD', cash: 5, credits: 2 }]);
  assert.equal(moon.usageThisMonth, null);
});

test('native counters reconcile and Fireworks rates are specific to standard routes', () => {
  assert.equal(providerUsage({ eval_count: 8, prompt_eval_count: 17 }).total, 25);
  assert.equal(providerUsage({ candidatesTokenCount: 8, thoughtsTokenCount: 3, promptTokenCount: 17 }).output, 11);
  assert.equal(fireworksDefaults('fireworks/glm-5p4')?.visionCapable, true);
  assert.equal(fireworksRates('accounts/fireworks/models/kimi-k3p2-flash')?.cachedInputCostPer1M, 0.006);
  assert.equal(fireworksRates('moonshot/kimi-k3p2-flash'), undefined);
  assert.equal(fireworksRates('accounts/fireworks/routers/glm-5p4-flex'), undefined);
});
