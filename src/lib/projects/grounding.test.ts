import test from 'node:test';
import { usageCounts } from './usage';
import { AVAILABLE_TOOLS, REQUEST_CLARIFICATION_TOOL } from '../tools';
import assert from 'node:assert/strict';
import { get_encoding } from 'tiktoken';
import { compactCells, lookupTools, metricFacts, projectLookupOnly } from './grounding';
import { pilot, operations } from './pilot';
import { workbook, importWorkbook } from './workbook';
import { sheetRange } from './office';

test('OpenAI cached tokens are part of input, unknown usage remains unknown', () => {
  const counts = { input: 11, cachedInput: 2, output: 7, total: 18 };
  assert.deepEqual(
    usageCounts({
      input_tokens: 11,
      input_tokens_details: { cached_tokens: 2 },
      output_tokens: 7,
      total_tokens: 18,
    }),
    counts,
  );
  assert.deepEqual(
    usageCounts({
      prompt_tokens: 11,
      prompt_tokens_details: { cached_tokens: 2 },
      completion_tokens: 7,
      total_tokens: 18,
    }),
    counts,
  );
  assert.equal(usageCounts({ total_tokens: 20 }).cachedInput, null);
});

const question =
  'Using only this private project, what review code and threshold did we agree in the other chat? Separately use the project Excel workbook to identify K052 and calculate it for each bank and the sector in Q3 2026. Cite the worksheet and inputs, and say which bank has the highest ratio. No web.';

test('Only explicit read-only project questions can use the smaller tool set', () => {
  assert.ok(projectLookupOnly(question));
  for (const q of [
    'Which bank leads?',
    'Find K052 in my project',
    ...[
      'Build a dashboard',
      'create a report',
      'put it in a deck',
      'use the browser',
      'compare with external data',
      'run @analyst',
      'export XLSX',
      'use /site',
      'translate it',
    ].map((s) => question + ' ' + s),
  ])
    assert.equal(projectLookupOnly(q), false, q);
  const tools = [{ function: { name: 'kb_read' } }, { function: { name: 'site_project' } }];
  assert.equal(lookupTools(tools), tools);
});

test('Current template projections match physical rows and preserve both input columns', async () => {
  const bytes = await workbook(pilot());
  const model = await importWorkbook(bytes);
  const facts = metricFacts(model, question);
  assert.ok(facts);
  assert.equal(facts.metrics[0].range, 'Metrics!A4:E4');
  assert.equal(facts.checks[0].range, 'Tests!A5:D5');
  assert.equal(facts.checks[0].expected, 4.8);
  assert.deepEqual(
    facts.rows.map((r) => r.slice(0, 4)),
    [
      ['Rows!A16:D16', 'Bank A', 8, 100],
      ['Rows!A17:D17', 'Bank B', 16, 400],
    ],
  );
  assert.equal(metricFacts(model, 'K052'), undefined);
  assert.equal(metricFacts(model, 'K052 Q2 2026 Q3 2026'), undefined);
  assert.equal(metricFacts(model, 'Unknown Q3 2026'), undefined);
  assert.equal(metricFacts({ ...model, rows: model.rows.slice(0, -1) }, question), undefined);
  assert.deepEqual(metricFacts(operations(), 'Delivery rate in Q3 2026')?.columns, [
    'range',
    'entity',
    'delivered',
    'scheduled',
    'evidence',
  ]);
  const results = await Promise.all([
    sheetRange(bytes, 'Metrics', 'A4:E4'),
    sheetRange(bytes, 'Rows', 'A16:C17'),
    sheetRange(bytes, 'Tests', 'A5:D5'),
  ]);
  for (const [i, row] of facts.rows.entries()) {
    const values = JSON.parse(String(results[1].values[i * 3 + 2].value));
    assert.deepEqual(row.slice(2, 4), [values.npl, values.loans]);
  }
  const compact = results.map(compactCells);
  for (const [i, r] of results.entries()) {
    assert.deepEqual(
      compact[i].values,
      r.values.map((c) => [c.address, c.type, c.value, c.formula ?? null]),
    );
  }
  const enc = get_encoding('o200k_base');
  try {
    const tokens = (o: unknown) => enc.encode(JSON.stringify(o)).length;
    assert.ok(tokens(compact) < tokens(results));
    console.log(
      'K052 worksheet JSON tokens',
      tokens(results),
      'to',
      tokens(compact),
      'direct facts',
      tokens(facts),
    );
  } finally {
    enc.free();
  }
});

test('Static autonomous tool benchmark keeps discovery, range reads, analysis and clarification', async () => {
  const tools = Object.values(AVAILABLE_TOOLS)
    .filter((t) => t.category === 'autonomous' && t.name !== 'function_api')
    .flatMap((t) => (t.definition ? [t.definition] : []));
  tools.push(REQUEST_CLARIFICATION_TOOL);
  const reduced = lookupTools(tools);
  for (const name of ['kb_read', 'kb_search', 'kb_summary', 'request_clarification', 'aggregate_data'])
    assert.ok(
      reduced.some((t) => t.function.name === name),
      name,
    );
  const enc = get_encoding('o200k_base');
  try {
    const tokens = (o: unknown) => enc.encode(JSON.stringify(o)).length;
    assert.ok(tokens(reduced) < tokens(tools));
    console.log(
      'Tool schema JSON tokens',
      tools.length,
      tokens(tools),
      'to',
      reduced.length,
      tokens(reduced),
    );
  } finally {
    enc.free();
  }
});
