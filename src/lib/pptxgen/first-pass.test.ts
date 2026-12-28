import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveFigures, type Figure } from './figures';
import { produce } from './produce';
import { preflight } from './preflight';
import { reviewDecision } from './decision';
import { applyReviewEdits, reviewResponse } from './review-edits';
import { failureInfo, saveReplay, readReplay } from './diagnostics';
import { validatePresentationArguments } from '../tools/pptx-gen';
import { decodeGeminiDeck } from '../llm/providers/gemini-schema';
import { openPackage } from '../projects/office';
import type { Story, Frame } from './storyboard';
import { randomBytes } from 'node:crypto';

function example(): Story {
  return {
    title: 'Test',
    figures: [
      { id: 'gross', unit: '£', value: 1120, operation: 'product', inputs: ['tickets', 'price'] },
      { id: 'face', unit: '£', value: 40 },
      { id: 'rate', unit: '%', value: 60 },
      { id: 'price', unit: '£', operation: 'percentOf', inputs: ['face', 'rate'] },
      { id: 'tickets', unit: 'seats', value: 28 },
      { id: 'fee', unit: '%', value: 3 },
      { id: 'card', unit: '£', operation: 'percentOf', inputs: ['gross', 'fee'] },
      { id: 'staff', unit: '£', value: 60 },
      { id: 'cost', unit: '£', operation: 'sum', inputs: ['card', 'staff'] },
      { id: 'net', unit: '£', operation: 'difference', inputs: ['gross', 'cost'] },
    ],
    slides: [
      {
        type: 'content',
        title: 'Illustrative',
        content: 'Net £{{fact:net}}',
        speakerNotes: 'Fees £{{fact:card}}',
      },
      {
        type: 'table',
        title: 'Illustrative revenue',
        tableData: { headers: ['Sales', 'Value'], rows: [['Gross', '£{{fact:gross}}']] },
      },
      {
        type: 'chart',
        title: 'Illustrative revenue chart',
        chartData: {
          chartType: 'bar',
          categories: ['Gross', 'Net'],
          series: [{ name: 'Amounts', values: [1120, 1026] }],
        },
        chartLinks: [
          { id: 'gross', point: 0, series: 0 },
          { id: 'net', point: 1, series: 0 },
        ],
      },
    ],
  };
}

test('calculated values propagate across narrative, native table, chart, workbook and notes before export', async () => {
  const input = example(),
    original = structuredClone(input);
  validatePresentationArguments(input);
  const decoded = decodeGeminiDeck({
    title: input.title,
    optionsJson: JSON.stringify({ figures: input.figures }),
    slidesJson: input.slides.map((s) => JSON.stringify(s)),
  });
  assert.deepEqual(decoded, input);
  const unsourced = await produce(input);
  assert.ok(unsourced.review.issues.includes('Check the source for slide 2.'));
  assert.equal(unsourced.review.passed, false);
  const out = await produce({ ...input, request: 'Use illustrative data for a fictional theatre.' });
  const slides = out.plan.pages;
  assert.equal(slides[0].content, 'Net £591.84');
  assert.match(out.review.correctedIssues!.join('\n'), /gross from 1120 to .*672/);
  assert.match(out.review.correctedIssues!.join('\n'), /chart value for net changed from 1026 to 591.84/);
  assert.equal(slides[0].speakerNotes, 'Fees £20.16');
  assert.equal(slides[1].tableData!.rows[0][1], '£672.00');
  assert.deepEqual(slides[2].chartData!.series[0].values, [672, 591.84]);
  assert.deepEqual(
    out.review.issues.filter((v) => !v.includes('Render service disabled')),
    [],
  );
  const zip = openPackage(out.buffer);
  assert.match(zip.readAsText('ppt/notesSlides/notesSlide1.xml'), /20\.16/);
  assert.deepEqual(input, original);
  input.figures!.find((f) => f.id === 'tickets')!.value = 30;
  const updated = resolveFigures(input);
  assert.deepEqual(updated.slides[2].chartData!.series[0].values, [720, 638.4]);
  assert.equal(updated.slides[0].speakerNotes, 'Fees £21.60');
});
test('guard formula dependencies, references, units, scenario and precision', () => {
  for (const mutation of [
    (rows: Figure[]) => rows.push(rows[0]),
    (rows: Figure[]) => (rows[0].inputs = ['gross', 'price']),
    (rows: Figure[]) => (rows[0].inputs = ['missing', 'price']),
    (rows: Figure[]) => (rows[1].period = 'tomorrow'),
    (rows: Figure[]) => (rows[1].scenario = 'other'),
    (rows: Figure[]) => (rows[1].unit = 'USD'),
    (rows: Figure[]) => (rows[0].decimals = 11),
    (rows: Figure[]) =>
      rows.push(
        { id: 'none', unit: 'seats', value: 0 },
        { id: 'r', unit: '%', operation: 'ratio', inputs: ['tickets', 'none'] },
      ),
  ]) {
    const input = example();
    mutation(input.figures!);
    assert.throws(() => resolveFigures(input), /figures/);
  }
  const input = example();
  input.slides[2].chartLinks![0].point = 1;
  assert.throws(() => resolveFigures(input), /chartLinks/);
  input.slides[0].content = '{{fact:missing}}';
  assert.throws(() => resolveFigures(input), /Unknown figure/);
});
test('unlinked price and inventory errors fail even without reviewer findings', () => {
  const pages: Frame[] = [
    { type: 'content', title: 'Price', content: 'Fixed price at 60% of £40.' },
    { type: 'content', title: 'Costs', content: '28 seats. Gross £1,120.' },
    {
      type: 'chart',
      title: 'Seats',
      chartData: {
        chartType: 'bar',
        categories: ['Empty', 'Returned', 'Filled'],
        series: [
          { name: 'Before', values: [18, 12, 0] },
          { name: 'After', values: [18, 0, 10] },
        ],
      },
    },
  ];
  const issues = () => reviewDecision({ title: 'Test', slides: pages }, pages).issues;
  assert.match(issues().join(' '), /Gross sales/);
  assert.match(issues().join(' '), /differ by 2/);
  pages[2].chartData!.series[1].values = [18, 2, 10];
  pages[1].content = '28 seats. Gross £672.';
  assert.deepEqual(issues(), []);
  pages[0].content = 'Illustrative price: fixed 60% of face value, e.g. £24 on a £40 seat';
  pages[1].content =
    'Card fees ~3% of re-sold value Illustrative £34 on £1,120 Net +£1,026 28 seats at £40 average face value';
  assert.match(issues().join(' '), /fee base/);
});
test('numeric table totals are checked without summing rates', () => {
  const pages: Frame[] = [
    {
      type: 'table',
      title: 'Trial',
      tableData: {
        headers: ['Show', 'Tickets', 'Rate'],
        rows: [
          ['A', '5', '10%'],
          ['B', '7', '20%'],
          ['Total', '13', '15%'],
        ],
      },
    },
  ];
  const issues = () => reviewDecision({ title: 'Test', slides: pages }, pages).issues;
  assert.match(issues().join(' '), /column 2/);
  pages[0].tableData!.rows[2][1] = '12';
  assert.deepEqual(issues(), []);
});
test('preflight uses a larger native table on the same page and keeps the source immutable', async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ['Show ' + (i + 1), String(i + 1)]);
  const s: Story = {
    title: 'Example',
    maxSlides: 1,
    slides: [{ type: 'table', title: 'Trial', tableData: { headers: ['Show', 'Count'], rows } }],
  };
  const result = preflight(s);
  assert.equal(s.slides[0].type, 'table');
  assert.equal(result.plan.pages.length, 1);
  const block = result.plan.pages[0].exhibit!.blocks[0];
  assert.ok(block.kind === 'table');
  assert.deepEqual(block.rows, rows);
  const out = await produce(s);
  assert.match(openPackage(out.buffer).readAsText('ppt/slides/slide1.xml'), /<a:tbl>/);
  assert.ok(out.review.repairs.some((v) => v.includes('full width')));
});
test('validated typography, native column alignment and chart labels survive serialization', async () => {
  const s = resolveFigures(example());
  const edit = reviewResponse.parse({
    checkedPages: [1, 2, 3],
    issues: [],
    edits: [
      { op: 'typography', slide: 1, align: 'center', size: 'compact' },
      { op: 'alignColumn', slide: 2, column: 1, align: 'right' },
      { op: 'labels', slide: 3 },
    ],
  });
  const revised = applyReviewEdits(s, edit.edits);
  const zip = openPackage((await produce(revised.story)).buffer);
  // A reviewer may resize the title, but centering a single page would move it.
  assert.deepEqual(revised.story.slides[0].reviewStyle?.heading, { align:'left', size:'compact' });
  const title = zip.readAsText('ppt/slides/slide1.xml').split('name="Headline"')[1].split('</p:sp>')[0];
  assert.match(title, /algn="l"/);
  assert.match(title, /sz="2300"/);
  const prior = applyReviewEdits({ ...s, legacyStyle:true }, edit.edits);
  const legacy = openPackage((await produce(prior.story)).buffer);
  assert.match(legacy.readAsText('ppt/slides/slide1.xml'), /algn="ctr"/);
  assert.match(zip.readAsText('ppt/slides/slide2.xml'), /algn="r"/);
  const chart = zip.getEntries().find((e) => /^ppt\/charts\/chart\d+\.xml$/.test(e.entryName))!;
  assert.match(zip.readAsText(chart.entryName), /showVal val="1"/);
  assert.throws(() => applyReviewEdits(s, [{ op: 'alignColumn', slide: 2, column: 8, align: 'right' }]));
});
test('diagnostics exclude authored content and encrypt replay with one-hour retention and scoped reads', async () => {
  const { title, slides, figures } = example();
  const args = { title, slides, figures };
  args.title = 'private project data';
  const scope = { threadId: 'a', organizationId: 7, requestId: 'test' };
  const details = { ...scope, request: 'private prompt', args, maxSlides: 10 };
  const summary = failureInfo(args, { stage: 'render', slide: 1 }, 'test');
  assert.doesNotMatch(JSON.stringify(summary), /private|Gross|£/);
  const data = new Map<string, string>();
  let ttl = 0;
  const store = {
    get: async (k: string) => data.get(k) ?? null,
    setEx: async (k: string, t: number, v: string) => {
      ttl = t;
      data.set(k, v);
    },
  };
  const prior = process.env.DATA_SOURCE_ENCRYPTION_KEY;
  try {
    delete process.env.DATA_SOURCE_ENCRYPTION_KEY;
    assert.equal(await saveReplay(details, store), 'no-key');
    assert.equal(data.size, 0);
    process.env.DATA_SOURCE_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    assert.equal(await saveReplay(details, store), 'saved');
    assert.equal(ttl, 3600);
    assert.doesNotMatch([...data.values()][0], /private|Gross|£/);
    assert.equal(await readReplay({ ...scope, threadId: 'b' }, store), undefined);
    assert.equal(await readReplay({ ...scope, organizationId: 9 }, store), undefined);
    assert.deepEqual(await readReplay(scope, store), details);
  } finally {
    if (prior === undefined) delete process.env.DATA_SOURCE_ENCRYPTION_KEY;
    else process.env.DATA_SOURCE_ENCRYPTION_KEY = prior;
  }
});

test('preflight fixes isolated derived stats before rendering and respects review-only mode', () => {
  const s: Story = {
    title: 'Illustrative results',
    slides: [
      {
        type: 'stats',
        title: 'Trial',
        stats: [{ label: 'Sold', value: '80%' }],
        claims: [
          {
            status: 'calculated',
            period: 'Trial',
            label: 'Sold',
            source: 'Trial data',
            unit: '%',
            value: 80,
            inputs: [3, 4],
            operation: 'ratio',
            decimals: 1,
          },
        ],
      },
    ],
  };
  assert.equal(preflight(s, true).plan.pages[0].stats![0].value, '75.0%');
  assert.equal(preflight(s, false).plan.pages[0].stats![0].value, '80%');
  s.slides[0].speakerNotes = '80% sold';
  assert.equal(preflight(s, true).plan.pages[0].stats![0].value, '80%');
});
test('a paginated table compares the grand total against every row', () => {
  const s: Story = {
    title: 'Trial',
    slides: [
      {
        type: 'table',
        title: 'Counts',
        tableData: {
          headers: ['Day', 'Count'],
          rows: [...Array.from({ length: 15 }, (_, i) => ['Day ' + i, '4']), ['Total', '60']],
        },
      },
    ],
  };
  const plan = preflight(s).plan;
  assert.ok(plan.pages.length > 1);
  assert.doesNotMatch(plan.issues.join(' '), /total in table/);
});

test('recover unique exhibit chart bindings without guessing or changing metadata', () => {
  const input = example();
  const chart = input.slides[2];
  const frame: Frame = {
    type: 'exhibit',
    title: chart.title,
    exhibit: {
      version: 1,
      blocks: [
        { kind: 'statement', text: 'Trial' },
        { kind: 'chart', ...chart.chartData! },
      ],
    },
    chartLinks: [...chart.chartLinks!, chart.chartLinks![1]],
  };
  input.slides[2] = frame;
  const repairs: string[] = [];
  assert.throws(() => resolveFigures(input), /chartLinks/);
  const out = resolveFigures(input, repairs);
  assert.deepEqual(
    out.slides[2].chartLinks?.map((l) => l.block),
    [1, 1],
  );
  assert.equal(frame.chartLinks![0].block, undefined);
  assert.ok(repairs.length);
  frame.exhibit!.blocks.push(frame.exhibit!.blocks[1]);
  input.slides[0].imagePrompt = '{{fact:net}}';
  assert.throws(
    () => resolveFigures(input, []),
    (e: any) => e.affected.join(',') === '1,3',
  );
});

test('unambiguous count and percentage repairs preserve numeric precision and reject unlike units', () => {
  const input: Story = {
    title: 'Trial',
    slides: [
      {
        type: 'title',
        title: '{{fact:total}} seats, {{fact:share}}%, {{fact:sold}} sold, £{{fact:income}}, {{fact:fixed}}',
      },
    ],
    figures: [
      { id: 'a', unit: 'seat', value: 1 },
      { id: 'b', unit: 'seats', value: 3 },
      { id: 'total', unit: 'seats', operation: 'sum', inputs: ['a', 'b'] },
      { id: 'share', unit: 'percent', operation: 'ratio', inputs: ['b', 'total'] },
      { id: 'sold', unit: 'seats', operation: 'percentOf', inputs: ['share', 'total'] },
      { id: 'price', unit: '£', value: 20 },
      { id: 'income', unit: '£', operation: 'product', inputs: ['price', 'sold'] },
      { id: 'fixed', unit: 'seats', operation: 'difference', inputs: ['total', 'b'], decimals: 2 },
    ],
  };
  assert.throws(() => resolveFigures(input), /figures/);
  const repairs: string[] = [];
  const result = resolveFigures(input, repairs);
  assert.equal(result.slides[0].title, '4 seats, 75%, 3 sold, £60.00, 1.00');
  assert.deepEqual(result.figures![4].inputs, ['total', 'share']);
  assert.deepEqual(input.figures![4].inputs, ['share', 'total']);
  assert.match(repairs.join(' '), /percentage/);
  for (const unit of ['tickets', 'USD', 'minutes']) {
    input.figures![0].unit = unit;
    assert.throws(() => resolveFigures(input, []), /Incompatible units/);
  }
});

test('reviewer layout and whole-count edits are scoped, bounded and atomic', () => {
  const input: Story = {
    title: 'Trial',
    slides: [
      {
        type: 'exhibit',
        title: '30.00 of 40.00 returned seats',
        speakerNotes: 'Source https://example.org/30.00 seats\n4.00 shows',
        exhibit: {
          version: 1,
          blocks: [
            { kind: 'statement', text: '30.00 seats at $20.00 each, 2.50 hours' },
            { kind: 'table', headers: ['Seats', 'Fee'], rows: [['30.00', '20.00']] },
            {
              kind: 'graph',
              nodes: ['a', 'b', 'c', 'd'].map((id) => ({ id, label: id })),
              edges: [
                { from: 'a', to: 'b' },
                { from: 'b', to: 'c' },
                { from: 'c', to: 'd' },
              ],
            },
          ],
        },
      },
    ],
  };
  const before = structuredClone(input);
  const edits = reviewResponse.parse({
    checkedPages: [1],
    issues: [{ kind: 'format', message: 'Fix', page: 1 }],
    edits: [
      { op: 'wholeCounts', slide: 1 },
      { op: 'hideIcons', slide: 1, block: 2 },
      { op: 'foldGraph', slide: 1, block: 2 },
      { op: 'compactStatement', slide: 1, block: 0 },
    ],
  }).edits;
  const out = applyReviewEdits(input, edits).story.slides[0];
  assert.deepEqual(out.reviewStyle, { hideIcons: [2], foldGraph: [2], compactText: [0] });
  assert.equal(out.title, '30 of 40 returned seats');
  assert.equal(out.speakerNotes, 'Source https://example.org/30.00 seats\n4 shows');
  assert.deepEqual(out.exhibit!.blocks[0], {
    kind: 'statement',
    text: '30 seats at $20.00 each, 2.50 hours',
  });
  assert.deepEqual(out.exhibit!.blocks[1], {
    kind: 'table',
    headers: ['Seats', 'Fee'],
    rows: [['30', '20.00']],
  });
  assert.throws(() => applyReviewEdits(input, [...edits, { op: 'foldGraph', slide: 1, block: 0 }]));
  assert.throws(() => applyReviewEdits(input, [{ op: 'hideIcons', slide: 1, block: 10 }]));
  assert.deepEqual(input, before);
});
