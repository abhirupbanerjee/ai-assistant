import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import { champUrl, pastedPages, navigationQuery } from './champ-urls';
import { draft } from '../../app/champ/draft';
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
test(
  'Test URL and scheduled CHAMP use the same approved Bonfire reader and compare every row',
  { skip: !socket },
  async (t) => {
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
      allowlist: 'bahamas.bonfirehub.com',
      cloudStartCents: 4,
      backgroundEnabled: true,
      schedulesEnabled: true,
      champEnabled: true,
    };
    const policy = (patch: object) =>
      pool.query("UPDATE tool_configs SET config_json=$1 WHERE id='a'", [
        JSON.stringify({ ...settings, ...patch }),
      ]);
    await policy({});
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
    const live = process.env.CHAMP_LIVE_BONFIRE === '1';
    if (live) {
      process.env.BROWSER_WORKER_SHARED_SECRET = randomUUID();
      process.env.BROWSER_ALLOWLIST = 'bahamas.bonfirehub.com';
      const { server } =
        require('../../../services/browser-worker/src/server') as typeof import('../../../services/browser-worker/src/server');
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      t.after(() => {
        server.close();
      });
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      process.env.BROWSER_WORKER_URL = 'http://127.0.0.1:' + addr.port;
    }
    const reader = live ? readPage : mock;
    await assert.rejects(testChampUrl(db, 2, body, signal, mock));
    await assert.rejects(
      testChampUrl(db, 1, { ...body, url: 'https://another.test/' }, signal, mock),
      /not approved/,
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
    const run = async (read: ReadPage) => {
      const day = await myDay(db, 1);
      assert.ok(await dispatchDue(db, new Date(day.responsibilities[0].next_at!).getTime()));
      assert.ok(await runOne(db, randomUUID(), read, signal));
      const { activity } = await myDay(db, 1);
      return getReport(db, 1, activity[0].id);
    };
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
