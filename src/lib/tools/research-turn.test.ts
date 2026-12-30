import { knowledgeTools } from './availability';
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { getRequestContext, runWithContextAsync, type RequestContext } from '../request-context';
import * as policy from '../browser/routing';
import * as ranking from './search-ranking';
import * as turn from './research-turn';
import * as searchConfig from './search-limits';
import * as extraction from './extraction-limits';
import { numInRange } from '../tool-number';

// Run the actual executor with deterministic network/DB adapters. Redis uses
// cacheQuery's automatic write prefix and getCachedQuery's explicit read key.
const strong = 'A public record describing what happened during the investigation. '.repeat(4);
function fixture(config: Record<string, unknown> = {},
  extract = (url: string, _query?: string) => ({ url, raw_content: strong }),
  enabled = () => true,
) {
  const requests: Array<{ payload: Record<string, unknown>; signal?: AbortSignal }> = [];
  const cache = new Map<string, string>();
  const dependencies: Record<string, unknown> = {
    '../browser/routing': policy,
    '../request-context': { getRequestContext },
    './search-ranking': ranking,
    './research-turn': turn,
    './extraction-limits': extraction,
    './search-limits': searchConfig,
    '../db/compat/tool-config': {
      getWebSearchConfig: async () => ({
        enabled: enabled(),
        config: { apiKey: 'dummy', maxResults: 3, cacheTTLSeconds: 120, ...config },
      }),
    },
    '../provider-credential': { resolveProviderCredentialForRequest: async () => ({ credentialId: 'platform' }) },
    '../redis': {
      getCachedQuery: async (key: string) => cache.get(key),
      cacheQuery: async (key: string, value: string) => cache.set('query:' + key, value),
    },
    '../ssrf-guard': {},
    '../tool-number': { numInRange },
  };
  const fetch = async (url: string, init: { body: string; signal?: AbortSignal }) => {
    const payload = JSON.parse(init.body);
    requests.push({ payload, signal: init.signal });
    if (config.testResponseStatus) return new Response(null, {status:Number(config.testResponseStatus)});
    if (url.endsWith('/map')) return Response.json({ message: 'Timed out' }, { status: 504 });
    if (url.endsWith('extract'))
      return Response.json({
        results: payload.urls.map((url: string) => extract(url, payload.query)),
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
  assert.equal(quick.limit, 10);
  assert.equal(new turn.ResearchTurn('compare conflicting sources').limit, 15);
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
    assert.equal(turn.webRows('web_extract', JSON.parse(a))?.[0].content, strong);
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
  t.configure({ searchComparativeLimit: 12 });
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

test('weak focused rows share one full-text retry and keep the original batch reservations', async () => {
  const urls = ['https://example.org/strong','https://example.org/weak','https://example.org/blank',
    'https://www.rfc-editor.org/rfc/rfc9110.html'];
  const article = 'intro '.repeat(1100) + 'what happened during the investigation '.repeat(8);
  const { tools, requests } = fixture({ extractComparativeLimit: 2 }, (url, query) => ({
    url, raw_content: !query ? article : url === urls[0] ? strong : url === urls[2] ? '' : 'Unrelated text. '.repeat(40),
  }));
  await runWithContextAsync(scope, async () => {
    const read = async (targets: string[]) => JSON.parse(await tools.tavilyWebExtract.execute({
      urls: targets, query: 'what happened investigation', extract_depth: 'basic', format: 'text',
    }));
    const [one, two, duplicate] = await Promise.all([read(urls.slice(0,2)), read(urls.slice(2)), read(urls.slice(2))]);
    assert.deepEqual(two, duplicate);
    assert.equal(requests.length, 3);
    const retry = requests[2].payload;
    const txt = urls[3].replace('.html', '.txt');
    assert.deepEqual(new Set(retry.urls as string[]), new Set([urls[1], urls[2], txt]));
    assert.equal(retry.extract_depth, 'basic');
    assert.equal(retry.format, 'text');
    assert.ok(!('query' in retry) && !('chunks_per_source' in retry));
    assert.equal(one[0].content, strong);
    assert.equal(one[0].recovery, undefined);
    for (const row of [one[1], ...two]) assert.equal(row.recovery, 'full_text');
    assert.equal(two[1].url, txt);
    assert.equal((await read(['https://example.org/other'])).errorCode, 'EXTRACT_BUDGET');
    const ev = new turn.ResearchEvidence();
    const view = ev.project('web_extract', JSON.stringify(two), 1, 50, 'what happened investigation')!;
    assert.match(view.content, /happened during/);
    assert.match(view.digest(), /happened during/);
    assert.match(JSON.parse(ev.read({ id:'W1' })).text, /^intro/);
    assert.equal(JSON.parse(ev.read({ id:'W2' })).url, txt);
  });
});

test('a poor full-text retry never erases evidence or triggers a retry loop', async () => {
  for (const raw_content of ['', 'irrelevant']) {
    const { tools, requests } = fixture({}, (url, query) => ({url, raw_content: query ? 'partial abstract' : raw_content}));
    await runWithContextAsync(scope, async () => {
      const read = async (id: number) => JSON.parse(await tools.tavilyWebExtract.execute({
        urls: ['https://example.org/' + id], query: 'abstract',
      }));
      const [row] = await read(1);
      assert.equal(row.content, 'partial abstract');
      assert.equal(row.recovery, raw_content ? 'kept_original' : 'failed');
      await read(1);
      await read(2);
      assert.equal(requests.length, 3);
    });
  }
});

test('recovery respects private destinations, revoked access, full reads and explicit no-retry requests', async () => {
  let enabled = true;
  const { tools, requests } = fixture({}, (url) => {
    if (url.endsWith('/disable')) enabled = false;
    return { url, raw_content: 'partial' };
  }, () => enabled);
  const url = 'https://example.org/a';
  const read = async (urls: string[], query?: string, full_text?: boolean) =>
    JSON.parse(await tools.tavilyWebExtract.execute({ urls, query, full_text }));
  await runWithContextAsync(scope, async () => {
    for (const host of ['localhost', '127.0.0.1','[::1]','192.168.1.1','intranet','app.local.']) {
      assert.equal((await read([url,'https://' + host], 'title')).errorCode,'INVALID_INPUT');
    }
    assert.equal(requests.length, 0);
    await read([url], 'title', true);
    await read([url + '2']);
    assert.equal(requests.length, 2);
  });
  await runWithContextAsync({ ...scope, userMessage:'Research these URLs. Do not retry or combine calls.' }, async () => {
    await read([url], 'title');
    assert.equal(requests.length, 3);
  });
  await runWithContextAsync(scope, async () => {
    const [row] = await read([url + '/disable'], 'title');
    assert.equal(row.content, 'partial');
    assert.equal(requests.length, 4);
  });
});

test('recovery is bounded to five original targets and honors exact source restrictions', async () => {
  const urls = Array.from({ length: 7 }, (_, i) => 'https://www.rfc-editor.org/rfc/rfc' + (1000+i) + '.html');
  const { tools, requests } = fixture({}, (url, query) => ({
    url: query && url === urls[0] ? 'https://unrequested.example.org' : url,
    raw_content: query ? 'short' : strong,
  }));
  await runWithContextAsync({ ...scope, userMessage: 'Research across countries. Use only the provided URLs.' }, async () => {
    await Promise.all(urls.map(url => tools.tavilyWebExtract.execute({ urls:[url], query:'what happened' })));
    const full = requests.filter(r => !r.payload.query);
    assert.equal(full.length, 1);
    const retried = full[0].payload.urls as string[];
    assert.equal(retried.length, 5);
    assert.ok(retried.every(url => urls.includes(url)));
  });
});

test('an RFC title stub can match the query while omitting the actual section', async () => {
  const html = 'https://www.rfc-editor.org/rfc/rfc2606.html';
  const { tools, requests } = fixture({}, (url) => ({
    url, raw_content: url === html ? 'Reserved top level domain names for testing purposes. '.repeat(10)
      : 'Reserved top level domain names and the intended use of .invalid. '.repeat(30),
  }));
  for (const full_text of [true, false]) await runWithContextAsync(scope, async () => {
    const before = requests.length;
    const [row] = JSON.parse(await tools.tavilyWebExtract.execute({
      urls:[html], full_text, query:'intended use of reserved invalid top level domain',
    }));
    assert.equal(requests.length - before, 2);
    assert.equal(row.url, html.replace('.html','.txt'));
    assert.match(row.content, /\.invalid/);
  });
});

test('OECD and multi-nation benchmarks select comparative with admin profile limits', async () => {
  const { tools } = fixture();
  for (const [message, expected, field] of [
    ['look up a fact', 10, 'searchQuickLimit'],
    ['research service delivery', 15, 'searchStandardLimit'],
    ['Review oecd and top developed nations one stop shop platforms', 25, 'searchComparativeLimit'],
    ['multi-nation benchmarking', 25, 'searchComparativeLimit'],
  ] as const) {
    const research = new turn.ResearchTurn(message);
    assert.equal(research.limit, expected);
    for (const value of [0, -1, '5', 3.5, null, 51])
      assert.equal(tools.tavilyWebSearch.validateConfig({ [field]: value }).valid, false);
    assert.equal(tools.tavilyWebSearch.validateConfig({ [field]: 50 }).valid, true);
    research.configure({ [field]: 50 });
    assert.equal(research.limit, 50);
    research.configure({ [field]: 4 });
    research.configure({ [field]: 25 });
    assert.equal(research.limit, 4);
  }
  assert.deepEqual(searchConfig.searchLimits({ searchTurnLimit: 12 }), searchConfig.searchDefaults);
  assert.deepEqual(searchConfig.searchLimits({ searchTurnLimit: 5 }), {
    searchQuickLimit: 3, searchStandardLimit: 5, searchComparativeLimit: 5,
  });
});

test('one turn reserves searches for revisions and final verification without resetting prior spend', async () => {
  const { search, requests } = fixture();
  await runWithContextAsync(scope, async () => {
    const t = getRequestContext().researchTurn!;
    for (const [revision, cap] of [[0,13],[1,17],[2,21],[3,25]]) {
      const specialist = revision === 3 ? undefined :
        { searchStage: { revision, maxRevisions: 2 } } as RequestContext['specialist'];
      await runWithContextAsync({ specialist }, async () => {
        const query = (i: number) => search({ query: 'query ' + i, gap_reason: 'missing_coverage' },
          { searchComparativeLimit: 50 });
        assert.equal(t.ceiling(specialist?.searchStage), cap);
        for (let i = t.used; i < cap; i++) assert.equal((await query(i)).errorCode, undefined);
        assert.equal((await query(cap)).errorCode, 'SEARCH_BUDGET');
        assert.equal((await query(0))._toolOutcome.cache, 'turn');
        assert.equal(requests.length, cap);
      });
    }
  });
});

test('web_map times out promptly and only offers same-site results already returned this turn', async () => {
  const { search, requests, tools } = fixture();
  await runWithContextAsync(scope, async () => {
    await search({});
    const map = async (url: string) => JSON.parse(await tools.tavilyWebMap.execute({url}));
    const result = await map('https://example.org/');
    assert.equal(result.success, false);
    assert.match(result.fallback, /Do not retry/);
    assert.deepEqual(result.previousSearchLinks, ['https://example.org/0','https://example.org/1','https://example.org/2']);
    assert.ok(requests[1].signal instanceof AbortSignal);
    assert.deepEqual((await map('https://other.example.org')).previousSearchLinks, []);
    assert.equal((await map('http://localhost')).success, false);
    assert.equal(requests.length, 3);
  });
});

test('architecture prompts use standard research without defeating caps or explicit quick requests', () => {
  for (const brief of ['Solution architecture for a bank','Prepare architecture views for Suriname','Architectural views of a hospital']) {
    assert.equal(new turn.ResearchTurn(brief).kind,'standard');
    assert.equal(new turn.ResearchTurn('Quick '+brief).kind,'quick');
    assert.equal(new turn.ResearchTurn('Comparative '+brief).kind,'comparative');
  }
});

test('hard provider quotas stop subsequent requests within this turn only', async () => {
  for (const status of [432,433]) {
    const {search,requests}=fixture({testResponseStatus:status});
    const researchTurn = new turn.ResearchTurn('Solution architecture for a service');
    await runWithContextAsync({...scope,researchTurn},async()=>{
      assert.equal((await search({query:'first'})).errorCode,'SEARCH_QUOTA');
      assert.equal((await search({query:'second'})).errorCode,'SEARCH_QUOTA');
      assert.equal(requests.length,1);
    });
    assert.equal(new turn.ResearchTurn('new request').quotaExceeded,false);
  }
});

test('advertise retrieval only for accessible source types', async () => {
  const empty={kb:false,linked:false,uploaded:false,onDemand:true,extraction:true};
  assert.deepEqual([...knowledgeTools(empty)].sort(),['kb_read','kb_search','kb_summary','knowledge_extract']);
  for (const source of ['kb','linked']) assert.deepEqual([...knowledgeTools({...empty,[source]:true})],['knowledge_extract']);
  assert.equal(knowledgeTools({...empty,uploaded:true}).size,0);
  assert.deepEqual([...knowledgeTools({...empty,uploaded:true,extraction:false})],['knowledge_extract']);
  assert.equal(knowledgeTools({...empty,uploaded:true,onDemand:false}).has('kb_search'),true);
});

test('Chat extends only for named gaps and shares exactly 100 reservations across nested retries', async () => {
  for (const [message, base] of [['Find permit fees',10],['Compare permits',15],['Research across countries',25]] as const) {
    const { search, requests } = fixture();
    const t = new turn.ResearchTurn(message, { chat: true });
    t.configure(searchConfig.searchDefaults);
    assert.equal(t.baseline, base);
    assert.equal(t.limit, 100);
    assert.equal(t.callLimit('web_extract', 50), 50);
    assert.equal(t.ceiling({ revision: 0, maxRevisions: 2 }), searchConfig.stageCeiling(base, { revision: 0, maxRevisions: 2 }));
    const query = (i: number, evidence_gap?: string, gap_reason = 'missing_coverage') =>
      search({ query: 'public permit ' + i, gap_reason, evidence_gap });
    await runWithContextAsync({ ...scope, userMessage: message, researchTurn: t }, async () => {
      for (let i=0; i<base; i++) assert.equal((await query(i)).errorCode, undefined);
      assert.match((await query(base)).error, /evidence_gap/);
      assert.equal((await query(base, ' ', 'weak_source')).errorCode, 'SEARCH_BUDGET');
      assert.equal((await query(base, 'fee', 'unknown')).errorCode, 'SEARCH_BUDGET');
      assert.equal(requests.length, base);
      const gap = 'Fee for an assisted renewal';
      await runWithContextAsync({ researchBatch: t.batch() }, async () => {
        const results = await Promise.all([base,base+1,base+2].map(i => query(i,gap)));
        assert.equal(results.filter(r => !r.errorCode).length, 2);
      });
      for (let i=base+2; i<99; i++) assert.equal((await query(i,gap)).errorCode, undefined);
      const last = await Promise.all([query(99,gap),query(100,gap)]);
      assert.equal(last.filter(r => !r.errorCode).length, 1);
      assert.match((await query(101,gap)).error, /Search limit reached/);
      assert.equal((await query(0))._toolOutcome.cache, 'turn');
      assert.equal(t.used, 100);
      assert.equal(requests.length, 100);
      assert.doesNotMatch(JSON.stringify(requests), /Fee for an assisted/);
    });
  }
});

test('custom limits, opt-out, route-only requests and non-Chat calls stay bounded', () => {
  const t = new turn.ResearchTurn('Compare local fees', { chat: true });
  t.configure({ searchStandardLimit: 8 });
  assert.equal(t.limit, 8);
  t.configure({ allowSearchExtensions: true });
  assert.equal(t.limit, 8);
  const disabled = new turn.ResearchTurn('fees', { chat: true });
  disabled.configure(searchConfig.searchLimits({ allowSearchExtensions: false }));
  assert.equal(disabled.limit, 10);
  const route = new turn.ResearchTurn('use web search', { chat: true });
  route.configure({ allowSearchExtensions: true });
  assert.equal(route.limit, 2);
  const other = new turn.ResearchTurn('Compare fees');
  other.configure({ allowSearchExtensions: true });
  assert.equal(other.limit, 15);
});
