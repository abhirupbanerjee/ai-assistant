// Run with node --import tsx in an isolated test cluster. No remote DB, model or Redis.
const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
const { randomUUID, randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const { Kysely, PostgresDialect } = require('kysely');
const host = process.env.PROJECT_TEST_SOCKET;
assert.match(host || '', /^\/tmp\/deckp0-[a-zA-Z0-9]+\/socket$/);
const restart = process.argv.includes('--restart');
const name = restart ? process.env.RESTART_SCHEMA : 'deck_' + randomBytes(8).toString('hex');
assert.match(name, /^deck_[a-f0-9]{16}$/);
const options = { host, port: 55481, user: 'cbob', database: 'postgres', options: '-c search_path=' + name };
const pool = new Pool(options);
const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
function stub(name, exports) {
  const id = require.resolve('../src/lib/' + name);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
stub('db/kysely', { getDb: async () => db, getReadyDb: async () => db });
stub('db/compat/tool-config', {
  getToolConfig: async () => ({ isEnabled: true, config: { reviewEnabled: false } }),
});
stub('tools', { numInRange: () => true });
stub('image-gen/provider-factory', { isImageGenEnabled: async () => false });
const { root, render } = require('./test-presentation-quality.cjs');
if (!restart) process.env.DATA_SOURCE_ENCRYPTION_KEY = randomBytes(32).toString('hex');
if (!restart) process.env.DOC_OUTPUT_DIR = path.join(root, 'saved');
delete process.env.REDIS_URL;
process.env.ARTIFACT_PREVIEW_ENABLED = 'true';
const builder = require('../src/lib/pptxgen/pptx-builder');
let n = 0;
stub('pptxgen/pptx-builder', {
  ...builder,
  generatePptx: (o) => builder.generatePptx({ ...o, convert: (b) => render('Revision' + ++n, b) }),
});
const { pptxGenTool } = require('../src/lib/tools/pptx-gen');
const { runWithContextAsync } = require('../src/lib/request-context');
const { migratePresentationRevisions } = require('../src/lib/db/presentation-revisions-migration');
const {
  labels,
  startRun,
  loadBase,
  prepareRecord,
  operation,
  pruneExpired,
} = require('../src/lib/db/compat/presentation-revisions');
const { editorContext, pageSignatures } = require('../src/lib/pptxgen/revisions');
const actor = { thread: 'main', owner: 1, org: null };
const execute = (deckRun, userMessage, deck, presentationSources) =>
  runWithContextAsync(
    {
      threadId: 'main',
      browserUserId: 1,
      messageId: randomUUID(),
      userMessage,
      deckRun,
      presentationSources,
    },
    async () => JSON.parse(await pptxGenTool.execute(structuredClone(deck))),
  );
const start = () => startRun(db, actor, randomUUID(), []);
const rows = () => labels(db, actor);
const read = (doc) => fs.readFileSync(path.join(process.env.DOC_OUTPUT_DIR, doc.filename));
async function reviseMixed(page) {
  const [head] = await rows();
  const run = await start(),
    task = 'Revise slide ' + page;
  await loadBase(db, run, task, head);
  const data = run.base.data;
  assert.doesNotMatch(
    JSON.stringify(data) + editorContext(run.base),
    /WithheldName|WithheldOwner|HiddenValue|HiddenNote/,
  );
  assert.equal(data.scenes[page - 1].recovery.reason, page === 13 ? 'layout' : 'evidence');
  assert.deepEqual(
    data.deck.figures.map((f) => f.id),
    ['count'],
  );
  assert.deepEqual(data.deck.evidenceMap, []);
  const result = await execute(run, task, {
    title: data.deck.title,
    slides: [
      { type: 'content', title: 'Service ' + page, content: 'Confirm the pilot owner with the agency.' },
    ],
  });
  assert.ok(result.success, result.error);
  assert.deepEqual(result.document.changedPages, [page]);
  assert.deepEqual(result.review.receipt.exceptions, page === 13 ? [16] : []);
  const before = pageSignatures(run.base.bytes, 19),
    after = pageSignatures(read(result.document), 19);
  assert.deepEqual(
    before.flatMap((v, i) => (v === after[i] ? [] : [i + 1])),
    [page],
  );
}

async function mixedDraft(slides) {
  const deck = {
    title: 'Service review',
    slides: structuredClone(slides),
    brief: { audience: 'Service leads', purpose: 'solution', decision: 'Select a pilot.' },
    figures: [
      { id: 'count', unit: 'cases', value: 12 },
      { id: 'HiddenValue', unit: 'cases', value: 37 },
    ],
    decisionData: { owner: 'WithheldOwner' },
    evidenceMap: [],
  };
  deck.slides[0].content = 'Pilot volume {{fact:count}}';
  deck.slides[12] = {
    type: 'content',
    title: 'WithheldName',
    speakerNotes: 'HiddenNote',
    content: 'Check the service owner and request approval. '.repeat(50) + '{{fact:HiddenValue}}',
  };
  deck.slides[15] = {
    type: 'exhibit',
    title: 'WithheldName',
    exhibit: { version: 1, blocks: [{ kind: 'statement', text: 'HiddenNote', refs: ['MissingReference'] }] },
  };
  deck.slides[17] = {
    type: 'two-column',
    title: 'Intake checks',
    leftContent:
      'Verify the names of the applicants and the status of the documents before passing the application for review.\nCheck each document.',
    rightContent: 'Confirm the submission.',
    speakerNotes: 'Record the outcome.',
  };
  const result = await execute(await start(), 'Prepare exactly 19 PowerPoint slides', deck, new Map());
  assert.ok(result.success, result.error);
  assert.equal(result.document.revisionAvailable, true, result.document.revisionReason);
  assert.deepEqual(result.review.receipt.exceptions, [13, 16]);
  assert.ok(result.review.repairs.some((r) => r.includes('full-width editable text box')));
  const bytes = read(result.document);
  for (const page of [13, 16]) {
    require('node:child_process').execFileSync(
      process.execPath,
      [...process.execArgv, __filename, '--restart'],
      {
        env: { ...process.env, RESTART_SCHEMA: name, MIXED_PAGE: String(page) },
        stdio: 'inherit',
      },
    );
    assert.ok(bytes.equals(read(result.document)));
  }
  console.log(
    'PASS protected draft, native text recovery, separate restart edits on 13 and 16, unchanged slides and notes',
  );
}

async function main() {
  if (restart && process.env.MIXED_PAGE) return reviseMixed(Number(process.env.MIXED_PAGE));
  if (restart) {
    const [head] = await rows();
    const run = await start();
    await loadBase(db, run, 'Revise slide 19', head);
    assert.equal(run.base.data.deck.slides[17].content, 'Confirm the eligibility requirements.');
    const result = await execute(run, 'Revise slide 19', {
      title: 'Suriname pilot',
      slides: [{ ...run.base.data.deck.slides[18], content: 'Approve the pilot scope.' }],
    });
    assert.ok(result.success, result.error);
    assert.deepEqual(result.document.changedPages, [19]);
    fs.writeFileSync(path.join(process.env.DOC_OUTPUT_DIR, 'test-result.json'), JSON.stringify(result));
    return;
  }
  await pool.query('CREATE SCHEMA ' + name);
  await pool.query(`CREATE TABLE settings(key text,value text);
 CREATE TABLE users(id integer primary key,role text,active_organization_id integer);
 INSERT INTO users VALUES(1,'super_admin',NULL),(2,'super_admin',NULL);
 CREATE TABLE threads(id text primary key,user_id integer,organization_id integer);
 INSERT INTO threads VALUES('main',1,NULL),('other',2,NULL);
 CREATE TABLE workspace_threads(id text,workspace_id text,session_id text);
 CREATE TABLE workspace_sessions(id text,workspace_id text);
 CREATE TABLE thread_outputs(id serial primary key,thread_id text,message_id text,filename text,filepath text,file_type text,file_size int,generation_config text,expires_at timestamp,created_at timestamp default now());
 CREATE TABLE private_projects(id uuid primary key,owner int,org int,version int);
 CREATE TABLE project_chats(thread text,project uuid);
 CREATE TABLE thread_source_policies(thread_id text,revision int,policy text);
 CREATE TABLE current_project_files(project uuid,id uuid,digest text,revision integer);
 CREATE TABLE project_term_versions(project uuid,term uuid,version integer,digest text,state text);
 CREATE TABLE thread_uploads(id integer,thread_id text,file_size int,uploaded_at timestamp);
 CREATE TABLE thread_categories(thread_id text,category_id int);
 CREATE TABLE user_subscriptions(user_id int,category_id int,is_active int);`);
  await migratePresentationRevisions(db);
  await migratePresentationRevisions(db);
  const slides = Array.from({ length: 19 }, (_, i) => ({
    type: 'content',
    title: 'Service ' + (i + 1),
    content: 'Check the responsible service owner.',
    speakerNotes: 'Evidence on page ' + (i + 1),
  }));
  slides[1] = {
    type: 'exhibit',
    title: 'GBB case reconciliation',
    exhibit: {
      version: 1,
      blocks: [
        {
          kind: 'graph',
          nodes: ['Declaration', 'Manifest', 'Inspector', 'Release', 'Hold'].map((label, i) => ({
            id: 'n' + i,
            label,
          })),
          edges: [
            { from: 'n0', to: 'n2' },
            { from: 'n1', to: 'n2' },
            { from: 'n2', to: 'n3', label: 'Match' },
            { from: 'n2', to: 'n4', label: 'Mismatch' },
          ],
        },
      ],
    },
  };
  slides[3] = {
    type: 'chart',
    title: 'Pilot scenarios',
    chartData: { chartType: 'bar', categories: ['A', 'B'], series: [{ name: 'Cases', values: [42, 50] }] },
    speakerNotes: 'Illustrative estimates only.',
  };
  slides[17].content = 'Verify owner and documents. '.repeat(60) + 'Proposed target of 42 cases per day.';
  slides[17].jump = { label: 'Decision', slide: 19 };
  const initial = { title: 'Suriname pilot', slides };
  const first = await start();
  const result = await execute(first, 'Prepare exactly 19 PowerPoint slides', initial);
  assert.ok(result.success, result.error);
  assert.equal(result.document.revisionAvailable, true);
  assert.deepEqual(result.review.receipt.exceptions, [18]);
  const before = read(result.document);
  assert.equal(
    (await execute(first, 'Prepare exactly 19 PowerPoint slides', initial)).document.id,
    result.document.id,
  );
  const [v1] = await rows();
  assert.equal(v1.ordinal, 1);
  assert.ok(v1.editable);
  assert.equal(
    (await pool.query("SELECT payload like '%Service 18%' as leaked FROM presentation_revisions")).rows[0]
      .leaked,
    false,
  );
  await assert.rejects(startRun(db, { ...actor, owner: 2 }, randomUUID(), []));
  await assert.rejects(loadBase(db, await start(), 'Edit slide 18', { ...v1, digest: 'wrong' }));
  const task = 'Improve slide 18';
  const second = await start();
  await loadBase(db, second, task, v1);
  assert.match(editorContext(second.base), /42 cases/);
  assert.ok(!editorContext(second.base).includes('Evidence on page 17'));
  const edit = {
    title: initial.title,
    slides: [{ ...slides[17], content: 'Confirm the eligibility requirements.' }],
  };
  const child = await execute(second, task, edit);
  assert.ok(child.success, child.error);
  assert.deepEqual(child.review.receipt.exceptions, []);
  assert.deepEqual(child.document.changedPages, [18]);
  const after = read(child.document);
  const a = pageSignatures(before, 19),
    b = pageSignatures(after, 19);
  assert.deepEqual(
    a.flatMap((v, i) => (v === b[i] ? [] : [i + 1])),
    [18],
  );
  assert.ok(before.equals(read(result.document)));
  const [v2] = await rows();
  assert.equal(v2.ordinal, 2);
  await assert.rejects(loadBase(db, await start(), task, v1));
  await assert.rejects(loadBase(db, await start(), task));
  require('node:child_process').execFileSync(
    process.execPath,
    [...process.execArgv, __filename, '--restart'],
    { env: { ...process.env, RESTART_SCHEMA: name }, stdio: 'inherit' },
  );
  const next = JSON.parse(fs.readFileSync(path.join(process.env.DOC_OUTPUT_DIR, 'test-result.json'), 'utf8'));
  assert.deepEqual(
    pageSignatures(read(next.document), 19).flatMap((v, i) => (v === b[i] ? [] : [i + 1])),
    [19],
  );
  const [v3] = await rows();
  assert.equal(v3.ordinal, 3);
  const current = read(next.document);
  const file = path.join(process.env.DOC_OUTPUT_DIR, next.document.filename);
  fs.appendFileSync(file, 'changed');
  await assert.rejects(loadBase(db, await start(), task, v3));
  fs.writeFileSync(file, current);
  await pool.query('insert into thread_source_policies values(\'main\',1,\'{"mode":"selected"}\')');
  await assert.rejects(start());
  await pool.query('delete from thread_source_policies');
  await assert.rejects(
    loadBase(db, await start(), task, v3, [
      { artifactId: String(v3.output), artifactType: 'pptx', pageNumber: 12 },
    ]),
    /differ/,
  );
  const key = process.env.DATA_SOURCE_ENCRYPTION_KEY;
  delete process.env.DATA_SOURCE_ENCRYPTION_KEY;
  await assert.rejects(loadBase(db, await start(), task, v3));
  process.env.DATA_SOURCE_ENCRYPTION_KEY = key;
  const project = randomUUID();
  await pool.query('INSERT INTO private_projects VALUES ($1,1,NULL,1)', [project]);
  await pool.query("INSERT INTO project_chats VALUES ('main',$1)", [project]);
  const linked = await start();
  await pool.query("INSERT INTO current_project_files VALUES ($1,$2,'changed',2)", [project, randomUUID()]);
  assert.notEqual((await start()).dependencies, linked.dependencies);
  await assert.rejects(loadBase(db, await start(), task, v3));
  await pool.query('update private_projects set owner=2');
  await assert.rejects(start());
  await pool.query('delete from project_chats');
  process.env.PRESENTATION_REVISIONS = 'false';
  assert.deepEqual(await rows(), []);
  delete process.env.PRESENTATION_REVISIONS;
  const contenders = await Promise.all([start(), start()]);
  for (const run of contenders) await loadBase(db, run, task, v3);
  const races = await Promise.allSettled(
    contenders.map((run) =>
      db.transaction().execute(async (tx) => {
        const row = await tx
          .insertInto('thread_outputs')
          .values({ thread_id: 'main', file_type: 'pptx' })
          .returning('id')
          .executeTakeFirstOrThrow();
        const record = prepareRecord(run, operation(run, 0), next.review, run.base.data);
        await record.bind(tx, row.id);
      }),
    ),
  );
  assert.equal(races.filter((r) => r.status === 'fulfilled').length, 1);
  await pool.query('DELETE FROM thread_outputs WHERE id=$1', [v1.output]);
  assert.equal((await rows()).length, 3);
  await pool.query("UPDATE thread_outputs SET expires_at=now()-interval '1 hour' WHERE id=$1", [v2.output]);
  await assert.rejects(loadBase(db, await start(), task, v2));
  await pruneExpired(db);
  assert.equal((await pool.query('select count(*) as n from presentation_revisions')).rows[0].n, '2');
  await pool.query('DELETE FROM thread_outputs');
  assert.equal((await pool.query('select count(*) as n from presentation_series')).rows[0].n, '0');
  await mixedDraft(slides);
  console.log(
    'PASS encrypted create, duplicate, two targeted edits, unchanged pages, stale selection, digest, permissions, concurrent commits and cascade',
  );
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (!restart) await pool.query('DROP SCHEMA IF EXISTS ' + name + ' CASCADE');
    await db.destroy();
  });
