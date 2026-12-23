import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { getRequestContext, runWithContextAsync, type RequestContext } from '../request-context';
import * as policy from '../browser/routing';
import * as ranking from './search-ranking';
import * as turn from './research-turn';
import * as extraction from './extraction-limits';

// Run the actual executor with deterministic network/DB adapters. Redis uses
// cacheQuery's automatic write prefix and getCachedQuery's explicit read key.
function fixture(config: Record<string, unknown> = {}) {
  const requests: Array<{ payload: Record<string, unknown>; signal?: AbortSignal }> = [];
  const cache = new Map<string, string>();
  const dependencies: Record<string, unknown> = {
    '../browser/routing': policy,
    '../request-context': { getRequestContext },
    './search-ranking': ranking,
    './research-turn': turn,
    './extraction-limits': extraction,
    '../db/compat/tool-config': {
      getWebSearchConfig: async () => ({
        enabled: true,
        config: { apiKey: 'dummy', maxResults: 3, cacheTTLSeconds: 120, ...config },
      }),
    },
    '../provider-credential': { resolveProviderCredentialForRequest: async () => ({ credentialId: 'platform' }) },
    '../redis': {
      getCachedQuery: async (key: string) => cache.get(key),
      cacheQuery: async (key: string, value: string) => cache.set('query:' + key, value),
    },
    '../ssrf-guard': {},
    '../tools': { numInRange: (x: number, min: number, max: number) => x >= min && x <= max },
  };
  const fetch = async (url: string, init: { body: string; signal?: AbortSignal }) => {
    const payload = JSON.parse(init.body);
    requests.push({ payload, signal: init.signal });
    if (url.endsWith('extract'))
      return Response.json({
        results: [{ url: payload.urls[0], raw_content: 'full evidence' }],
        failed_results: [],
      });
    return Response.json({
      query: payload.query,
      answer: 'provider answer',
      results: Array.from({ length: 23 }, (_, i) => ({
        title: 'Example',
        url: 'https://example.org/' + i,
        content: 'source ' + i,
      })),
    });
  };
  const source = readFileSync('src/lib/tools/tavily.ts', 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const tools = new Function('exports', 'require', 'fetch', code + ';return exports;')(
    {},
    (n: string) => dependencies[n],
    fetch,
  ) as typeof import('./tavily');
  const search = async (args: Record<string, unknown>, override?: Record<string, unknown>) =>
    JSON.parse(await tools.tavilyWebSearch.execute({ query: 'test', ...args }, { configOverride: override }));
  return { search, requests, cache, tools };
}
const scope: RequestContext = {
  browserMode: 'cloud',
  webSearchEnabled: true,
  organizationId: 1,
  userId: 'a',
  userMessage: 'Research across countries',
};
test('administrator ceiling wins over skills, arguments and excess provider rows', async () => {
  const { search, requests, tools } = fixture({ resultCeiling: 3, searchTurnLimit: 2 });
  await runWithContextAsync(scope, async () => {
    const result = await search({ max_results: 20 }, { resultCeiling: 20, maxResults: 20, searchTurnLimit: 10 });
    assert.equal(requests[0].payload.max_results, 3);
    assert.equal(result.results.length, 3);
    assert.equal((await search({ query: 'other' })).results.length, 3);
    assert.equal((await search({ query: 'third' })).errorCode, 'SEARCH_BUDGET');
  });
  assert.equal(requests.length, 2);
  assert.equal(tools.tavilyWebSearch.validateConfig({ resultCeiling: 2.5 }).valid, false);
  assert.equal(tools.tavilyWebSearch.validateConfig({ searchTurnLimit: 13 }).valid, false);
});
test('parallel search, retries and a delegated conflicting source check share reservations', async () => {
  const { search, requests } = fixture({ searchTurnLimit: 10 });
  await runWithContextAsync(scope, async () => {
    const research = getRequestContext().researchTurn!;
    const batch = research.batch();
    const results = await runWithContextAsync({ researchBatch: batch }, () =>
      Promise.all(
        Array.from({ length: 12 }, (_, i) => search({ query: 'country ' + i, gap_reason: 'missing_coverage' })),
      ),
    );
    assert.equal(results.filter((r) => r.errorCode === 'SEARCH_BUDGET').length, 4);
    assert.equal((await search({ query: 'country 1' }))._toolOutcome.cache, 'turn');
    assert.equal((await search({ query: 'gap', gap_reason: 'invalid' })).errorCode, 'SEARCH_BUDGET');
    await runWithContextAsync({ researchUrls: new Set() }, async () => {
      assert.equal(getRequestContext().researchTurn, research);
      const data = await search({ query: 'conflict', gap_reason: 'conflicting_sources' });
      assert.equal(data._toolOutcome.budget.reason, 'conflicting_sources');
    });
    await search({ query: 'weak', gap_reason: 'weak_source' });
    assert.equal((await search({ query: 'another', gap_reason: 'missing_coverage' })).errorCode, 'SEARCH_BUDGET');
    assert.equal(requests.length, 10);
  });
});
test('in-flight deduplication, Redis read/write parity and isolation by access, filters, configuration and freshness', async () => {
  const { search, requests, cache } = fixture();
  const run = (extra: RequestContext = {}, args: Record<string, unknown> = {}) =>
    runWithContextAsync({ ...scope, ...extra }, () => search(args));
  await runWithContextAsync(scope, async () => {
    const two = await Promise.all([search({}), search({})]);
    assert.deepEqual(
      two.map((r) => r._toolOutcome.cache),
      ['miss', 'turn'],
    );
  });
  assert.equal((await run())._toolOutcome.cache, 'redis');
  assert.equal(requests.length, 1);
  assert.match([...cache.keys()][0], /^query:tavily:v2:[a-f0-9]{64}$/);
  for (const extra of [
    { organizationId: 2 },
    { categoryIds: [1] },
    { userId: 'b' },
    { userMessage: 'refresh the research' },
  ])
    await run(extra);
  for (const args of [
    { auto_parameters: true },
    { start_date: '2026-01-01' },
    { topic: 'finance' },
    { include_domains: ['example.org'] },
    { query: 'TEST' },
  ])
    await run({}, args);
  assert.equal(requests.length, 10);
  for (const extra of [
    { webSearchEnabled: false },
    { desktopGrant: 'share' },
    { userMessage: 'Selected sources only' },
  ])
    assert.equal((await run(extra)).errorCode, 'SEARCH_DISABLED');
  assert.equal(requests.length, 10);
});
test('quick lookup gets its own lower ceiling and a failed fetch can be retried', async () => {
  const quick = new turn.ResearchTurn('search the web for one fact');
  const fail = async () => JSON.stringify({ error: 'timed out' });
  await quick.search('a', quick.batch(), null, fail);
  const next = await quick.search('a', quick.batch(), null, async () => '{"results":[]}');
  assert.equal(JSON.parse(next).error, undefined);
  assert.equal(quick.used, 2);
  assert.equal(quick.limit, 3);
  assert.equal(new turn.ResearchTurn('compare conflicting sources').limit, 7);
});
test('parallel focused extraction deduplicates, limits time and allows a complete source', async () => {
  const { tools, requests } = fixture();
  await runWithContextAsync(scope, async () => {
    const urls = ['https://example.org/record'];
    const read = (full_text = false) =>
      tools.tavilyWebExtract.execute({ urls, query: 'what happened?', full_text });
    const [a, b] = await Promise.all([read(), read()]);
    assert.equal(a, b);
    assert.equal(requests.length, 1);
    assert.ok(requests[0].signal);
    assert.equal(requests[0].payload.query, 'what happened?');
    assert.equal(requests[0].payload.chunks_per_source, 3);
    assert.equal(turn.webRows('web_extract', JSON.parse(a))?.[0].content, 'full evidence');
    assert.equal(turn.webRows('kb_search', JSON.parse(a)), undefined);
    await read(true);
    assert.equal(requests[1].payload.query, undefined);
    assert.equal(requests[1].payload.chunks_per_source, undefined);
  });
});
test('evidence projections retain URLs, isolate raw content, survive compaction and distinguish links from citations', () => {
  const ev = new turn.ResearchEvidence();
  const raw = JSON.stringify({
    query: 'private query',
    answer: 'provider answer',
    _toolOutcome: { requestId: 'unique request' },
    results: [
      { url: 'https://example.org/a', content: 'fact '.repeat(600) + 'last', published_date: '2026-01-01' },
    ],
  });
  const v = ev.project('web_search', raw, 1, 50)!;
  const msg = { content: v.content },
    native = { content: v.content };
  ev.save(msg, native, raw, v.digest);
  ev.compact();
  assert.equal(msg.content, native.content);
  assert.ok(msg.content.length < v.content.length);
  assert.match(msg.content, /2026-01-01/);
  assert.doesNotMatch(msg.content, /provider answer|unique request|private query/);
  assert.equal(ev.restore(msg).content, raw);
  assert.match(ev.read({ id: 'W1' }), /last/);
  assert.match(new turn.ResearchEvidence().read({ id: 'W1' }), /Unknown/);
  const summary = ev.summary('[A](https://example.org/a) [B](https://example.org/b)');
  assert.equal(summary.linked, 2);
  assert.equal(summary.cited, 1);
  assert.doesNotMatch(JSON.stringify(summary), /example.org|private query|unique request/);
});

test('comparisons pause after eight and accept only two reasoned extensions per round', async () => {
  const t = new turn.ResearchTurn('compare across countries');
  const run = async () => '{"results":[]}';
  const batch = t.batch();
  for (let i = 0; i < 8; i++) await t.search(String(i), batch, undefined, run);
  assert.equal(JSON.parse(await t.search('new', batch, 'weak_source', run)).errorCode, 'SEARCH_BUDGET');
  const next = t.batch();
  for (let i = 8; i < 10; i++) await t.search(String(i), next, 'missing_coverage', run);
  assert.equal(JSON.parse(await t.search('new', next, 'weak_source', run)).errorCode, 'SEARCH_BUDGET');
  for (let i = 10; i < 12; i++) await t.search(String(i), t.batch(), 'conflicting_sources', run);
  assert.equal(JSON.parse(await t.search('new', t.batch(), 'weak_source', run)).errorCode, 'SEARCH_BUDGET');
  assert.equal(t.used, 12);
  assert.equal(new turn.ResearchTurn('avoid browser and use search tool').limit, 2);
});

test('search projections include bold links and omit private metadata even on empty results', () => {
  const e = new turn.ResearchEvidence();
  e.project('web_search', '{"results":[{"url":"https://example.org/uk","content":"example"}]}', 1, 0);
  assert.equal(e.summary('**[UK](https://example.org/uk)**').cited, 1);
  assert.equal(
    e.project('web_search', '{"results":[],"answer":"unverified","_toolOutcome":{"requestId":"private"}}', 1, 0)
      ?.content,
    '{"results":[]}',
  );
});

test('extraction defaults and overrides govern parallel batches across nested calls and reset each turn', async () => {
  for (const [userMessage, expected, field] of [
    ['look up online', 3, 'extractQuickLimit'],
    ['research technology', 6, 'extractStandardLimit'],
    ['research across countries', 12, 'extractComparativeLimit'],
  ] as const) {
    for (const limit of [expected, 2, 14]) {
      const { tools, requests } = fixture(limit === expected ? {} : { [field]: limit });
      const read = async (n: number) => JSON.parse(await tools.tavilyWebExtract.execute(
        { urls: ['https://example.org/' + n] }, { configOverride: { [field]: 50 } },
      ));
      await runWithContextAsync({ ...scope, userMessage }, async () => {
        const results = await Promise.all(Array.from({ length: limit + 2 }, (_, i) =>
          runWithContextAsync({ agentTask: 'delegated' }, () => read(i))));
        assert.equal(results.filter(r => r.errorCode === 'EXTRACT_BUDGET').length, 2);
        assert.equal(requests.length, limit);
        assert.equal(getRequestContext().researchTurn?.extractionExhausted, true);
        assert.equal((await read(0))[0].success, true);
        assert.equal(requests.length, limit);
      });
      await runWithContextAsync({ ...scope, userMessage }, async () => assert.ok((await read(0))[0].success));
      assert.equal(requests.length, limit + 1);
    }
  }
});

test('validate each extraction field and reject malformed batches before reserving', async () => {
  const { tools, requests } = fixture({ extractComparativeLimit: 1 });
  for (const field of Object.values(extraction.extractionFields)) {
    for (const value of [0, 51, 1.1, '3', null])
      assert.equal(tools.tavilyWebSearch.validateConfig({ [field]: value }).valid, false);
    for (const value of [1, 50])
      assert.equal(tools.tavilyWebSearch.validateConfig({ [field]: value }).valid, true);
  }
  await runWithContextAsync(scope, async () => {
    const read = async (urls: string[]) => JSON.parse(await tools.tavilyWebExtract.execute({ urls }));
    const urls = Array.from({ length: 6 }, (_, i) => 'https://example.org/' + i);
    for (const invalid of [[], ['bad'], ['file:///tmp/test'], ['https://user:pass@example.org'], urls]) assert.equal((await read(invalid)).errorCode, 'INVALID_INPUT');
    const five = urls.slice(0, 5);
    const [first, second] = await Promise.all([read([...five, five[0]]), read([...five].reverse())]);
    assert.deepEqual(second, first);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].payload.urls, five);
    assert.equal((await read([urls[5]])).errorCode, 'EXTRACT_BUDGET');
  });
});

test('failed batches release a slot with one extra attempt per turn and a single retry per key', async () => {
  const t = new turn.ResearchTurn('look up online');
  const ok = async () => '[{"success":true}]';
  const fail = async () => '[{"success":false}]';
  await t.extract('a', fail);
  await t.extract('a', ok);
  await t.extract('b', ok);
  await t.extract('c', ok);
  assert.equal(JSON.parse(await t.extract('d', ok)).errorCode, 'EXTRACT_BUDGET');
  const failures = new turn.ResearchTurn('look up online');
  await assert.rejects(failures.extract('a', async () => { throw Error('timeout'); }));
  await failures.extract('a', fail);
  assert.equal(await failures.extract('a', ok), await fail());
  await failures.extract('b', fail);
  await failures.extract('c', fail);
  assert.equal(JSON.parse(await failures.extract('d', ok)).errorCode, 'EXTRACT_BUDGET');
});

test('extraction respects access restrictions before dispatch', async () => {
  const { tools, requests } = fixture();
  for (const extra of [{ webSearchEnabled: false }, { desktopGrant: 'share' }, { userMessage: 'Selected sources only' }]) {
    await runWithContextAsync({ ...scope, ...extra }, async () => {
      const result = await tools.tavilyWebExtract.execute({ urls: ['https://example.org'] });
      assert.equal(JSON.parse(result).errorCode, 'SEARCH_DISABLED');
    });
  }
  assert.equal(requests.length, 0);
});
