import { rankingEdges } from './graph-layout';
import { crossingCount } from './routing';
import { presentationFeatures } from './features';
import test from 'node:test';
import assert from 'node:assert/strict';
import { openPackage, readWorkbook } from '../projects/office';
import { produce } from './produce';
import { critique } from './critic';
import { structuredSection } from './markdown';
import { releasable } from './policy';
import { exhibitSchema, toolSchema, type Block, type Evidence } from './planning';
import { geometry, concept } from './symbols';
import { icons } from './icons';
import { storyboard, type Frame, type Story } from './storyboard';
function page(...blocks: Block[]): Frame {
  return { title: 'Weekly dispatch', type: 'exhibit', exhibit: { version: 1, blocks } };
}
const chart: Block = {
  kind: 'chart',
  chartType: 'bar',
  categories: ['Early', 'Late'],
  series: [{ name: 'Orders', values: [0, 4] }],
};
const table: Block = { kind: 'table', headers: ['Area', 'Count'], rows: [['West', '4']] };
const graph: Block = {
  kind: 'graph',
  nodes: [
    { id: 'a', label: 'File', icon: 'source' },
    { id: 'b', label: 'Archive', icon: 'data' },
  ],
  edges: [{ from: 'a', to: 'b' }],
};
const story = (...slides: Frame[]): Story => ({ title: 'Dispatch', slides });
async function generate(...slides: Frame[]) {
  const enabled = process.env.ARTIFACT_PREVIEW_ENABLED;
  try {
    process.env.ARTIFACT_PREVIEW_ENABLED = 'false';
    const result = await produce(story(...slides));
    assert.equal(result.review.verified, 'draft');
    assert.deepEqual((await critique(result.buffer, result.plan.pages)).issues, []);
    return result;
  } finally {
    if (enabled === undefined) delete process.env.ARTIFACT_PREVIEW_ENABLED;
    else process.env.ARTIFACT_PREVIEW_ENABLED = enabled;
  }
}
test('bounded semantic schema rejects drawing commands, private URLs, broken edges and unknown symbols', () => {
  assert.ok(JSON.stringify(toolSchema(exhibitSchema)).includes('graph'));
  for (const bad of [
    { ...graph, x: 1 },
    { ...graph, nodes: [{ id: 'a', label: '1', icon: '<svg>' }, graph.nodes[1]] },
    { ...graph, edges: [{ from: 'a', to: 'missing' }] },
    { ...graph, title: 'https://preview--private' },
  ]) {
    assert.throws(() => storyboard(story(page(bad as Block))));
  }
  assert.equal(concept('Validate'), 'verify');
  assert.equal(concept('Unclassified'), undefined);
  for (const k of Object.keys(icons) as (keyof typeof icons)[])
    for (const size of [0.18, 0.4, 0.85]) assert.ok(geometry(k, size).length > 1);
});
test('preserves semantic Markdown types without guessing a workflow from bullet points', () => {
  assert.equal(
    structuredSection('Lab', ['|Day|Mass|', '|---|---|', '|Tue|10|'])?.exhibit?.blocks[0].kind,
    'table',
  );
  assert.equal(structuredSection('Lab', ['- Tools', '- Parts'])?.exhibit?.blocks[0].kind, 'list');
  assert.equal(structuredSection('Lab', ['1. Wash', '2. Dry'])?.exhibit?.blocks[0].kind, 'steps');
  assert.equal(structuredSection('Lab', ['1. Note', '- Other']), undefined);
});
test('evidence must resolve, agree on context and appear in its assigned region', () => {
  const base: Evidence = {
    id: 'ordered',
    entity: 'Dispatch',
    period: 'April',
    source: 'Ledger',
    revision: 'v3',
    unit: 'items',
    scenario: 'baseline',
    locator: 'B2',
    status: 'observed',
    value: 120,
    display: '120',
  };
  const input = {
    ...story(page({ kind: 'statement', refs: ['gap'], text: '20 outstanding items' })),
    evidenceMap: [
      base,
      { ...base, id: 'sent', value: 100, display: '100' },
      {
        ...base,
        id: 'gap',
        operation: 'difference' as const,
        inputs: ['ordered', 'sent'],
        value: 20,
        display: '20',
        status: 'calculated' as const,
      },
    ],
  };
  assert.match(storyboard(input).pages[0].speakerNotes!, /Ledger · v3/);
  input.evidenceMap[1].period = 'March';
  assert.throws(() => storyboard(input), /incomparable/);
  input.evidenceMap[1].period = 'April';
  input.evidenceMap[2].display = '30';
  assert.throws(() => storyboard(input), /disagrees/);
  input.evidenceMap[2].display = '20';
  input.slides[0] = page({ kind: 'statement', refs: ['gap'], text: '120 outstanding items' });
  assert.throws(() => storyboard(input), /visible evidence/);
});
test('editable charts retain zero, check each active workbook and reject an unrelated replacement', async () => {
  const r = await generate(
    page(chart, { ...chart, series: [{ name: 'Other', values: [3, 7] }] }),
    page(table, table),
  );
  const zip = openPackage(r.buffer);
  const books = zip.getEntries().filter((e) => e.entryName.endsWith('.xlsx'));
  assert.equal(books.length, 2);
  assert.match((await readWorkbook(books[0].getData()))[0].text, /Early\t0/);
  zip.addFile('ppt/embeddings/stale.xlsx', books[1].getData());
  zip.updateFile(books[1].entryName, books[0].getData());
  assert.match((await critique(zip.toBuffer(), r.plan.pages)).issues.join(' '), /Embedded workbook data/);
  assert.equal(r.review.manifest![1].objects.filter((o) => o.kind === 'table').length, 2);
});
test('comparison charts keep eight editable series, while invalid values and multi-series pies still fail', async () => {
  const series = Array.from({length: 8}, (_, i) => ({name: 'Fuel ' + i, values: [i, i + 10]}));
  const data = {chartType: 'line' as const, categories: ['2015', '2025'], series};
  const standalone: Frame = {type: 'chart', title: 'By fuel', chartData: data};
  const r = await generate(standalone, page({kind: 'chart', ...data}));
  const zip = openPackage(r.buffer);
  const workbooks = zip.getEntries().filter(e => e.entryName.endsWith('.xlsx'));
  assert.equal(workbooks.length, 2);
  for (const book of workbooks) {
    const sheet = (await readWorkbook(book.getData()))[0].text;
    for (const s of series) assert.ok(sheet.includes(s.name));
    assert.match(sheet, /2025\t10\t11\t12\t13\t14\t15\t16\t17/);
  }
  for (const chartType of ['pie', 'doughnut'] as const) {
    assert.throws(() => storyboard(story({...standalone, chartData: {...data, chartType}})), /one series/);
    assert.throws(() => storyboard(story(page({kind: 'chart', ...data, chartType}))), /one series/);
  }
  assert.throws(() => storyboard(story({...standalone, chartData: {...data, categories: ['2015']}})), /finite/);
});

test('a small comparison table and two layer bands use bounded heights and keep their values', async () => {
  const r = await generate(
    page(chart, {kind: 'table', headers: ['Gap', '2015', '2025'], rows: [
      ['Residential', '5.74 ¢/kWh (83.1%)', '8.72 ¢/kWh (102.5%)'],
      ['Commercial', '3.73 ¢/kWh (54.0%)', '4.86 ¢/kWh (57.1%)'],
    ]}),
    page({kind: 'layers', rows: [
      {label: 'Original units', items: ['Unit 1', 'Unit 2']},
      {label: 'Expansion units', items: ['Unit 3', 'Unit 4']},
    ]}),
  );
  const xml = openPackage(r.buffer).readAsText('ppt/slides/slide1.xml');
  const heights = Array.from(xml.matchAll(/<a:tr h="(\d+)"/g), m => Number(m[1])/914400);
  assert.equal(heights.length, 3);
  assert.ok(heights.every(h => h > 0 && h < 1.4));
  assert.match(xml, /102.5%/);
  const groups = [...r.plan.pages[1].diagram!.groups.values()];
  assert.equal(groups.length, 2);
  assert.ok(groups[0].h <= 1.25 && groups[0].y + groups[0].h < groups[1].y);
  assert.ok(groups[1].y + groups[1].h < 6.82);
});

test('independent diagrams may reuse source IDs and display labels, but not endpoint IDs', async () => {
  const r = await generate(page(graph, graph));
  const zip = openPackage(r.buffer),
    path = 'ppt/slides/slide1.xml',
    xml = zip.readAsText(path);
  assert.equal(xml.match(/<p:cxnSp>/g)?.length, 2);
  assert.equal(xml.match(/<a:custGeom>/g)?.length, 4);
  zip.updateFile(path, Buffer.from(xml.replace(/<a:stCxn id="\d+"/, '<a:stCxn id="999"')));
  assert.match((await critique(zip.toBuffer(), r.plan.pages)).issues.join(' '), /Detached/);
});
test('rejects inactive content and changed item destinations', async () => {
  const r = await generate(page({ kind: 'list', items: [{ label: 'Schedule', slide: 2 }] }), page(table));
  const zip = openPackage(r.buffer),
    p = 'ppt/slides/_rels/slide1.xml.rels';
  zip.updateFile(p, Buffer.from(zip.readAsText(p).replace('Target="slide2.xml"', 'Target="slide1.xml"')));
  zip.addFile('ppt/slides/slide3.xml', zip.readFile('ppt/slides/slide2.xml')!);
  const issues = (await critique(zip.toBuffer(), r.plan.pages)).issues.join(' ');
  assert.match(issues, /Inactive/);
  assert.match(issues, /Broken navigation/);
});
test('native charts paginate without losing values, headers, links or count constraints', () => {
  const categories = Array.from({ length: 21 }, (_, j) => 'Day ' + j);
  const input = story(
    page({ ...chart, categories, series: [{ name: 'Count', values: categories.map((_, j) => j) }] }),
    page(table),
  );
  const { pages } = storyboard(input);
  assert.equal(pages.length, 4);
  assert.ok(pages.slice(0, 3).every((p) => p.exhibit!.blocks[0].kind === 'chart'));
  assert.throws(() => storyboard({ ...input, maxSlides: 2 }), /pagination/);
});
test('technical checks never grant missing independent review or accept a stale digest', async () => {
  const { review } = await generate(page(table));
  assert.equal(releasable(review, review.digest), false);
  review.issues = [];
  review.passed = true;
  review.verified = 'render';
  review.checks!.layout = 'passed';
  review.checks!.render = 'passed';
  assert.equal(releasable(review, review.digest), true);
  assert.equal(releasable(review, 'stale'), false);
  review.brief = { purpose: 'training', audience: 'Operators', decision: 'Practice', reviewRequired: true };
  assert.equal(releasable(review, review.digest), false);
});
test('nonlinear decision graph attaches both outcomes and can be cancelled', async () => {
  const flow: Block = {
    kind: 'graph',
    nodes: [
      { id: 'a', label: 'Review', icon: 'view', role: 'decision' },
      { id: 'b', label: 'Publish' },
      { id: 'c', label: 'Revise' },
    ],
    edges: [
      { from: 'a', to: 'b', label: 'Ready' },
      { from: 'a', to: 'c', label: 'Changes' },
    ],
  };
  const r = await generate(page(flow));
  assert.equal(r.review.manifest![0].objects.filter((o) => o.kind === 'connector').length, 2);
  const c = new AbortController();
  c.abort();
  await assert.rejects(() => produce(story(page(flow)), { signal: c.signal }), /abort/i);
});
test('preserves legacy chart intent and selects a measured alternative when the preferred layout is too narrow', async () => {
  const split: Frame = {
    title: 'Shipment',
    type: 'chart',
    chartData: chart,
    layout: 'split-right',
    description: 'Check receipts',
  };
  const mixed = page(chart, { kind: 'statement', text: 'Confirm the next delivery.' });
  mixed.exhibit!.layout = 'columns';
  mixed.exhibit!.weights = [1, 4];
  const r = await generate(split, mixed);
  assert.equal(r.plan.pages[0].exhibit?.blocks[1].kind, 'chart');
  assert.equal(r.plan.pages[1].placement?.layout, 'stack');
  assert.ok(r.plan.pages[1].placement?.rejected.length);
});
test('an explicit process symbol stays native on a legacy slide', async () => {
  const result = await generate({
    title: 'Application',
    type: 'process',
    processData: {
      steps: [
        { title: 'Collect', number: 1, icon: 'source' },
        { title: 'Confirm', number: 2, icon: 'verify' },
      ],
    },
  });
  assert.equal(result.review.manifest![0].objects.filter((o) => o.kind === 'freeform').length, 2);
});
test('server rollback controls respect dependencies and keep draft checks independent', async () => {
  const off = presentationFeatures({ PRESENTATION_EXHIBITS: 'false' });
  assert.equal(off.graphs, false);
  assert.equal(off.icons, false);
  assert.equal(off.render, true);
  assert.throws(
    () => presentationFeatures({ PRESENTATION_REGIONS: 'false', PRESENTATION_GRAPHS: 'true' }),
    /requires/,
  );
  assert.throws(() => presentationFeatures({ PRESENTATION_RENDER_REVIEW: 'maybe' }), /true or false/);
});

test('ordinary tables keep unique object IDs, notes and navigation without any diagram', async () => {
  const slides = [3, 5].map((count, index): Frame => ({
    type: 'table',
    title: 'Stock by location',
    description: 'Count each item once.',
    speakerNotes: 'Check inventory.',
    jump: { label: 'Other locations', slide: index === 0 ? 2 : 1 },
    tableData: {
      headers: ['Location', 'Stock'],
      rows: Array.from({ length: count }, (_, i) => ['Location ' + i, String(i)]),
    },
  }));
  const result = await generate(...slides);
  const zip = openPackage(result.buffer);
  for (const i of [1, 2]) {
    const path = 'ppt/slides/slide' + i + '.xml';
    const xml = zip.readAsText(path);
    const ids = [...xml.matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g)].map((m) => m[1]);
    assert.ok(ids.length > 5);
    assert.equal(new Set(ids).size, ids.length);
    assert.match(xml, /<a:tbl>/);
    assert.match(xml, /hlinksldjump/);
    assert.match(zip.readAsText('ppt/notesSlides/notesSlide' + i + '.xml'), /Check inventory/);
    assert.ok(zip.readAsText('ppt/slides/_rels/slide' + i + '.xml.rels').includes('Target="slide' + (3 - i) + '.xml"'));
  }
  const path = 'ppt/slides/slide2.xml';
  const broken = zip.readAsText(path).replace(/<p:cNvPr id="\d+" name="Evidence table"/, '<p:cNvPr id="1" name="Evidence table"');
  zip.updateFile(path, Buffer.from(broken));
  const review = await critique(zip.toBuffer(), result.plan.pages);
  assert.ok(review.issues.some((v) => /Slide 2 .*duplicate shape ID/.test(v)));
});

test('verb phrases for issuing a document do not suggest a warning icon', () => {
  assert.equal(concept('Issue new certificate'), undefined);
  assert.equal(concept('Report an issue'), 'alert');
});

test('MiniMax and DeepSeek may reference later rows but cycles, missing inputs and incompatible units fail closed', () => {
  const row: Evidence = {id:'returns',entity:'Venue',period:'Trial',source:'Illustrative',revision:'v1',
    unit:'seats',scenario:'trial',locator:'B2',status:'illustrative',value:40,display:'40'};
  const rate: Evidence = {...row,id:'rate',status:'calculated',unit:'ratio',value:0.75,display:'75%',
    inputs:['scans','returns'],operation:'ratio'};
  const scans: Evidence = {...row,id:'scans',value:30,display:'30'};
  const input = {...story(page({kind:'statement',refs:['rate'],text:'75% used'})),evidenceMap:[rate,scans,row]};
  assert.match(storyboard(input).pages[0].speakerNotes!,/Illustrative/);
  scans.unit='people';
  assert.throws(()=>storyboard(input),/evidenceMap\[0\].*incomparable/);
  scans.unit='seats';
  rate.inputs=['rate','returns'];
  assert.throws(()=>storyboard(input),/Circular/);
  rate.inputs=['secret','returns'];
  assert.throws(()=>storyboard(input),/Missing evidence for inputs\[0\]/);
  rate.inputs=['scans','returns'];
  input.slides[0]=page({kind:'statement',refs:['rate'],text:'175% used'});
  assert.throws(()=>storyboard(input),/refs\[0\].*visible evidence.*evidenceMap\[0\]/);
});

test('GLM gets one repair covering all slides with missing visible values', () => {
  const row: Evidence = {id:'returns',entity:'Venue',period:'Trial',source:'Illustrative',revision:'v1',
    unit:'seats',scenario:'trial',locator:'B2',status:'illustrative',value:40,display:'40'};
  const bad = page({kind:'statement',refs:['returns'],text:'140 seats'});
  const input = {...story(bad,page(table),bad),evidenceMap:[row]};
  assert.throws(()=>storyboard(input),{affected:[1,3],message:/visible evidence.*slide 3/});
});

test('cyclic workflow keeps its entry and every editable return connector', async () => {
  const flow: Block = {
    kind: 'graph',
    direction: 'right',
    nodes: [
      { id: 'entry', label: 'Return', role: 'input' },
      { id: 'offer', label: 'Offer' },
      { id: 'check', label: 'Accepted?' },
      { id: 'end', label: 'Issue ticket' },
    ],
    edges: [
      { from: 'entry', to: 'offer' },
      { from: 'offer', to: 'check' },
      { from: 'check', to: 'end' },
      { from: 'check', to: 'offer' },
    ],
  };
  assert.deepEqual(rankingEdges(flow), flow.edges.slice(0, 3));
  const r = await generate(page(flow));
  const wires = r.plan.pages[0].diagram!.wires;
  assert.equal(wires.length, 4);
  assert.equal(r.review.manifest![0].objects.filter((o) => o.kind === 'connector').length, 4);
  assert.ok(wires[0].points[0].x < wires[0].points.at(-1)!.x);
  assert.equal(concept('Close as unclaimed'), undefined);
  assert.equal(concept('Issue ticket'), undefined);
  const horizontal = {
    ...wires[0],
    points: [
      { x: 0, y: 1 },
      { x: 2, y: 1 },
    ],
  };
  const vertical = {
    ...wires[1],
    points: [
      { x: 1, y: 0 },
      { x: 1, y: 2 },
    ],
  };
  assert.equal(crossingCount([horizontal, vertical]), 1);
  assert.equal(
    crossingCount([
      horizontal,
      {
        ...vertical,
        points: [
          { x: 2, y: 1 },
          { x: 2, y: 2 },
        ],
      },
    ]),
    0,
  );
});

test('two-way decision can return above the main path without crossing either exit', async () => {
  const r = await generate(page({
    kind: 'graph',
    nodes: [
      { id: 'a', label: 'Return seat', role: 'input' },
      { id: 'b', label: 'Offer seat' },
      { id: 'c', label: 'Payment received?', role: 'decision' },
      { id: 'd', label: 'Issue ticket' },
      { id: 'e', label: 'Close unclaimed' },
    ],
    edges: [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
      { from: 'c', to: 'd', label: 'Yes' },
      { from: 'c', to: 'b', label: 'Retry' },
      { from: 'c', to: 'e', label: 'Stop' },
    ],
  }));
  const wires = r.plan.pages[0].diagram!.wires;
  assert.equal(wires.length, 5);
  assert.equal(crossingCount(wires), 0);
});
