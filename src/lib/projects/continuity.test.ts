import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { readWorkbook, sheetRange } from './office';
import { pilot, operations } from './pilot';
import { validateSolution } from './model';
import { verify } from './acceptance';
import { workbook, importWorkbook } from './workbook';
import { chatFiles, readLinked } from './context';
import engine from '../../../public/solution-engine';

test('A1 ranges preserve blank columns, typed results and unavailable computations', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Returns');
  sheet.addRow([15, null, 100, { formula: 'A1/C1', result: 0.15 }, { formula: 'C1*2' }]);
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  const result = await sheetRange(bytes, 'Returns', 'A1:E1');
  assert.deepEqual(
    result.values.map((c) => c.value),
    [15, null, 100, 0.15, null],
  );
  assert.equal(result.values[3].formula, 'A1/C1');
  assert.equal(result.values[3].address, 'D1');
  assert.match((await readWorkbook(bytes))[0].text, /15\t\t100\t=A1\/C1 → 0.15\t=C1\*2 → \[uncalculated\]/);
  await assert.rejects(sheetRange(bytes, 'Returns', 'A1:H100'));
});
test('Project references fail closed without interactive chat identity', async () => {
  assert.deepEqual((await chatFiles({ threadId: 'foreign' })).items, []);
  assert.equal(JSON.parse(await readLinked({ threadId: 'foreign' }, 'output:12', {})).success, false);
});
test('Catalogue import retains relationships, scenarios and financial reconciliation', async () => {
  for (const sample of [pilot(), operations()]) {
    const restored = await importWorkbook(await workbook(sample));
    assert.equal(verify(restored).passed, true);
    assert.deepEqual(
      restored.metrics.map((x) => x.fields),
      sample.metrics.map((x) => x.fields),
    );
  }
  const model = pilot();
  assert.equal(model.metrics.length, 129);
  assert.ok(model.fields.length >= 165);
  assert.equal(model.datasets.length, 24);
  assert.equal(model.rows.length, 16);
  assert.equal(engine(model).calculate('K052', 'Sector'), 4.8);
  model.metrics[0].fields = ['absent', 'rwa'];
  assert.throws(() => validateSolution(model));
});
test('Peer comparisons keep the last requested metric until the question specifies another', () => {
  const model = operations();
  model.metrics.push({
    ...model.metrics[0],
    id: 'D02',
    name: 'Delivered parcels',
    op: 'sum',
    fields: ['delivered'],
    unit: 'count',
  });
  const app = engine(model);
  const prior = app.ask('Delivered parcels for East in Q3 2026');
  assert.equal(prior.key, 'D02');
  for (const question of ['Compare peers', 'Compare East and West', 'Peer comparison']) {
    const comparison = app.ask(question, prior.entity, prior.period, prior.key);
    assert.equal(comparison.key, 'D02');
    assert.match(comparison.text, /West 96, East 90 .*Sector 186/);
  }
  assert.equal(app.ask('Compare peers on delivery rate', 'Sector', prior.period, prior.key).key, 'D01');
  assert.equal(app.ask('Compare peers').key, 'D01');
});
test('A changed workbook or missing peer cannot silently produce a ranking', () => {
  const model = pilot();
  delete model.rows.at(-1)!.values.npl;
  assert.equal(engine(model).ask('Who has the highest NPL ratio?', 'Bank A').status, 'missing');
  assert.equal(verify(model).passed, false);
  const one = { ...model, entities: ['Bank A'], rows: model.rows.filter((r) => r.entity === 'Bank A') };
  assert.equal(engine(one).ask('Which bank has the highest NPL ratio?').status, 'restricted');
});
test('Missing or disputed returns are distinct from late filings', () => {
  const model = pilot();
  model.filings[0].disputed = true;
  assert.equal(engine(model).calculate('K094'), null);
  model.filings[0].disputed = false;
  delete model.filings[0].received;
  assert.equal(engine(model).calculate('K094'), 75);
  assert.equal(engine(model).calculate('K097'), 87.5);
});

import { impact } from './model';
import { termsFor, similarity } from './semantic';
import { splitPages } from './indexer';

test('Observation and filing changes invalidate dependent measures even when labels are unchanged', () => {
  const source = pilot(),
    next = structuredClone(source);
  next.rows[0].values.npl += 1;
  const change = impact(source, next);
  assert.ok(change.metrics.includes('K052'));
  assert.ok(!change.metrics.includes('K097'));
  next.filings[0].disputed = true;
  assert.ok(impact(source, next).metrics.includes('K097'));
  assert.equal(impact(source, structuredClone(source)).metrics.length, 0);
});
test('Search expands concepts, bounds input and avoids invalid cosine scores', () => {
  assert.ok(termsFor('bad loans').terms.includes('npl'));
  assert.ok(!termsFor('cart').terms.includes('solvency'));
  assert.ok(termsFor("search !() & | :* 'x' 目标").terms.every((w) => /^[\p{L}\p{N}]+$/u.test(w)));
  assert.equal(similarity([1, 0], [1, 0]), 1);
  assert.equal(similarity([0, 0], [0, 1]), 0);
  assert.equal(similarity([1], [1, 0]), 0);
});
test('Index sections overlap and report missing or oversized pages', () => {
  const data = splitPages([
    { pageNumber: 1, text: 'x'.repeat(2000) + 'search me' + 'y'.repeat(100) },
    { pageNumber: 2, text: '' },
  ]);
  assert.equal(data.sections.length, 2);
  assert.ok(data.sections.every((x) => x.body.includes('search me')));
  assert.equal(data.partial, true);
  const huge = splitPages([{ pageNumber: 1, text: 'x'.repeat(1100000) }]);
  assert.equal(huge.sections.length, 512);
  assert.equal(huge.partial, true);
});
