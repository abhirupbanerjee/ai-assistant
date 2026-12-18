// Disposable PostgreSQL session with temporary tables. No application DB or model calls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { Kysely, PostgresDialect } = require('kysely');
const host = process.env.PROJECT_TEST_SOCKET;
assert.match(host || '', /^\/tmp\/[A-Za-z0-9_-]+\/socket$/);
const pool = new Pool({
  host,
  port: 55481,
  user: 'cbob',
  database: 'postgres',
  max: 1,
  idleTimeoutMillis: 0, // The temp tables belong to this session across slow renders.
  options: '-c search_path=pg_temp',
});
const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
function stub(name, exports) {
  const id = require.resolve('../src/lib/' + name);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
stub('db/kysely', { getDb: async () => db });
stub('db/compat/tool-config', { getToolConfig: async () => null });
stub('tools', { numInRange: () => true });
stub('image-gen/provider-factory', { isImageGenEnabled: async () => false });
const { yellowstone, render, root } = require('./test-presentation-quality.cjs');
process.env.ARTIFACT_PREVIEW_ENABLED = 'true';
process.env.DOC_OUTPUT_DIR = path.join(root, 'saved');
const builder = require('../src/lib/pptxgen/pptx-builder');
stub('pptxgen/pptx-builder', {
  ...builder,
  generatePptx: (options) => builder.generatePptx({ ...options, convert: (b) => render('Fresh', b) }),
});
const threads = require('../src/lib/db/compat/threads');
let lost = false;
stub('db/compat/threads', {
  ...threads,
  addThreadOutput: async (...a) => {
    const receipt = await threads.addThreadOutput(...a);
    if (lost) throw Error('Test a lost acknowledgement after commit');
    return receipt;
  },
});
const { pptxGenTool } = require('../src/lib/tools/pptx-gen');
const { runWithContextAsync } = require('../src/lib/request-context');
const { registerDeck } = require('../src/lib/pptxgen/delivery');
function fresh() {
  // Edited version of the live research follow-up. Keep the slide 5 title and
  // exercise the same native diagram edges with new labels and dates.
  const story = structuredClone(yellowstone);
  const s = story.slides;
  s[0].title = 'Should Yellowstone lodges test a summer shuttle?';
  s[0].description =
    'Authorize a guest demand test and request quotes for summer 2027. Park visits rose just 0.36% year over year.';
  s[1].title = 'What the board needs before it can fund a trial';
  s[2].description = 'Yellowstone recreation visits from June through August';
  s[4].description = 'The park counts visits. The lodge still needs to measure demand for seats.';
  s[4].rightContent =
    'Lodge assumptions\nTarget 120 one-way boardings per day.\nTest a 12-seat vehicle at 60% occupancy.\nAllow 25 minutes per loop and eight hours of service. Verify both on the route.';
  s[5].iconGridData.items[0].desc = 'Repeat visits can inflate a count of potential riders.';
  s[6].swimlaneData.steps.forEach(
    (v, i) => (v.title = ['Guest requests', 'Dispatch checks', 'Driver pickup', 'Guest confirms'][i]),
  );
  s[6].description = 'Dispatch checks seat availability before the driver collects the guest.';
  s[7].description = 'Get quotes for the vehicle, wages, fuel, insurance and permits before the board votes.';
  s[8].timelineData.events = [
    ['Jan', 'Request quotes', 'Operations requests estimates from vendors.'],
    ['Feb', 'Run demand test', 'Guest Services records preferred trips and times.'],
    ['Apr', 'Board vote', 'Agree on a spending limit and a schedule.'],
    ['May', 'Driver training', 'Time the route and confirm coverage.'],
    ['Jun', 'Launch trial', 'Start only after approval. Log each boarding.'],
    ['Sep', 'Evaluate trial', 'Report costs and occupancy to the board.'],
  ].map(([month, title, description]) => ({ date: month + ' 2027', title, description }));
  s[9].title = 'At 60% occupancy, 120 boardings require 17 runs';
  s[9].description =
    'One boarding per occupied seat. A 25-minute loop would leave 55 minutes in an eight-hour day.';
  s[9].stats = [
    { label: 'Full vehicle', value: '10 runs', caption: '120 boardings ÷ 12 seats' },
    { label: 'Typical load assumed', value: '7.2', caption: '12 seats × 60% per run' },
    { label: 'Time on the route', value: '425 min', caption: '17 runs × 25 minutes' },
  ];
  s[1].agendaData.items = [
    { title: 'How much did park traffic change?', slide: 3 },
    { title: 'Which assumptions should the lodge test?', slide: 5 },
    { title: 'Can one shuttle meet the daily target?', slide: 7 },
    { title: 'When should the board vote?', slide: 10 },
  ];
  s[1].jump = { label: 'Go to the vote', slide: 11 };
  s[1].speakerNotes = 'See slide 8 for seat requests and slides 10 to 11 for milestones and the vote.';
  s[4].leftContent =
    'NPS observations\nSummer visits rose from 2,775,223 in 2024 to 2,785,295 in 2025.\nThat adds 10,072 visits, up 0.36%.\nThe counts include repeat visits.';
  s[5].iconGridData.items[2].desc = 'Ask guests where they want to board.';
  s[6].swimlaneData.edges[1].label = 'Full, retry';
  s[8].timelineData.events.at(-1).description = 'The board reviews cost and occupancy.';
  s[10].content =
    'Operations will request quotes and test guest demand.\nThe board will review the cost ceiling and schedule in April.\nNo funding for service is authorized today.';
  story.decisionData.owner = 'Operations';
  story.decisionData.action = 'request quotes and test guest demand';
  s.splice(6, 0, ...s.splice(9, 1));
  // Same constraints as the production test, including the original agenda failure.
  s[1].description = 'Assess demand, operating capacity and the decision to proceed.';
  s[1].agendaData.items = [
    ['Park visits', 3],
    ['Monthly trends', 4],
    ['Assumptions', 5],
    ['Demand', 6],
    ['Daily capacity', 7],
    ['Guest requests', 8],
    ['Launch checks', 9],
    ['Milestones', 10],
  ].map(([title, slide]) => ({ title, slide, description: s[slide - 1].title }));
  for (const i of [2, 3]) {
    s[i].speakerNotes = [s[i].speakerNotes, s[i].evidence].filter(Boolean).join('\n');
    delete s[i].evidence;
  }
  s[6].stats.push({ label: 'Daily departures', value: '17', caption: '120 ÷ 7.2, rounded up' });
  for (const slide of s.slice(2)) slide.jump = { label: 'Overview', slide: 2 };
  return story;
}
async function main() {
  await pool.query(
    "CREATE TEMP TABLE threads(id text); INSERT INTO threads VALUES ('main'); CREATE TEMP TABLE workspace_threads(id text,workspace_id text,session_id text); CREATE TEMP TABLE workspace_sessions(id text,workspace_id text);",
  );
  await pool.query(
    'CREATE TEMP TABLE thread_outputs(id serial primary key,thread_id text,message_id text,filename text,filepath text,file_type text,file_size int,generation_config text,expires_at text,created_at timestamp default now()); CREATE TEMP TABLE workspace_outputs(LIKE thread_outputs INCLUDING DEFAULTS,workspace_id text,session_id text);',
  );
  const execute = (threadId, args) =>
    runWithContextAsync(
      {
        threadId,
        userMessage:
          'Prepare a 9–12 slide presentation. Use comparison layout on slide 5. Cite the June, July and August 2025 monthly releases with links in notes.',
      },
      async () => JSON.parse(await pptxGenTool.execute(args)),
    );
  const story = fresh();
  assert.equal((await execute('missing', story)).errorCode, 'NO_CONTEXT');
  const invalid = structuredClone(story);
  invalid.slides[4].rightContent = 'x'.repeat(400);
  const err = await execute('main', invalid);
  assert.equal(err.slide, 5);
  assert.equal(err.retryable, true);
  assert.ok(!fs.existsSync(process.env.DOC_OUTPUT_DIR));
  lost = true;
  const start = performance.now();
  const result = await execute('main', story);
  console.log('Yellowstone tool to registered document (ms)', Math.round(performance.now() - start));
  console.log(
    'Result',
    result.success,
    result.error,
    result.review?.verified,
    result.review?.issues,
    result.review?.warnings,
  );
  assert.ok(result.success);
  assert.equal(result.review.verified, 'render');
  assert.equal(result.document.slideCount, 11);
  assert.equal(result.review.outline[4].title, 'Facts Measured, Assumptions Labeled');
  assert.ok(result.review.repairs.some((v) => v.includes('agenda')));
  assert.ok(!result.review.warnings.some((v) => v.includes('source')));
  fs.writeFileSync(path.join(root, 'Fresh.json'), JSON.stringify(result.review, null, 2));
  const rows = await db.selectFrom('thread_outputs').selectAll().execute();
  assert.equal(rows.length, 1);
  assert.equal(result.document.id, rows[0].id);
  assert.equal(fs.readdirSync(process.env.DOC_OUTPUT_DIR).length, 1);
  const bytes = fs.readFileSync(rows[0].filepath);
  assert.ok(bytes.equals(fs.readFileSync(path.join(root, 'Fresh.pptx'))));
  const w = { exists: true, isWorkspace: true, workspaceId: 'w', sessionId: 's', actualThreadId: 'test' };
  const args = [w, 'test', 'work', rows[0].filename, rows[0].filepath, bytes];
  assert.ok(await registerDeck(...args));
  await assert.rejects(registerDeck(...args), /Unverified presentation receipt/);
  console.log('One corrected file, lost acknowledgement recovered, duplicate receipt rejected.');
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.destroy());
