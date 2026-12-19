const assert = require('node:assert/strict');
const { sql } = require('kysely');
const { randomUUID } = require('node:crypto');
const Excel = require('exceljs');
const { migrateDefinitions } = require('../src/lib/db/definitions-migration');
const { create, saveFile } = require('../src/lib/projects/store');
const {
  propose,
  terms,
  decide,
  lookup,
  bind,
  bindReview,
  guardReview,
  impactReport,
  active,
  definitionContext,
} = require('../src/lib/projects/definitions');
const { catalogue } = require('../src/lib/projects/catalogue');
async function register(name) {
  const book = new Excel.Workbook();
  book.addWorksheet('KPI definitions').addRows([
    ['ID', 'Proposed measure', 'Unit', 'Calculation / inclusion rule'],
    [
      'K05',
      name,
      name === 'Net win' ? 'B$' : '%',
      name === 'Net win' ? 'Wagers less payouts' : 'Paid within seven days',
    ],
  ]);
  return Buffer.from(await book.xlsx.writeBuffer());
}
module.exports = async function (db, a) {
  await migrateDefinitions(db);
  await migrateDefinitions(db);
  const p = await create(db, a, 'Definitions');
  const prev = process.env.PROJECT_DEFINITIONS_ENABLED;
  process.env.PROJECT_DEFINITIONS_ENABLED = 'true';
  try {
    const ingest = async (name, label) => {
      const f = await saveFile(db, p, name, await register(label), 'Test');
      await propose(db, p, { file: f.id });
      await propose(db, p, { file: f.id });
      return f;
    };
    const decision = (row, choice, alias) =>
      decide(db, p, { choice, reason: 'Owner checked source', refs: [row], alias });
    await ingest('Original.xlsx', 'Seven day remittance');
    const [first] = await terms(db, p.id);
    assert.equal(first.state, 'draft');
    assert.equal(first.location, 'KPI definitions!A2:D2');
    await decision(first, 'approve');
    const approved = await active(db, p, first);
    assert.equal(lookup([approved], 'Explain K05.')[0].rule, 'Paid within seven days');
    assert.equal((await definitionContext(db, p, 'Define K05'))[0].rule, approved.body.rule);
    const { recordAnswer } = require('../src/lib/projects/provenance');
    const thread = randomUUID();
    await sql`INSERT INTO threads VALUES(${thread},1,10,'Grounded answers')`.execute(db);
    await sql`INSERT INTO project_chats(thread,project) VALUES(${thread},${p.id})`.execute(db);
    const answer = async id => {
      const definitions = await definitionContext(db, p, 'Define K05');
      const ctx = { threadId:thread, projectOwner:a.owner, organizationId:a.org,
        projectEvidence:{project:p,definitions,evidence:[],prior:[]} };
      await sql`INSERT INTO messages(id,thread_id,role,content) VALUES(${id},${thread},'assistant','K05')`.execute(db);
      await recordAnswer(db, ctx, id, thread);
    };
    const chats = async () => (await impactReport(db,p,true,true)).bindings.filter(b=>b.kind==='chat');
    await answer('original');
    assert.deepEqual((await chats()).map(b=>b.affected),[false]);
    const book = new Excel.Workbook();
    book.addWorksheet('Measures').addRows([
      ['ID', 'Dashboard label', 'Calculation or display rule'],
      ['M99', 'Remittance status', 'Display K05'],
    ]);
    const view = await saveFile(db, p, 'Dependent.xlsx', Buffer.from(await book.xlsx.writeBuffer()), 'Test');
    await propose(db, p, {file:view.id});
    const measure = (await terms(db,p.id)).find(r=>r.alias==='M99');
    await decision(measure,'approve');
    await bind(db,p,measure,'artifact',view.id,view.digest,{name:view.name});
    const dependent = async () => (await impactReport(db,p,true,true)).bindings.find(b=>b.alias==='M99');
    assert.equal((await dependent()).affected,false);
    const review = randomUUID();
    const draft = { revision: 1, draft: { design: { metric: 'K05 · Seven day remittance' } } };
    await sql`INSERT INTO dev_review_projects(id,owner,org,version,body) VALUES(${review},1,10,1,${JSON.stringify(draft)}::jsonb)`.execute(
      db,
    );
    await sql`INSERT INTO project_reviews VALUES(${p.id},${review})`.execute(db);
    await assert.rejects(guardReview(db, review));
    await assert.rejects(
      sql`UPDATE project_term_versions SET body='{}'::jsonb WHERE project=${p.id} AND term=${first.term}`.execute(
        db,
      ),
      /IMMUTABLE_DEFINITION/,
    );
    draft.draft.design.metric = 'Seven day remittance';
    await sql`UPDATE dev_review_projects SET body=${JSON.stringify(draft)}::jsonb WHERE id=${review}`.execute(db);
    await assert.rejects(guardReview(db, review));
    await bindReview(db, p, { ...first, review, reviewVersion: 1 });
    await guardReview(db, review);
    await ingest('Alternate.xlsx', 'Net win');
    const rows = await terms(db, p.id);
    assert.equal(rows.length, 3);
    assert.equal(rows[1].state, 'conflict');
    assert.ok((await definitionContext(db, p, 'Define K05')).every((t) => !t.rule));
    assert.equal(lookup(rows, 'K05')[0].rule, undefined);
    await assert.rejects(guardReview(db, review));
    await assert.rejects(decision(rows[1], 'approve'));
    await decision(rows[1], 'separate', 'WIN05');
    await guardReview(db, review);
    const separate = (await terms(db, p.id)).find((t) => t.alias === 'WIN05');
    assert.notEqual(separate.term, first.term);
    await decision(separate, 'approve');
    await assert.rejects(active(db, { ...p, id: randomUUID() }, first));
    await saveFile(db, p, 'Original.xlsx', await register('Revised remittance'), 'Test');
    await assert.rejects(active(db, p, first));
    await assert.rejects(guardReview(db, review));
    assert.ok((await impactReport(db, p, true, true)).bindings.some((b) => b.kind === 'review' && b.stale));
    const replacement = await ingest('Original.xlsx', 'Revised remittance');
    const revision = (await terms(db, p.id)).find((t) => t.source === replacement.id);
    assert.equal(revision.term, first.term);
    await decision(revision, 'revise');
    await assert.rejects(active(db, p, first));
    await decision(revision, 'approve');
    assert.equal((await active(db, p, revision)).version, revision.version);
    await assert.rejects(guardReview(db, review));
    await answer('updated');
    assert.deepEqual(Object.fromEntries((await chats()).map(b=>[b.target,b.affected])),{original:true,updated:false});
    await sql`INSERT INTO thread_source_policies VALUES(${thread},'{"mode":"off"}')`.execute(db);
    assert.deepEqual(await chats(), []);
    // The original chat is hidden and Dev isn't authorized. Only the
    // document depending on K05 through M99 should remain visible.
    const visible = (await impactReport(db,p,false,false)).bindings;
    assert.deepEqual(visible.map(b=>[b.alias,b.stale,b.affected]),[['M99',true,true]]);
    if (process.env.GBB_FILES) {
      const fs = require('node:fs');
      const path = require('node:path');
      const dir = process.env.GBB_FILES;
      const files = fs.readdirSync(dir).filter((f) => /gbb.*xlsx$/i.test(f));
      assert.equal(files.length, 2);
      const counts = {};
      for (const file of files) {
        const bytes = fs.readFileSync(path.join(dir, file));
        for (const entry of await catalogue(bytes)) counts[entry.kind] = (counts[entry.kind] || 0) + 1;
        const f = await saveFile(db, p, file, bytes, 'Fixture');
        await propose(db, p, { file: f.id });
      }
      assert.equal(counts.obligation, 41);
      assert.equal(counts.view, 47);
      assert.equal(counts.field, 89);
      assert.equal(counts.role, 15);
      assert.equal(counts.dataset, 16);
      assert.equal(counts.coverage, 41);
      assert.equal(counts.metric, 37);
      console.log('Workbook coverage', counts);
    }
    console.log('Project definition migration, version, conflict, isolation and review guards passed.');
  } finally {
    if (prev === undefined) delete process.env.PROJECT_DEFINITIONS_ENABLED;
    else process.env.PROJECT_DEFINITIONS_ENABLED = prev;
  }
};
