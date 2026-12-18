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
    await bindReview(db, p, { ...first, review, reviewVersion: 1 });
    await guardReview(db, review);
    await ingest('Alternate.xlsx', 'Net win');
    const rows = await terms(db, p.id);
    assert.equal(rows.length, 2);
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
