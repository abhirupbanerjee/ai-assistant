import { test } from 'node:test';
import assert from 'node:assert/strict';
import { operations } from './pilot';
import { impact } from './model';
import { metricFacts } from './grounding';
import { affectedAliases, designTerms } from './catalogue';
import { lookup, type Term } from './definitions';
import { slideBounds } from '../pptxgen/constraints';
import { splitPages } from './indexer';
import { sourceManifest } from './provenance';
import type { References } from './context';

test('a period is optional for a definition and mandatory for a calculated answer', () => {
  const s = operations();
  const candidate = designTerms(s, 2)[0];
  const approved: Term = {
    ...candidate,
    term: 'metric',
    version: 3,
    filename: 'Operations.xlsx',
    digest: 'a',
    source: 'id',
    source_revision: 4,
    state: 'approved',
    disputed: false,
    stale: false,
  };
  assert.ok(lookup([approved], 'Define ' + approved.alias + '?')[0].rule);
  assert.ok(lookup([approved], approved.body.name)[0].rule);
  assert.deepEqual(lookup([approved], approved.alias + '0'), []);
  assert.equal(lookup([{ ...approved, disputed: true }], approved.alias)[0].rule, undefined);
  assert.equal(lookup([{ ...approved, stale: true }], approved.alias)[0].rule, undefined);
  assert.equal(metricFacts(s, approved.alias), undefined);
  const definitions = lookup([approved], approved.alias);
  const manifest = sourceManifest({
    projectOwner: 1,
    threadId: 'thread',
    projectEvidence: {
      project: { id: 'project', version: 7 },
      evidence: [],
      prior: [],
      definitions,
    } as unknown as References,
  });
  assert.equal(manifest?.definitions?.[0].version, 3);
  assert.ok(!JSON.stringify(manifest).includes(approved.body.rule));
});

test('lineage follows origin and grain changes and reports old and new views', () => {
  const s = operations();
  for (const edit of [
    (v: typeof s) => (v.datasets[0].grain += ' update'),
    (v: typeof s) => (v.sources[0].origin += ' correction'),
  ]) {
    const next = structuredClone(s);
    edit(next);
    assert.ok(impact(s, next).metrics.includes(s.metrics[0].id));
  }
  const next = structuredClone(s);
  next.metrics[0].view = 'Revised view';
  const report = impact(s, next);
  assert.ok(report.views.includes(s.metrics[0].view) && report.views.includes('Revised view'));
  const c = designTerms(s, 1)[0];
  assert.deepEqual(
    [
      ...affectedAliases(
        [
          { ...c, alias: 'VIEW', body: { ...c.body, inputs: ['METRIC'] } },
          { ...c, alias: 'METRIC', body: { ...c.body, inputs: ['FIELD', 'VIEW'] } },
        ],
        ['FIELD'],
      ),
    ],
    ['FIELD', 'METRIC', 'VIEW'],
  );
});

test('presentation retries use the most recent number with descriptive wording', () => {
  assert.deepEqual(slideBounds('8 to 10 architecture slides'), { min: 8, max: 10, pinned: [] });
  assert.deepEqual(slideBounds('8 to 10 architecture slides\nRetry using 9 concise slides'), {
    min: 9,
    max: 9,
    pinned: [],
  });
  assert.deepEqual(slideBounds('9 concise slides\nUse 8–10 architecture slides'), {
    min: 8,
    max: 10,
    pinned: [],
  });
  const regional = 'For 9 regional divisions, prepare slides';
  assert.deepEqual(slideBounds(regional), slideBounds('Prepare slides'));
  assert.equal(slideBounds(regional, 50).max, 50);
});
test('only proven empty pages are excluded from missing coverage', () => {
  assert.equal(splitPages([{ pageNumber: 1, text: '', blank: true }]).partial, false);
  assert.equal(splitPages([{ pageNumber: 1, text: '' }]).partial, true);
});

test('shared reporting obligations do not make unrelated KPIs depend on each other', () => {
  const { body } = designTerms(operations(), 1)[0];
  const rows = [
    { alias: 'IN03', body: { ...body, columns: { 'Proposed KPI': 'K01, K05' }, inputs: ['S04', 'K01', 'K05'] } },
    { alias: 'K01', body: { ...body, inputs: ['IN03'] } },
    { alias: 'K05', body: { ...body, inputs: ['IN03'] } },
    { alias: 'VIEW', body: { ...body, inputs: ['K01'] } },
  ];
  assert.deepEqual([...affectedAliases(rows, ['K01'])], ['K01', 'VIEW']);
  assert.deepEqual([...affectedAliases(rows, ['S04'])], ['S04', 'IN03', 'K01', 'K05', 'VIEW']);
});
