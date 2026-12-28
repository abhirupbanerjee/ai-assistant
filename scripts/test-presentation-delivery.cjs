// Use node --import tsx scripts/test-presentation-delivery.cjs --team for the team draft regression.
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
stub('db/compat/tool-config', { getToolConfig: async () => process.argv.includes('--team') ? { isEnabled: true, config: { reviewEnabled: false } } : null });
stub('tools', { numInRange: () => true });
stub('image-gen/provider-factory', { isImageGenEnabled: async () => false });
const { yellowstone, render, root } = require('./test-presentation-quality.cjs');
process.env.ARTIFACT_PREVIEW_ENABLED = 'true';
process.env.DOC_OUTPUT_DIR = path.join(root, 'saved');
const builder = require('../src/lib/pptxgen/pptx-builder');
stub('pptxgen/pptx-builder', {
  ...builder,
  generatePptx: (options) => builder.generatePptx({ ...options, convert: (b) => render(options.protectHintNotes ? 'Protected' : 'Fresh', b) }),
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
    "CREATE TEMP TABLE settings(key text, value text); CREATE TEMP TABLE threads(id text); INSERT INTO threads VALUES ('main'); CREATE TEMP TABLE workspace_threads(id text,workspace_id text,session_id text); CREATE TEMP TABLE workspace_sessions(id text,workspace_id text);",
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
  if (process.argv.includes('--team')) return teamDraft();
  const story = fresh();
  assert.equal((await execute('missing', story)).errorCode, 'NO_CONTEXT');
  // Structural failures must still stop registration. A localized layout
  // failure now produces a usable draft and an explicit page reference.
  const invalidInput = await execute('main', { ...story, slides: [] });
  assert.equal(invalidInput.success, false);
  assert.equal((await db.selectFrom('thread_outputs').selectAll().execute()).length, 0);
  const invalid = structuredClone(story);
  invalid.slides[4].rightContent = 'x'.repeat(400);
  const draft = await execute('main', invalid);
  assert.ok(draft.success, draft.error);
  assert.equal(draft.review.passed, false);
  assert.deepEqual(draft.review.receipt.exceptions, [5]);
  assert.equal(draft.document.slideCount, 11);
  const first = await db.selectFrom('thread_outputs').selectAll().executeTakeFirstOrThrow();
  const initialBytes = fs.readFileSync(first.filepath);
  assert.equal(first.id, draft.document.id);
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
  assert.equal(result.review.checks.render, 'passed');
  assert.deepEqual(result.review.receipt.exceptions, []);
  // No review provider is connected in this fixture.
  assert.equal(result.review.passed, false);
  assert.equal(result.review.finalReview.calls, 0);
  assert.equal(result.document.slideCount, 11);
  assert.equal(result.review.outline[4].title, 'Facts Measured, Assumptions Labeled');
  assert.ok(result.review.repairs.some((v) => v.includes('agenda')));
  assert.ok(!result.review.warnings.some((v) => v.includes('source')));
  fs.writeFileSync(path.join(root, 'Fresh.json'), JSON.stringify(result.review, null, 2));
  const rows = await db.selectFrom('thread_outputs').selectAll().execute();
  assert.equal(rows.length, 2);
  assert.notEqual(result.document.id, first.id);
  assert.ok(initialBytes.equals(fs.readFileSync(first.filepath)));
  const saved = rows.find(row=>row.id===result.document.id);
  assert.ok(saved);
  assert.equal(fs.readdirSync(process.env.DOC_OUTPUT_DIR).length, 2);
  const bytes = fs.readFileSync(saved.filepath);
  assert.ok(bytes.equals(fs.readFileSync(path.join(root, 'Fresh.pptx'))));
  const w = { exists: true, isWorkspace: true, workspaceId: 'w', sessionId: 's', actualThreadId: 'test' };
  const args = [w, 'test', 'work', saved.filename, saved.filepath, bytes];
  assert.ok(await registerDeck(...args));
  await assert.rejects(registerDeck(...args), /Unverified presentation receipt/);
  console.log('One corrected file, lost acknowledgement recovered, duplicate receipt rejected.');
}

async function teamDraft() {
  // Reproduce the team-only failure with an overfull 18th slide. Use the
  // production renderer, output registration and read-back with no model.
  lost = false;
  const { openPackage } = require('../src/lib/projects/office');
  const { deckSummary } = require('../src/lib/pptxgen/turn');
  const slides = Array.from({ length: 19 }, (_, i) => ({
    type: 'content', title: 'Service handover ' + (i + 1), content: 'Verify the service owner.',
  }));
  slides[17] = {
    type: 'content', title: 'Service delivery in Suriname',
    takeaway: 'Test the proposed pilot with both agencies.',
    content: 'Verify owner and documents. '.repeat(60) + 'Proposed target of 42 cases per day.',
    speakerNotes: 'Source: https://example.org/pilot?rev=9',
    jump: { label: 'Decision', slide: 19 },
  };
  const request = {
    title: 'Service pilot',
    brief: { audience: 'the Government of Suriname', purpose: 'solution',
      decision: 'Choose the first ten citizen services for a single government portal and agree on a pilot.' },
    storyboard: slides.map((s,i)=>({
      question: s.title+'?',
      takeaway: i===17 ? 'Explain how two agencies will test one application from submission to decision.' : s.title,
      narrative: i===17 ? 'A citizen submits once. Two agencies check the same file and send one decision through the portal.' : undefined,
      visual: i===17?'Draw three lanes. Citizen submits required documents. Intake checks completeness. Licensing decides eligibility.':'a service journey',
      detail: i===17?'Complete → Licensing → notify citizen. Missing document → request correction → citizen resubmits to Intake.':undefined,
      sourceLabel: i===17?'Illustrative pilot design. Proposed target of 42 cases per day, subject to validation by both agencies.':undefined,
      visible: i===17 ? ['required documents','the approval path','the return path when a document is missing'] : [],
    })),
    slides,
  };
  const { prepareExport } = require('../src/lib/pptxgen/research-check');
  assert.deepEqual([...prepareExport({ ...request, maxSlides: 19 }, false).build().hints], [18]);
  const actor = {threadId: 'main', userId:'test-user', messageId:'team-message'};
  const draft = await runWithContextAsync({
    ...actor, userMessage: 'Prepare exactly 19 slides.',
    canRepairTeamDeck: true, // Reproduce the original first-attempt context on the regression control.
    teamDelivery: { requirements: () => [], issues: () => [] },
  }, async () => JSON.parse(await pptxGenTool.execute(request)));
  assert.ok(draft.success, draft.error);
  assert.equal(draft.review.passed, false);
  assert.equal(draft.document.slideCount, 19);
  assert.ok(draft.review.receipt.exceptions.includes(18));
  assert.match(deckSummary(draft), /Verify the evidence on slide 18[.]/);
  const saved = await db.selectFrom('thread_outputs').selectAll().where('id', '=', draft.document.id).executeTakeFirstOrThrow();
  const zip = openPackage(fs.readFileSync(saved.filepath));
  const guide = zip.readAsText('ppt/slides/slide18.xml');
  // The editable fallback keeps the takeaway and navigation in the slide,
  // and the full overlong text in the notes. Authoring prompts stay hidden.
  assert.match(guide, /Service delivery in Suriname/);
  assert.match(guide, /Test the proposed pilot with both agencies/);
  assert.match(guide, /Full content is in the speaker notes/);
  assert.match(guide, /Decision/);
  assert.doesNotMatch(guide, /What to show|Revision needed|Draw three lanes/);
  assert.match(zip.readAsText('ppt/slides/slide19.xml'), /Service handover 19/);
  const notes = zip.readAsText('ppt/notesSlides/notesSlide18.xml');
  assert.match(notes, /Proposed target of 42 cases per day/);
  assert.equal((notes.match(/Verify owner and documents/g) || []).length, 60);
  assert.match(notes, /https:\/\/example.org\/pilot/);
  console.log('Registered team draft.', deckSummary(draft));

  // Public research must still produce a file without leaking unverified
  // figures, sources or the original title through notes on a substitute.
  const guarded = await runWithContextAsync({
    threadId: 'main', userMessage: 'Prepare exactly 19 slides.',
    presentationSources: new Map(), teamDelivery: { requirements: () => [], issues: () => [] },
  }, async () => JSON.parse(await pptxGenTool.execute(structuredClone(request))));
  assert.ok(guarded.success, guarded.error);
  assert.equal(guarded.document.slideCount, 19);
  assert.equal(guarded.review.passed, false);
  assert.match(deckSummary(guarded), /Verify the evidence on slide 18[.]/);
  assert.match(deckSummary(guarded), /withheld material/);
  const row = await db.selectFrom('thread_outputs').selectAll().where('id', '=', guarded.document.id).executeTakeFirstOrThrow();
  const protectedZip = openPackage(fs.readFileSync(row.filepath));
  const page = protectedZip.readAsText('ppt/slides/slide18.xml');
  assert.match(page, /Slide unavailable/);
  assert.match(page, /Unverified details were withheld/);
  assert.doesNotMatch(page, /Two agencies|the first ten|Licensing|42 cases/);
  assert.doesNotMatch(page + protectedZip.readAsText('ppt/notesSlides/notesSlide18.xml'), /42 cases|example.org|Service delivery in Suriname/);
  assert.match(protectedZip.readAsText('ppt/slides/slide19.xml'), /Service handover 19/);
  // Simulate a lost completion after another deck has already been registered.
  // Recover only the verified file for the original operation.
  const {messageOperation, savedPresentation} = require('../src/lib/pptxgen/delivery');
  const op = messageOperation(actor,'main',0);
  const recovered = await savedPresentation('main',op);
  assert.equal(recovered.document.id, String(draft.document.id));
  assert.equal(recovered.document.presentationCheck.disposition, 'Draft');
  assert.ok(recovered.document.presentationCheck.affected.includes(18));
  assert.match(recovered.content, /Verify the evidence on slide 18/);
  assert.equal(await savedPresentation('other',op),undefined);
  assert.equal(await savedPresentation('main',messageOperation({...actor,userId:'other'},'main',0)),undefined);
  assert.equal(await savedPresentation('main',messageOperation(actor,'main',1)),undefined);
  await db.updateTable('thread_outputs').set({file_size:1}).where('id','=',saved.id).execute();
  await assert.rejects(savedPresentation('main',op), /does not match its receipt/);
  console.log('Registered protected research draft.', deckSummary(guarded));
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.destroy());
