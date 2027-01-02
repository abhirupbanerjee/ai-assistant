// Requires an isolated PostgreSQL connection and LibreOffice. No cloud services are called.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Kysely, PostgresDialect, sql } = require('kysely');
const { Pool } = require('pg');
const { migrateDesignLibrary } = require('../src/lib/design-library/migrate');
const { collect, nominations, active, setVersion, control } = require('../src/lib/design-library/store');
const { reserve, settle, spending } = require('../src/lib/design-library/budget');
const { dispatchDesign, designReady } = require('../src/lib/design-library/schedule');
const { starters, packs, pilot } = require('../src/lib/design-library/catalog');
const { score } = require('../src/lib/design-library/certify');
const { claim, runOne } = require('../src/lib/design-library/runner');
const { research } = require('../src/lib/design-library/research');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs'),
  path = require('node:path');
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'design-test-'));
const schema = 'library_test_' + randomUUID().replaceAll('-', '');
const connectionString = process.env.DESIGN_TEST_DATABASE_URL;
assert(connectionString, 'Set DESIGN_TEST_DATABASE_URL for disposable test');
const pool = new Pool({ connectionString, options: '-c search_path=' + schema });
const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
const convert = async (b) => {
  fs.writeFileSync(dir + '/check.pptx', b);
  execFileSync(
    'libreoffice',
    [
      '-env:UserInstallation=' + pathToFileURL(dir + '/office').href,
      '--headless',
      '--convert-to',
      'pdf',
      '--outdir',
      dir,
      dir + '/check.pptx',
    ],
    { timeout: 75000 },
  );
  return fs.readFileSync(dir + '/check.pdf');
};
async function main() {
  await pool.query('CREATE SCHEMA ' + schema);
  await pool.query(
    'CREATE TABLE threads(id text primary key,organization_id int,thread_kind text);CREATE TABLE organizations(id int primary key,status text);CREATE TABLE thread_outputs(id int primary key,thread_id text,created_at timestamptz default now());CREATE TABLE project_chats(thread text REFERENCES threads(id))',
  );
  assert.equal(await designReady(db), false);
  await dispatchDesign(db); // worker started before the app
  await migrateDesignLibrary(db);
  assert.equal(await designReady(db), true);
  await migrateDesignLibrary(db);
  assert.equal((await control(db)).budget, 1000);
  assert.equal((await active(db)).length, starters.length);
  await dispatchDesign(db);
  assert.equal(await claim(db), undefined);
  await pool.query(
    "INSERT INTO organizations VALUES(1,'active'),(2,'active'); INSERT INTO threads VALUES('a',1,'owned'),('b',2,'owned'),('c',1,'owned'); INSERT INTO design_consent(org) VALUES(1),(2); INSERT INTO project_chats VALUES('c'); INSERT INTO thread_outputs(id,thread_id) VALUES (1,'a'),(2,'a'),(3,'b'),(4,'c'),(5,'a'),(6,'a')",
  );
  const first = (await active(db))[1];
  const event = (org, thread, n, deck = String(n)) =>
    collect(
      db,
      org,
      thread,
      n,
      deck,
      [{ type: 'content', title: 'private', content: 'No raw user content in design counters' }],
      { manifest: [{ source: 1, rejected: [], design: first }] },
      true,
    );
  await event(1, 'a', 1);
  await event(1, 'a', 2);
  await event(2, 'b', 3);
  await event(1, 'c', 4);
  await event(1, 'a', 6, '2');
  assert.equal((await nominations(db)).length, 0);
  assert.equal((await pool.query("SELECT * FROM design_signals WHERE thread_id='c'")).rowCount, 0);
  await event(1, 'a', 5);
  assert.equal((await nominations(db)).length, 1);
  await pool.query("INSERT INTO project_chats VALUES('a')");
  assert.equal((await nominations(db)).length, 0);
  await pool.query("DELETE FROM project_chats WHERE thread='a'");
  await pool.query("INSERT INTO design_jobs(slot,state) VALUES ('pilot-local','queued')");
  const signal = AbortSignal.timeout(600000);
  const result = await runOne(db, signal, convert);
  console.log('Pilot', result);
  assert.equal(result.state, 'completed');
  const { answers } = await control(db);
  assert.equal(Object.keys(answers).length, 12);
  assert.equal(
    score(answers, Object.fromEntries(Object.entries(answers).map(([k, a]) => [k, a ? 'a' : 'b']))).passed,
    true,
  );
  assert.equal(
    (await pool.query('SELECT count(*) FROM design_samples')).rows[0].count,
    String(starters.length + packs.length + 2 * pilot.length + 11),
  );
  // Exercise the actual admin handlers without any production session, keys or tenant data.
  let role = 'user';
  const stub = (id, value) => {
    const file = require.resolve(id);
    require.cache[file] = { id: file, filename: file, loaded: true, exports: { __esModule: true, ...value } };
  };
  stub('../src/lib/auth', {
    getCurrentUser: async () => ({ email: 'admin@example.org', role }),
    isAdminRole: (r) => r !== 'user',
  });
  stub('../src/lib/db/kysely', { getReadyDb: async () => db });
  stub('../src/lib/db/compat/enabled-models', {
    getActiveModels: async () =>
      ['gpt-6.2-sol', 'gpt-6.3-astra', 'claude-sonnet-4-6'].map((id) => ({
        id,
        providerId: id.startsWith('claude') ? 'anthropic' : 'openai',
        enabled: true,
        visionCapable: true,
        inputCostPer1M: 2,
        outputCostPer1M: 10,
        maxInputTokens: 1050000,
      })),
  });
  stub('../src/lib/org-membership', { resolveUserOrganizationId: async () => null });
  const handlers = require('../src/app/api/admin/settings/design-library/route');
  const run = (body) =>
    handlers[body ? 'POST' : 'GET'](
      new Request('http://localhost/api/admin/settings/design-library', {
        method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      }),
    );
  assert.equal((await run()).status, 403);
  role = 'admin';
  const manual = { action: 'manual', confirmed: true, request: { mode: 'manual', baseId: 'solution-overview', brief: 'Review a fictional permit process' } };
  assert.equal((await run(manual)).status, 403);
  assert.equal((await run({ action: 'pilot' })).status, 403);
  assert.equal((await run({ action: 'gallery' })).status, 403);
  assert.equal((await (await run()).json()).global, false);
  role = 'super_admin';
  assert.equal((await run({ action: 'gallery' })).status, 409);
  const snapshot = await (await run()).json();
  assert.equal(snapshot.layouts.length, starters.length);
  assert.equal(snapshot.stories.length, 10);
  assert.equal(snapshot.config.author, 'gpt-6.3-astra');
  assert.equal(snapshot.config.reviewer, 'gpt-6.2-sol');
  assert.equal(snapshot.config.story_weekly, true);
  assert.equal(snapshot.config.weekly, true);
  assert(snapshot.config.pilot.digests.storytelling);
  assert(!Object.hasOwn(snapshot.config, 'answers'));
  const approve = {
    action: 'approve',
    slot: 'pilot-local',
    confirmed: true,
    votes: Object.fromEntries(Object.entries(answers).map(([k, a]) => [k, a ? 'a' : 'b'])),
  };
  assert.equal((await run({ ...approve, votes: { sample: 'invalid' } })).status, 400);
  assert.equal((await run({ ...approve, slot: 'stale' })).status, 409);
  assert.equal((await run(approve)).status, 200);
  assert.equal((await run(approve)).status, 409);
  const approved = await control(db);
  assert(snapshot.sampleKeys.includes('data-architecture'));
  await pool.query("DELETE FROM design_samples WHERE key='data-architecture'");
  assert.equal((await run({action:'gallery'})).status, 200);
  assert.equal((await runOne(db, signal, convert)).state, 'completed');
  assert.deepEqual(await control(db), approved);
  assert((await (await run()).json()).sampleKeys.includes('data-architecture'));
  assert.equal((await pool.query('SELECT count(*) FROM design_ledger')).rows[0].count, '0');
  await dispatchDesign(db, new Date('2027-03-01T08:00:00Z'));
  assert.equal((await pool.query("SELECT 1 FROM design_jobs WHERE state='queued'")).rowCount, 0);
  const settings = {
    action: 'settings',
    paused: false,
    stage: 1,
    hour: 3,
    budget: 1000,
    search_micros: 10000,
    weekly: true,
    story_weekly: true,
    author: 'gpt-6.2-sol',
    reviewer: 'gpt-6.3-astra',
  };
  assert.equal((await run({ ...settings, paused: true, reviewer: settings.author })).status, 409);
  assert.equal((await run(settings)).status, 200);
  assert.equal((await run({ ...settings, budget: 1001 })).status, 400);
  // Include unsettled usage in the start threshold and reset at the next Nassau month.
  const hold = randomUUID();
  await pool.query("INSERT INTO design_ledger(receipt,month,operation,reserved) VALUES($1,'2027-03','threshold',7500000)", [hold]);
  await dispatchDesign(db, new Date('2027-03-01T08:00:00Z'));
  assert.equal((await pool.query("SELECT 1 FROM design_jobs WHERE state='queued'")).rowCount, 0);
  await settle(db, hold, 7500000);
  await dispatchDesign(db, new Date('2027-03-08T08:00:00Z'));
  assert.equal((await pool.query("SELECT 1 FROM design_jobs WHERE state='queued'")).rowCount, 0);
  await dispatchDesign(db, new Date('2027-04-05T07:00:00Z'));
  assert.equal((await pool.query("DELETE FROM design_jobs WHERE slot='2027-04-05'")).rowCount, 1);
  await pool.query('DELETE FROM design_ledger WHERE receipt=$1', [hold]);
  await dispatchDesign(db, new Date('2027-03-01T07:59:59Z'));
  await dispatchDesign(db, new Date('2027-03-02T09:00:00Z'));
  assert.equal((await pool.query("SELECT 1 FROM design_jobs WHERE state='queued'")).rowCount, 0);
  await Promise.all([1, 2].map(() => dispatchDesign(db, new Date('2027-03-01T08:00:00Z'))));
  assert.equal(
    (await pool.query("DELETE FROM design_jobs WHERE slot='2027-03-01' AND state='queued'")).rowCount,
    1,
  );
  await pool.query(
    "INSERT INTO design_jobs(slot,state) VALUES(to_char(now() AT TIME ZONE 'America/Nassau','YYYY-MM')||'-01','queued')",
  );

  const leases = (await Promise.all([claim(db), claim(db)])).filter(Boolean);
  assert.equal(leases.length, 1);
  const job = leases[0];
  const admissions = await Promise.allSettled([
    reserve(db, job, 'check', 8000000),
    reserve(db, job, 'check', 8000000),
  ]);
  assert.equal(admissions.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal((await spending(db)).pending, 8000000);
  // A run already admitted may exceed the start threshold, up to the full cap.
  const tail = await reserve(db, job, 'end of run', 2000000);
  await assert.rejects(reserve(db, job, 'over cap', 1), /Budget exhausted/);
  await settle(db, tail, 0);
  const receipt = admissions.find((r) => r.status === 'fulfilled').value;
  await settle(db, receipt, 12000);
  await assert.rejects(settle(db, receipt, 12000));
  assert.equal((await spending(db)).spent, 12000);
  await pool.query('UPDATE design_control SET budget=0');
  await assert.rejects(reserve(db, job, 'check', 1));
  await pool.query('UPDATE design_control SET budget=1000');
  const { variation } = require('../src/lib/design-library/catalog');
  const proposal = { ...variation.strip().parse(first), recipe: 'statement', heading: 23, emphasis: 'band' };
  const api = {
    search: async () => [{ url: 'https://example.org/', snippet: 'Generic examples' }],
    generate: async () => proposal,
    review: async () => Array(3).fill({ winner: 'tie', regression: true }),
  };
  await assert.rejects(research(db, job, signal, api, convert), /quarantined/);
  assert.equal((await active(db))[1].version, 1);
  await assert.rejects(
    db.transaction().execute((tx) => setVersion(tx, first.id, 2, false, 'test')),
    /Uncertified/,
  );
  await db.transaction().execute((tx) => setVersion(tx, first.id, 1, true, 'test'));
  assert.equal((await active(db)).length, starters.length - 1);
  await db.transaction().execute((tx) => setVersion(tx, first.id, 1, false, 'test'));
  assert.equal((await active(db)).length, starters.length);
  // Simulate a second, passing independent reviewer. Identify the candidate
  // from the actual PDF images, irrespective of randomized A/B order.
  const { reviewPageImages } = require('../src/lib/artifact-preview/validation');
  const selected = new Set();
  let calls = 0;
  const track = async (b) => {
    const pdf = await convert(b);
    if (++calls % 2 === 0) selected.add((await reviewPageImages(pdf, signal, true))[0]);
    return pdf;
  };
  const better = {
    ...api,
    generate: async () => ({ ...proposal, heading: 25 }),
    review: async (_, imgs) =>
      [0, 2, 4].map((i) => ({ winner: selected.has(imgs[i]) ? 'A' : 'B', regression: false })),
  };
  assert.equal(await research(db, job, signal, better, track), first.id + ' v3');
  assert.equal((await active(db))[1].version, 3);
  await db.transaction().execute((tx) => setVersion(tx, first.id, 1, false, 'test'));
  assert.equal((await active(db))[1].version, 1);
  // Force a single eligible architecture need. Even three blind wins must
  // be quarantined when the independent reviewer fails one density.
  const architecture = starters.find(d => d.id === 'solution-overview');
  await pool.query('UPDATE design_signals SET layout=$1 WHERE layout=$2',[architecture.id,first.id]);
  const architectureReview = {
    ...api,
    generate: async prompt => {
      assert.match(prompt,/Layered solution architecture/);
      assert(!prompt.includes('Online applicants'));
      return {...variation.strip().parse(architecture),heading:23,spacing:'compact'};
    },
    review: async (prompt,images)=>{
      assert.equal(images.length,7);
      assert.match(prompt,/Image 7/);
      assert.match(prompt,/shared layer/);
      return (await better.review(prompt,images)).map((g,i)=>({...g,meetsA:i!==1,meetsB:i!==1}));
    },
  };
  selected.clear();
  calls=0;
  await assert.rejects(research(db,job,signal,architectureReview,track),/quarantined/);
  const bench=(await pool.query('SELECT status,evidence FROM design_versions WHERE layout=$1 AND version=2',[architecture.id])).rows[0];
  assert.equal(bench.status,'quarantined');
  assert.equal(bench.evidence.benchmark,'layered');
  assert(bench.evidence.referenceDigest);
  assert(bench.evidence.grades.every(g=>g.better));
  assert.deepEqual(bench.evidence.grades.map(g=>g.meetsBenchmark),[true,false,true]);
  await pool.query('UPDATE design_signals SET layout=$1 WHERE layout=$2',[first.id,architecture.id]);
  console.log('PASS architecture reference, seven-image review and benchmark veto');
  await pool.query("UPDATE design_jobs SET state='completed' WHERE state='running'");
  const { publishedPatterns } = require('../src/lib/design-library/store');
  const { authorBrief, chatAuthorBrief } = require('../src/lib/pptxgen/workspace');
  const { seedStories } = require('../src/lib/design-library/story-examples');
  const { storyPlan } = require('../src/lib/design-library/story-research');
  const { example } = seedStories()[1];
  const need = 'Show a case walkthrough for SECRET-CLIENT-998.';
  const storyEvent = async (org, thread, n, key = String(n)) =>
    collect(
      db,
      org,
      thread,
      n,
      key,
      [{ type: 'content', title: 'PRIVATE' }],
      { passed: true, manifest: [{ source: 1, rejected: [], design: first }] },
      false,
      need,
    );
  for (const args of [
    [1, 'a', 1],
    [1, 'a', 2],
    [2, 'b', 3],
    [1, 'c', 4],
    [1, 'a', 6, '2'],
  ])
    await storyEvent(...args);
  assert.equal(await storyPlan(db, await nominations(db)), undefined);
  await storyEvent(1, 'a', 5);
  assert.equal((await storyPlan(db, await nominations(db))).topic, 'case-walkthrough');
  assert(!JSON.stringify((await pool.query('SELECT * from design_signals')).rows).includes('SECRET-CLIENT'));
  const queue = async (slot) => pool.query("INSERT INTO design_jobs(slot,state) VALUES($1,'queued')", [slot]);
  const variant = { visual: 'screen-steps', bridge: 'exception', example: structuredClone(example) };
  variant.example.blocks[0].kind = 'screen';
  variant.example.transition = 'What happens if the officer requests another file?';
  const grade = { clear: true, accurate: true, linked: true, readable: true, original: true, safe: true };
  const sent = [];
  const stories = {
    search: async (d) => {
      sent.push(d);
      return [{ url: 'https://example.org/design', snippet: 'Sample public guidance' }];
    },
    generate: async (p) => {
      sent.push(p);
      return variant;
    },
    review: async (p, imgs) => {
      sent.push(p);
      assert.equal(imgs.length, 1);
      return grade;
    },
  };
  await queue('story-quarantine');
  const fail = await runOne(db, signal, convert, {
    ...stories,
    review: async () => ({ ...grade, linked: false }),
  });
  assert.equal(fail.detail, 'Story quarantined');
  const held = (await pool.query("SELECT id FROM design_stories WHERE status='quarantined'")).rows[0];
  assert.equal((await run({ action: 'story', id: held.id, disable: false })).status, 409);
  assert.deepEqual(await publishedPatterns(db), []);
  await queue('story-changed');
  const changed = await runOne(db, signal, convert, {
    ...stories,
    review: async () => {
      await pool.query("INSERT INTO project_chats VALUES('a')");
      return grade;
    },
  });
  assert.equal(changed.detail, 'Story eligibility changed');
  await pool.query("DELETE FROM project_chats WHERE thread='a'");
  // Exercise the real Tavily and OpenAI request construction with local HTTP responses only.
  stub('../src/lib/db/compat/llm-providers', {
    getProviderApiKey: async () => 'dummy',
    getProviderApiBase: async () => 'https://example.invalid/v1',
  });
  stub('../src/lib/db/compat/tool-config', {
    getWebSearchConfig: async () => ({ enabled: true, config: { apiKey: 'dummy' } }),
  });
  const originalFetch = global.fetch,
    requests = [], counted = [];
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (String(url) === 'https://example.invalid/v1/responses/input_tokens') {
      assert.equal(body.model, settings.reviewer);
      assert.equal(body.input[0].content[1].detail, 'low');
      assert.equal(body.max_output_tokens, undefined);
      counted.push(body);
      return Response.json({object:'response.input_tokens', input_tokens:300});
    }
    requests.push(body);
    if (String(url) === 'https://api.tavily.com/search') {
      return Response.json({
        usage: { credits: 1 },
        results: [{ url: 'https://example.org/design?filter=ignored', content: 'General public guidance' }],
      });
    }
    assert.equal(String(url), 'https://example.invalid/v1/responses');
    assert.equal(body.store, false);
    return Response.json({
      object: 'response',
      status: 'completed',
      usage: { input_tokens: 300, output_tokens: 250 },
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [
            { type: 'output_text', text: JSON.stringify(body.model === settings.author ? variant : grade) },
          ],
        },
      ],
    });
  };
  let good;
  try {
    await queue(job.slot.slice(0, 8) + '22');
    good = await runOne(db, signal, convert);
  } finally {
    global.fetch = originalFetch;
  }
  console.log(
    'Synthetic provider run',
    good,
    requests.map((r) => r.model || 'search'),
  );
  assert.equal(requests.length, 3);
  assert.deepEqual(counted, [{model: requests[2].model, input: requests[2].input}]);
  const reviewBill = (await pool.query('SELECT reserved FROM design_ledger WHERE operation=$1 ORDER BY reserved DESC LIMIT 1',[settings.reviewer])).rows[0];
  assert.equal(Number(reviewBill.reserved), 300*2 + 1800*10);
  assert.match(requests[0].query, /Case walkthrough/);
  assert.deepEqual(
    requests.slice(1).map((r) => r.model),
    [settings.author, settings.reviewer],
  );
  assert.equal(requests[2].input[0].content[1].type, 'input_image');
  assert(!JSON.stringify(requests).includes('SECRET-CLIENT'));
  assert.equal((await spending(db)).pending, 0);
  assert.equal(good.state, 'completed', good.detail);
  assert(!JSON.stringify(sent).includes('SECRET-CLIENT'));
  assert.deepEqual(sent[0], { topic: 'case-walkthrough' });
  const [pat] = await publishedPatterns(db);
  assert.equal(pat.visual, 'screen-steps');
  const hints = authorBrief('Provide a case walkthrough.', undefined, [pat]);
  assert.match(hints, /illustrative screen/);
  const previousDb = process.env.DATABASE_URL;
  process.env.DATABASE_URL = connectionString;
  try {
    assert.equal(await chatAuthorBrief('Provide a case walkthrough.'), hints);
  } finally {
    if (previousDb) process.env.DATABASE_URL = previousDb;
    else delete process.env.DATABASE_URL;
  }
  assert.doesNotMatch(hints, /EW-014|East Wharf|SECRET-CLIENT|proof of tenancy/);
  const gallery = (await (await run()).json()).stories;
  const chosen = gallery.find((r) => r.status === 'published');
  assert.equal(chosen.evidence.author, settings.author);
  assert.equal(chosen.evidence.reviewer, settings.reviewer);
  assert.equal(
    (
      await pool.query('SELECT mime FROM design_samples WHERE key IN ($1,$2)', [
        chosen.id,
        chosen.id + '-deck',
      ])
    ).rowCount,
    2,
  );
  assert.equal((await run({ action: 'story', id: chosen.id, disable: true })).status, 200);
  assert.deepEqual(await publishedPatterns(db), []);
  assert.equal((await run({ action: 'story', id: chosen.id, disable: false })).status, 200);
  await queue('story-duplicate');
  assert.match((await runOne(db, signal, convert, stories)).detail, /Duplicate/);
  assert.equal((await run({ ...settings, paused: true })).status, 200);
  assert.deepEqual(await publishedPatterns(db), []);
  assert.equal((await run(settings)).status, 200);
  assert.equal((await publishedPatterns(db)).length, 1);
  calls = 0;
  selected.clear();
  await require('./test-design-catalogue.cjs')({ db, run, pool, manual, settings, signal, track, better, convert, stub });
  // A previously queued job is checked again on claim, before any provider work.
  const current = await spending(db);
  const headroom = 7_499_999 - current.spent - current.pending;
  assert(headroom > 0);
  await pool.query("INSERT INTO design_ledger(receipt,month,operation,reserved,actual) VALUES($1,$2,'usage',$3,$3)",
    [randomUUID(), current.month, headroom]);
  await queue(current.month + '-27');
  const last = await claim(db);
  const lastReceipt = await reserve(db, last, 'at 7.499999', 2_500_001);
  await assert.rejects(reserve(db, last, 'over cap', 1), /Budget exhausted/);
  await settle(db, lastReceipt, 1);
  assert.equal((await spending(db)).spent, 7_500_000);
  await pool.query("UPDATE design_jobs SET state='completed' WHERE state='running'");
  await queue(current.month + '-28');
  const blocked = await runOne(db, signal, convert, stories);
  assert.equal(blocked.state, 'skipped');
  assert.equal((await run(manual)).status, 409);
  assert.match(blocked.detail, /threshold/);
  console.log('PASS $7.50 admission, $10 hard cap, pending charges, queued job recheck and monthly reset');
  await pool.query('DELETE FROM design_consent WHERE org=1');
  assert.equal((await nominations(db)).length, 0);
  console.log(
    'PASS isolated migrations, tenant filters, pilot, Monday scheduling, metered client, story feedback, rechecks, quarantine and rollback',
  );
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    } finally {
      await db.destroy();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
