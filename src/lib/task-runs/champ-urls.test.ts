import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import { champUrl, pastedPages, navigationQuery, tciPortal, readerFor } from './champ-urls';
import { draft } from '../../app/champ/draft';
import { compareText } from '../../../services/browser-worker/src/champ-text';
import { tciPortal as workerPortal } from '../../../services/browser-worker/src/tci';
import { navigationQuery as workerQuery } from '../../../services/browser-worker/src/public-read';
import { parseOutcome, publicUrl } from './definition';
import { testChampUrl } from './test-champ-url';
import { readPage, type ReadPage } from './read-page';
import { migrateBrowserSessions } from '../db/browser-migration';
import { migrateTaskRuns } from '../db/task-run-migration';
import { HOSTED_CONNECTORS_SCHEMA } from '../db/hosted-connectors-migration';
import type { DB } from '../db/db-types';
import { dispatchDue } from './scheduler';
import { runOne } from './engine';
import { getReport, myDay, responsibility } from './champ';
import { download } from './champ-files';

const portal = 'https://bahamas.bonfirehub.com/portal/?tab=openOpportunities';
test('paste assistance and worker query policy agree, without widening Chat or discovery', () => {
  const pasted = pastedPages(
    '"[' + portal + '](' + portal + ')" ' + portal + '&utm_medium=copy\nexample.test/abc?lang=en-US&page=2',
  );
  assert.deepEqual(pasted.errors, []);
  assert.deepEqual(pasted.urls, [portal, 'https://example.test/abc?lang=en-US&page=2']);
  assert.equal(draft('Check [' + portal + '](' + portal + ') weekdays', 'UTC').urls, portal);
  assert.equal(draft('Check "' + portal + '"', 'UTC').term, '');
  assert.deepEqual(parseOutcome({ nonce: 'x', status: 'failed', reason: 'render' }, 'x'), {
    status: 'failed',
    reason: 'render',
  });
  assert.throws(() => publicUrl(portal));
  assert.ok(pastedPages(portal + '#tab').fragment);
  for (const query of [
    '?page=3',
    '?tab=openOpportunities',
    '?category=Latest&lang=en-US',
    '?token=abc',
    '?page=one',
    '?page=3&page=1',
    '?tab=abc%26token',
    '?category=secret/email',
    '?tab=abc&sig=x',
    '?tab=' + 'x'.repeat(65),
  ]) {
    assert.equal(navigationQuery(query), workerQuery(query));
    if (query.includes('Latest') || query === '?page=3' || query === '?tab=openOpportunities')
      assert.doesNotThrow(() => champUrl('https://example.test/' + query));
    else assert.throws(() => champUrl('https://example.test/' + query));
  }
  for (const url of [
    'https://user@a.test',
    'https://127.0.0.1',
    'http://a.test',
    'https://a.test:8080/',
    'https://a.test/#abc',
  ])
    assert.throws(() => champUrl(url));
  assert.equal(
    parseOutcome(
      { nonce: 'x', status: 'ok', title: '', heading: '', excerpt: '', opportunities: [{ id: 'invalid' }] },
      'x',
    ).status,
    'failed',
  );
});

const socket = process.env.TASK_TEST_SOCKET;

const liveBonfire = process.env.CHAMP_LIVE_BONFIRE === '1';
const liveTci = process.env.CHAMP_LIVE_TCI === '1';
let closeWorker: (() => void) | undefined;
test.after(() => closeWorker?.());
test.before(async () => {
  if (!socket || (!liveBonfire && !liveTci)) return;
  process.env.BROWSER_WORKER_SHARED_SECRET = randomUUID();
  delete process.env.BROWSER_ALLOWLIST;
  delete process.env.CHAMP_RENDER_HOSTS;
  const { server } = require(
    process.env.CHAMP_TEST_WORKER || '../../../services/browser-worker/src/server',
  ) as typeof import('../../../services/browser-worker/src/server');
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closeWorker = () => {
    server.close();
  };
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  process.env.BROWSER_WORKER_URL = 'http://127.0.0.1:' + addr.port;
});

async function setup(t: TestContext, allowlist: string) {
  const schema = 'url_' + randomUUID().replaceAll('-', '');
  const pool = new Pool({
    host: socket,
    port: 5432,
    database: 'postgres',
    user: 'pilot',
    options: '-c search_path=' + schema,
  });
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  await pool.query('CREATE SCHEMA ' + schema);
  t.after(async () => {
    try {
      await pool.query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await db.destroy();
    }
  });
  await pool.query(readFileSync('src/lib/db/schema/postgres.sql', 'utf8'));
  await migrateTaskRuns(db);
  await migrateBrowserSessions(db);
  await pool.query(HOSTED_CONNECTORS_SCHEMA);
  await pool.query(
    "INSERT INTO organizations(id,name) VALUES(7,'fixture');" +
      "INSERT INTO users(id,email,role,active_organization_id) VALUES(1,'a@test','user',7),(2,'b@test','user',7);" +
      'INSERT INTO organization_memberships(organization_id,user_id) VALUES (7,1),(7,2);' +
      "INSERT INTO threads(id,user_id,organization_id,title) VALUES('owned',1,7,'fixture');" +
      "INSERT INTO tool_configs(id,tool_name,is_enabled,config_json,updated_by) VALUES('a','browser_task_start',1,'{}','test'),('b','browser_task_continue',1,'{}','test')",
  );
  const settings = {
    allowlist,
    cloudStartCents: 4,
    backgroundEnabled: true,
    schedulesEnabled: true,
    champEnabled: true,
  };
  const policy = (patch: object) =>
    pool.query("UPDATE tool_configs SET config_json=$1 WHERE id='a'", [JSON.stringify({ ...settings, ...patch })]);
  await policy({});
  const run = async (read: ReadPage, pages = 1) => {
    const day = await myDay(db, 1);
    assert.ok(await dispatchDue(db, new Date(day.responsibilities[0].next_at!).getTime()));
    for (let i = 0; i < pages; i++) {
      if (i) await pool.query("UPDATE task_runs SET ready_at=now() WHERE state='queued'");
      assert.ok(await runOne(db, randomUUID(), read, new AbortController().signal));
    }
    const { activity } = await myDay(db, 1);
    return getReport(db, 1, activity[0].id);
  };
  return { db, pool, policy, run };
}

test(
  'Test URL and scheduled CHAMP use the same approved Bonfire reader and compare every row',
  { skip: !socket },
  async (t) => {
    const { db, pool, policy, run } = await setup(t, 'bahamas.bonfirehub.com');
    const body = { context: '1/7', threadId: 'owned', mode: 'research', rate: 4, url: portal, term: '' };
    const signal = new AbortController().signal;
    const sample = Array.from({ length: 33 }, (_, i) => ({
      id: String(i + 1),
      reference: 'RFQ-' + i,
      name: 'Works ' + i,
      closes: '2099-01-02T12:00:00Z',
    }));
    const mock: ReadPage = async (url, _term, _signal, _discover, _check, reader) => {
      assert.equal(reader, 'bonfire');
      assert.equal(url, portal);
      return { status: 'ok', title: 'Bonfire', heading: 'Open', excerpt: 'First rows', opportunities: sample };
    };
    const live = liveBonfire;
    const reader = live ? readPage : mock;
    await assert.rejects(testChampUrl(db, 2, body, signal, mock));
    await policy({ champBlockedHosts: 'another.test' });
    await assert.rejects(
      testChampUrl(db, 1, { ...body, url: 'https://another.test/' }, signal, mock),
      /blocked by browser/,
    );
    await assert.rejects(testChampUrl(db, 1, { ...body, context: '1/8' }, signal, mock));
    const preview = await testChampUrl(db, 1, body, signal, reader);
    assert.equal(preview.reader, 'bonfire');
    const result = preview.result;
    assert.ok(result.status === 'ok' && result.opportunities?.length);
    assert.equal((await myDay(db, 1)).activity.length, 0);
    assert.equal((await pool.query('SELECT starts FROM task_user_usage')).rows[0].starts, 1);
    assert.equal((await pool.query('SELECT * FROM champ_url_tests')).rowCount, 0);
    await policy({ backgroundUserStarts: 1 });
    await assert.rejects(testChampUrl(db, 1, body, signal, mock), /budget/);
    await policy({});
    const save = {
      ...body,
      action: 'save',
      requestId: randomUUID(),
      objective: 'Tenders',
      urls: [portal],
      pages: 1,
      depth: 0,
      ask: false,
      ceiling: 12,
      quietStart: '',
      quietEnd: '',
      start: '2090-01-02T07:00',
      zone: 'America/Nassau',
      cadence: 'daily',
      flex: 0,
      output: 'xlsx',
    };
    await responsibility(db, 1, save);
    const report = await run(reader);
    assert.equal(report.coverage, 'complete');
    assert.equal(report.change, 'baseline');
    assert.deepEqual(report.sources[0].evidence.opportunities, result.opportunities);
    const { default: ExcelJS } = await import('exceljs');
    const book = new ExcelJS.Workbook();
    const exported = await (await download(report, 'xlsx')).arrayBuffer();
    await book.xlsx.load(exported);
    if (live && process.env.CHAMP_TEST_OUTPUT) {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(process.env.CHAMP_TEST_OUTPUT, Buffer.from(exported), { flag: 'wx' });
    }
    assert.equal(book.getWorksheet('Open opportunities')?.rowCount, result.opportunities.length + 1);
    if (live)
      console.log(
        'Live preview, scheduled report and workbook agree',
        result.opportunities.length,
        result.opportunities.slice(0, 3),
      );
    const before = await pool.query('SELECT count(*) FROM task_alerts');
    assert.equal((await run(async () => result)).change, 'unchanged');
    assert.deepEqual((await pool.query('SELECT count(*) FROM task_alerts')).rows, before.rows);
    const changed = structuredClone(result);
    changed.opportunities!.at(-1)!.name += ' (amended)';
    assert.equal((await run(async () => changed)).change, 'changed');
    assert.equal(
      Number((await pool.query('SELECT count(*) FROM task_alerts')).rows[0].count),
      Number(before.rows[0].count) + 1,
    );
    assert.equal((await run(async () => ({ status: 'failed', reason: 'content' }))).coverage, 'partial');
    assert.equal((await run(async () => changed)).change, 'unchanged');
    await assert.rejects(
      testChampUrl(db, 1, body, signal, async (...args) => {
        await assert.rejects(testChampUrl(db, 1, body, signal, mock), /concurrency/);
        await policy({ champEnabled: false });
        return mock(...args);
      }),
    );
  },
);

test('TCI is limited to the exact approved research listing and validated worker records', () => {
  assert.equal(tciPortal, workerPortal);
  assert.equal(readerFor(tciPortal, 'research'), 'tci');
  assert.equal(readerFor(tciPortal, 'health'), 'static');
  assert.equal(readerFor(tciPortal + '?page=2', 'research'), 'text');
  assert.equal(readerFor(tciPortal.replace('www.', ''), 'research'), 'text');
  const row = { reference: 'TR 26/01', notice: 'TENDER NOTICE TR 26/01', url: tciPortal + '/notice' };
  const parse = (tenders: unknown[]) =>
    parseOutcome({ nonce: 'n', status: 'ok', heading: '', title: '', excerpt: '', tenders }, 'n');
  for (const items of [
    [row, row],
    [{ ...row, url: row.url + '?token=private' }],
    [{ ...row, url: 'https://example.org' }],
    [{ ...row, reference: 'unknown' }],
    [{ ...row, notice: 'x'.repeat(1501) }],
    Array(201).fill(row),
  ])
    assert.equal(parse(items).status, 'failed');
  const ok = parse([{ ...row, comparison: 'new', extra: 'secret' }]);
  assert.ok(ok.status === 'ok');
  assert.deepEqual(ok.tenders, [row]);
});

test(
  'TCI scheduled reports compare all references beyond the excerpt, preserve baselines and deduplicate alerts',
  { skip: !socket },
  async (t) => {
    const { db, pool, run } = await setup(t, 'www.gov.tc');
    const body = {
      context: '1/7',
      threadId: 'owned',
      mode: 'research',
      rate: 4,
      url: tciPortal,
      term: 'TENDER NOTICE',
    };
    const sample = Array.from({ length: 4 }, (_, i) => ({
      reference: 'TR 26/' + (20 + i),
      url: tciPortal + '/works-' + i,
      notice: 'TENDER NOTICE TR 26/' + (20 + i) + ', ' + 'Works '.repeat(22) + 'Closing: 13 January 2027',
    }));
    const read: ReadPage = async (url, term, _signal, _discover, _check, reader) => {
      assert.equal(url, tciPortal);
      assert.equal(reader, 'tci');
      if (liveTci) return readPage(url, term, _signal, _discover, _check, reader);
      return {
        status: 'ok',
        title: 'TCI',
        heading: '4 matched',
        excerpt: sample
          .map((s) => s.notice)
          .join(' ')
          .slice(0, 400),
        tenders: sample,
      };
    };
    const { reader, result } = await testChampUrl(db, 1, body, new AbortController().signal, read);
    assert.equal(reader, 'tci');
    assert.ok(result.status === 'ok' && result.tenders?.length);
    const last = result.tenders.at(-1)!;
    assert.equal(result.excerpt.length, 400);
    assert.ok(
      result.tenders
        .map((t) => t.notice)
        .join(' ')
        .lastIndexOf('Closing:') > 400,
    );
    await responsibility(db, 1, {
      ...body,
      action: 'save',
      requestId: randomUUID(),
      objective: 'TCI',
      urls: [tciPortal],
      pages: 1,
      depth: 0,
      ask: false,
      ceiling: 12,
      quietStart: '',
      quietEnd: '',
      start: '2090-01-02T07:00',
      zone: 'America/Nassau',
      cadence: 'daily',
      flex: 0,
      output: 'xlsx',
    });
    const alerts = async () =>
      (await pool.query('SELECT kind FROM task_alerts ORDER BY created_at')).rows.map((r) => r.kind);
    const snapshot = async () =>
      (await pool.query('SELECT champ_snapshot FROM task_schedules')).rows[0].champ_snapshot;
    // Simulate the last pre-upgrade success.
    await run(async () => ({ ...result, tenders: undefined }));
    const report = await run(read);
    const original = report.sources[0].evidence;
    assert.equal(report.change, 'baseline');
    assert.equal(original.comparison, 'baseline');
    assert.ok(original.tenders);
    assert.ok(original.tenders.every((item) => item.comparison === 'baseline'));
    assert.deepEqual(
      original.tenders.map(({ comparison, ...row }) => row),
      result.tenders,
    );
    assert.deepEqual(await alerts(), ['completed', 'completed']);
    assert.doesNotMatch(JSON.stringify(await snapshot()), /TR |TENDER|www\.gov\.tc/);
    assert.equal(
      (await run(async () => ({ ...result, tenders: [...result.tenders!].reverse(), excerpt: 'different' })))
        .change,
      'unchanged',
    );
    assert.equal((await alerts()).length, 2);
    const add = {
      reference: 'TR 99/9876',
      notice: 'TENDER NOTICE TR 99/9876, New contract',
      url: tciPortal + '/new-contract',
    };
    const expanded = { ...result, tenders: [...result.tenders, add] };
    const added = await run(async () => expanded);
    assert.equal(added.change, 'changed');
    assert.equal(added.sources[0].evidence.tenders?.at(-1)?.comparison, 'new');
    assert.match(added.sources[0].evidence.excerpt!, /1 new, 0 changed/);
    assert.equal((await alerts()).at(-1), 'champ_changed');
    const revised = structuredClone(expanded);
    revised.tenders.at(-2)!.notice = last.notice.replace(/Closing:.+$/i, 'Closing: 25 February 2099');
    assert.notEqual(revised.tenders.at(-2)!.notice, last.notice);
    assert.equal(revised.excerpt, result.excerpt);
    const amended = await run(async () => revised);
    assert.equal(amended.change, 'changed');
    const evidence = amended.sources[0].evidence;
    assert.match(evidence.excerpt!, /0 new, 1 changed/);
    assert.ok(evidence.excerpt!.includes('Changed ' + last.reference));
    assert.equal(evidence.tenders?.at(-2)?.comparison, 'changed');
    assert.equal(evidence.tenders?.at(-1)?.comparison, 'unchanged');
    assert.equal((await run(async () => revised)).change, 'unchanged');
    assert.deepEqual(await alerts(), ['completed', 'completed', 'champ_changed', 'champ_changed']);
    const { default: ExcelJS } = await import('exceljs');
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await (await download(amended, 'xlsx')).arrayBuffer());
    const sheet = book.getWorksheet('TCI tenders')!;
    assert.equal(sheet.rowCount, revised.tenders.length + 1);
    assert.equal(sheet.getRow(sheet.rowCount - 1).getCell(2).value, 'changed');
    assert.match(String(sheet.getRow(sheet.rowCount - 1).getCell(3).value), /25 February 2099/);
    const saved = await snapshot();
    assert.equal((await run(async () => ({ status: 'failed', reason: 'content' }))).coverage, 'partial');
    assert.deepEqual(await snapshot(), saved);
    assert.equal((await run(async () => revised)).change, 'unchanged');
    const retitled = structuredClone(revised);
    retitled.tenders.at(-1)!.notice += ' (extension)';
    assert.equal((await run(async () => retitled)).sources[0].evidence.tenders?.at(-1)?.comparison, 'changed');
    retitled.tenders.at(-1)!.url += '-revised';
    assert.equal((await run(async () => retitled)).sources[0].evidence.tenders?.at(-1)?.comparison, 'changed');
    retitled.tenders.pop();
    const removed = await run(async () => retitled);
    assert.equal(removed.change, 'changed');
    assert.match(removed.sources[0].evidence.excerpt!, /1 no longer listed/);
    if (liveTci)
      console.log(
        'Downloaded TCI listing',
        result.tenders.map((t) => t.reference),
        'simulated new',
        add.reference,
        'amended',
        last.reference,
      );
  },
);

const textUrl = 'https://example.test/announcements';
const longText = 'Notice one\n' + 'other '.repeat(22000) + '\nNotice two';
const comparisonFixture = (text: string, term = '', render = false) => ({
  status: 'ok' as const,
  title: 'News',
  heading: 'Notices',
  ...compareText(text, 'News', term, render ? 'rendered' : 'static')!,
});
const textBrief = {
  context: '1/7',
  threadId: 'owned',
  mode: 'research',
  rate: 4,
  url: textUrl,
  term: '',
  action: 'save',
  objective: 'Review notices',
  urls: [textUrl],
  pages: 1,
  depth: 0,
  ask: false,
  ceiling: 12,
  quietStart: '',
  quietEnd: '',
  start: '2090-01-02T07:00',
  zone: 'America/Nassau',
  cadence: 'daily',
  flex: 0,
  output: 'report',
};

test('public CHAMP checks work without either host list and honor current admin policy', { skip: !socket }, async t => {
  const { db, policy, pool, run } = await setup(t, '');
  const day = await myDay(db, 1);
  assert.equal(day.enabled, true);
  const url = 'https://ai.abhirup.app/';
  const body = { ...textBrief, requestId: randomUUID(), url, urls: [url] };
  const signal = new AbortController().signal;
  let calls = 0;
  const read: ReadPage = async (target, _term, _signal, _discover, _check, reader, feed) => {
    assert.equal(target, url);
    assert.equal(reader, 'text');
    assert.equal(feed, calls === 0);
    calls++;
    return comparisonFixture('Public news');
  };
  await testChampUrl(db, 1, body, signal, read);
  await responsibility(db, 1, { ...body, action: 'preview' });
  await responsibility(db, 1, body);
  await policy({ champThreatFeed: false, champBlockedHosts: 'other.test, notabhirup.app' });
  await testChampUrl(db, 1, body, signal, read);
  assert.equal((await run(read)).change, 'baseline');
  await policy({ champBlockedHosts: 'ABHIRUP.app', allowlist: 'ai.abhirup.app' });
  await assert.rejects(testChampUrl(db, 1, body, signal, read), /blocked by browser/);
  await assert.rejects(responsibility(db, 1, { ...body, action: 'preview' }), /blocked by browser/);
  await assert.rejects(responsibility(db, 1, { ...body, requestId: randomUUID() }), /blocked by browser/);
  const next = (await myDay(db, 1)).responsibilities[0].next_at!;
  await dispatchDue(db, Date.parse(next));
  await runOne(db, randomUUID(), read, signal);
  assert.equal((await myDay(db, 1)).responsibilities[0].state, 'blocked');
  assert.equal(calls, 3);
  assert.equal((await pool.query('SELECT starts FROM task_user_usage')).rows[0].starts, 3);
  await policy({ champDisableRendering: true });
  await assert.rejects(testChampUrl(db, 1, { ...body, render: true }, signal, read), /JavaScript rendering is disabled/);
});

test('the app rejects excerpt-only, wrong-reader, wrong-scope and malformed results from workers', async (t) => {
  const saved = process.env.BROWSER_WORKER_URL;
  process.env.BROWSER_WORKER_URL = 'http://127.0.0.1:12345';
  t.after(() => {
    if (saved === undefined) delete process.env.BROWSER_WORKER_URL;
    else process.env.BROWSER_WORKER_URL = saved;
  });
  const result = comparisonFixture(longText);
  let response: object = result;
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    const { nonce, reader, threatFeed } = JSON.parse(String(init.body));
    assert.equal(_url.pathname, reader ? '/champ-read' : '/comparison-read');
    assert.equal(threatFeed, true);
    return Response.json({ ...response, nonce });
  });
  const read = (reader: Parameters<ReadPage>[5], term = '') =>
    readPage(textUrl, term, new AbortController().signal, false, false, reader);
  assert.deepEqual(await read('text'), result);
  assert.deepEqual(await read('linked'), result);
  assert.equal((await read('rendered')).status, 'failed');
  assert.equal((await read('text', 'notice')).status, 'failed');
  assert.equal((await read(undefined)).status, 'failed');
  response = { ...result, textComparison: undefined, renderedDigest: 'a'.repeat(64) };
  for (const reader of ['text', 'linked', 'rendered'] as const)
    assert.equal((await read(reader)).status, 'failed');
  for (const invalid of [
    { digest: 'bad' },
    { version: 2 },
    { characters: 4000001 },
    { matches: -1 },
    { matches: 0 },
    { reader: 'chat' },
  ]) {
    response = { ...result, textComparison: { ...result.textComparison, ...invalid } };
    assert.equal((await read('text')).status, 'failed');
  }
  response = comparisonFixture(longText, 'notice', true);
  assert.deepEqual(await read('rendered', 'notice'), response);
  response = { ...result, textComparison: { ...result.textComparison, raw: longText } };
  assert.deepEqual(await read('text'), result);
});

for (const render of [false, true]) {
  test(
    'scheduled ' +
      (render ? 'rendered phrase' : 'static full-page') +
      ' monitoring detects late changes without duplicate alerts',
    { skip: !socket },
    async (t) => {
      const { db, pool, run } = await setup(t, 'example.test');
      const term = render ? 'Notice' : '';
      const body = { ...textBrief, term, render, requestId: randomUUID() };
      let current = longText;
      const read: ReadPage = async (url, phrase, _signal, _discover, _check, reader) => {
        assert.equal(url, textUrl);
        assert.equal(reader, render ? 'rendered' : 'text');
        assert.equal(phrase, term);
        return comparisonFixture(current, term, render);
      };
      const { result } = await testChampUrl(db, 1, body, new AbortController().signal, read);
      assert.ok(result.status === 'ok' && result.textComparison);
      assert.ok(result.textComparison.characters > 100000);
      assert.equal(result.textComparison.matches, render ? 2 : null);
      await responsibility(db, 1, body);
      const alerts = async () =>
        (await pool.query('SELECT kind FROM task_alerts ORDER BY id')).rows.map((r) => r.kind);
      const snapshot = async () =>
        (await pool.query('SELECT champ_snapshot FROM task_schedules')).rows[0].champ_snapshot;
      // A legacy excerpt has no comparable full-page history.
      await run(async () => ({ ...result, textComparison: undefined }));
      const upgraded = await run(read);
      assert.equal(upgraded.change, 'baseline');
      assert.equal(upgraded.sources[0].evidence.comparison, 'baseline');
      assert.deepEqual(await alerts(), ['completed']);
      assert.equal((await run(read)).change, 'unchanged');
      current += ' revised-deadline';
      const changed = await run(read);
      const evidence = changed.sources[0].evidence;
      assert.equal(changed.change, 'changed');
      assert.equal(evidence.comparison, 'changed');
      assert.equal(evidence.excerpt, result.excerpt);
      assert.notEqual(evidence.textComparison?.digest, result.textComparison.digest);
      assert.doesNotMatch(JSON.stringify(evidence), /revised-deadline/);
      assert.equal((await run(read)).change, 'unchanged');
      assert.deepEqual(await alerts(), ['completed', 'champ_changed']);
      const saved = await snapshot();
      assert.doesNotMatch(JSON.stringify(saved), /Notice|revised|example.test/);
      assert.equal((await run(async () => ({ status: 'failed', reason: 'content' }))).coverage, 'partial');
      assert.deepEqual(await snapshot(), saved);
      assert.equal((await run(read)).change, 'unchanged');
      const afterRecovery = await alerts();
      if (render) {
        current = current.replace('other', 'unrelated');
        assert.equal((await run(read)).change, 'unchanged');
        assert.deepEqual(await alerts(), afterRecovery);
        current += '\nNotice three';
        assert.equal((await run(read)).sources[0].evidence.textComparison?.matches, 3);
        current = 'No matching terms';
        assert.equal((await run(read)).change, 'changed');
        current = 'Still absent';
        assert.equal((await run(read)).change, 'unchanged');
      } else {
        current = current.replace('other', '  other   ');
        assert.equal((await run(read)).change, 'unchanged');
        assert.deepEqual(await alerts(), afterRecovery);
        current = current.slice(0, 60000) + 'middle edit' + current.slice(60000);
        assert.equal((await run(read)).change, 'changed');
        current = 'start edit ' + current;
        assert.equal((await run(read)).change, 'changed');
      }
      assert.equal((await alerts()).length, afterRecovery.length + 2);
    },
  );
}

test('a late edit on a discovered page changes only that source', { skip: !socket }, async (t) => {
  const { db, run } = await setup(t, 'example.test');
  await responsibility(db, 1, { ...textBrief, requestId: randomUUID(), depth: 1, pages: 2, ceiling: 24 });
  const child = 'https://example.test/linked';
  let text = longText;
  const read: ReadPage = async (url, _term, _signal, _discover, _check, reader) => {
    if (url === textUrl) return { ...comparisonFixture('Index'), links: [child] };
    assert.equal(reader, 'linked');
    assert.equal(url, child);
    return comparisonFixture(text);
  };
  assert.equal((await run(read, 2)).change, 'baseline');
  text += ' final character';
  const changed = await run(read, 2);
  assert.equal(changed.change, 'changed');
  assert.deepEqual(
    changed.sources.map((s) => s.evidence.comparison),
    ['unchanged', 'changed'],
  );
  assert.equal((await run(read, 2)).change, 'unchanged');
});
