import assert from 'node:assert/strict';
import test from 'node:test';
import { DIAGRAM_TEMPLATES } from '../diagram-gen/templates';
import { openPackage, readSlides } from '../projects/office';
import { slideBounds } from './constraints';
import { critique } from './critic';
import { diagramChoice } from './diagram-choice';
import { plan } from './intent';
import { produce } from './produce';
import { baseFor, pageBudget, revisionLayout, verifyUntouched, type SavedPlan } from './revisions';
import { selectedPages } from './selection';
import { semanticReview } from './semantic-review';
import { storyboard, type Frame } from './storyboard';
import { deckResearch } from './turn';

process.env.ARTIFACT_PREVIEW_ENABLED = 'false';
const title = 'Service operations';
const end: Frame = { type: 'closing', title: 'Discussion' };
const label = {
  output: 1,
  revision: 'one',
  digest: 'digest',
  head: 'one',
  ordinal: 1,
  disposition: 'Draft',
  editable: true,
  series: 'series',
};
const services = ['Support', 'Intake', 'Review', 'Payments', 'Records', 'Appeals'];
const series = [
  { name: 'Current', values: [16, 21, 18, 32, 11, 19] },
  { name: 'Prior', values: [11, 24, 9, 13, 8, 3] },
];
const chart: Frame = {
  type: 'chart',
  title: 'Weekly requests',
  chartData: { chartType: 'bar', categories: services, series },
};
const steps = services.map((title, i) => ({ number: i + 1, title }));
const events = services.slice(0, 4).map((title, i) => ({ date: 'Q' + (i + 1), title }));
function saved(slides: Frame[], source: number[]): SavedPlan {
  const deck = { title, slides };
  return {
    deck,
    scenes: plan(deck, []),
    pages: source.map((n) => 's' + n),
    topics: [],
    issues: [],
    changed: [],
    protected: false,
  };
}

test('a partial edit keeps chart workbooks aligned and unrelated slide signatures stable', async () => {
  const data = saved([chart, end], [1, 1, 2]);
  const before = await produce({ ...data.deck, revisionPartCounts: [2, 1] });
  const base = baseFor(label, data, before.buffer, 'Edit slides #1–#2', []);
  const revised = { ...chart, title: 'Cases by service' };
  const slides = [revised, end];
  const r = await produce({ title, slides, ...revisionLayout(base, slides) });
  assert.deepEqual(
    r.plan.pages.flatMap((p) => p.chartData?.categories ?? []),
    services,
  );
  for (const [i, v] of series.entries())
    assert.deepEqual(
      r.plan.pages.flatMap((p) => p.chartData?.series[i].values ?? []),
      v.values,
    );
  assert.equal(
    openPackage(r.buffer)
      .getEntries()
      .filter((f) => f.entryName.endsWith('.xlsx')).length,
    2,
  );
  assert.deepEqual(
    (await critique(r.buffer, r.plan.pages)).issues.filter((s) => /chart|workbook/i.test(s)),
    [],
  );
  verifyUntouched(base, r.buffer, data.pages);
  const charts = openPackage(r.buffer)
    .getEntries()
    .filter((e) => /^ppt\/charts\/chart\d+\.xml$/.test(e.entryName));
  assert.equal(charts.length, 2);
  for (const part of charts) assert.match(part.getData().toString(), /<c:max val="35"\/><c:min val="0"\/>/);
  for (const chartType of ['pie', 'doughnut'] as const) {
    const share: Frame = { ...chart, chartData: { ...chart.chartData!, chartType, series: [series[0]] } };
    assert.equal(storyboard({ title, slides: [share] }).pages.length, 1);
    assert.throws(() => storyboard({ title, slides: [share], revisionPartCounts: [2] }), /exhibit used 2/);
    const block = { kind: 'chart' as const, ...share.chartData! };
    assert.throws(
      () =>
        storyboard({
          title,
          slides: [{ title, type: 'exhibit', exhibit: { version: 1, blocks: [block] } }],
          revisionPartCounts: [2],
        }),
      /exhibit used 2/,
    );
  }
});

test('a scoped edit leaves the original independent chart scales intact in older exports', async () => {
  const data = saved([chart, end], [1, 1, 2]);
  const original = await produce({
    ...data.deck,
    revisionPartCounts: [2, 1],
    legacyContinuations: new Set([1]),
  });
  const base = baseFor(label, data, original.buffer, 'Update the last slide.', []);
  const slides = [chart, { ...end, title: 'Next steps' }];
  const r = await produce({ title, slides, ...revisionLayout(base, slides) });
  verifyUntouched(base, r.buffer, data.pages);
});

test('review follows a real page link across a linear workflow and catches a misdirected link', async () => {
  const slides: Frame[] = [
    {
      type: 'process',
      title: 'Handling a request',
      processData: { steps },
      jump: { label: 'Restart', slide: 1 },
    },
  ];
  const story = { title, slides };
  const r = await produce(story);
  assert.equal(r.plan.pages.length, 2);
  assert.equal(r.plan.pages[0].jump, undefined);
  assert.equal(r.plan.pages[1].jump?.slide, 1);
  const check = (bytes: Buffer) =>
    semanticReview(bytes, readSlides(bytes, true), r.review, slides, plan(story, []), '');
  assert.deepEqual(check(r.buffer), []);
  const zip = openPackage(r.buffer),
    path = 'ppt/slides/_rels/slide1.xml.rels';
  zip.updateFile(
    path,
    Buffer.from(zip.readAsText(path).replace('Target="slide2.xml"', 'Target="slide1.xml"')),
  );
  const broken = zip.toBuffer();
  assert.match(check(broken).join(' '), /planned connection/);
  assert.match((await critique(broken, r.plan.pages)).issues.join(' '), /Broken navigation/);
});

test('shorter targets retain the existing page spans without synthetic rows or empty continuations', () => {
  const stats = services.slice(0, 3).map((label, i) => ({ label, value: String(i + 1) }));
  const items = services.slice(0, 4).map((title) => ({ title, icon: 'check', desc: 'Ready' }));
  const slides: Frame[] = [
    { type: 'timeline', title: 'Roadmap', timelineData: { events } },
    { type: 'process', title: 'Handoff', processData: { steps: steps.slice(0, 4) } },
    { type: 'stats', title: 'Results', stats },
    { type: 'icon-grid', title: 'Teams', iconGridData: { items } },
    { type: 'content', title: 'Summary', content: services.join('\n') },
  ];
  const { pages } = storyboard({ title, slides, revisionPartCounts: [2, 2, 2, 2, 2] });
  assert.deepEqual(
    pages.map((p) => p.sourceIndex),
    [0, 0, 1, 1, 2, 2, 3, 3, 4, 4],
  );
  assert.deepEqual(
    pages.flatMap((p) => p.timelineData?.events ?? []),
    events,
  );
  assert.deepEqual(
    pages.flatMap((p) => p.processData?.steps ?? []),
    steps.slice(0, 4),
  );
  assert.deepEqual(
    pages.flatMap((p) => p.stats ?? []),
    stats,
  );
  assert.deepEqual(
    pages.flatMap((p) => p.iconGridData?.items.map((i) => i.title) ?? []),
    items.map((i) => i.title),
  );
  assert.deepEqual(
    pages.slice(-2).flatMap((p) => p.content?.split('\n')),
    services,
  );
});

test('a whitespace-only body cannot silently drop a slide or pad an edited exhibit', () => {
  const blank: Frame = { type: 'content', title: 'Missing copy', content: '  \n  ' };
  assert.throws(() => storyboard({ title, slides: [blank, end] }), /Missing content/);
  assert.throws(
    () => storyboard({ title, slides: [{ ...blank, content: 'Only one point\n\n' }], revisionPartCounts: [2] }),
    /exhibit used 2/,
  );
});

test('KPI, team and skewed Kanban continuations retain all editable values, columns, owners and notes', async () => {
  const cards = Array.from({ length: 17 }, (_, i) => ({
    value: String(20 + i),
    label: 'Service ' + i,
    trend: 'up' as const,
    trendValue: '+3%',
  }));
  const members = Array.from({ length: 16 }, (_, i) => ({
    name: 'Member ' + i,
    role: 'Team lead',
    bio: 'Owns service intake and follow-up.',
  }));
  const columns = [
    { header: 'Queue', cards: Array.from({ length: 21 }, (_, i) => 'Request ' + i) },
    { header: 'Assigned', cards: ['Check payment', 'Notify owner'] },
    { header: 'Done', cards: [] },
  ];
  const slides: Frame[] = [
    { type: 'metric-cards', title: 'Requests', metricCardsData: { cards } },
    { type: 'team', title: 'Service leads', teamData: { members, columns: 3 } },
    {
      type: 'kanban',
      title: 'Work in progress',
      kanbanData: { columns },
      speakerNotes: 'Keep owner assignments.',
    },
  ];
  const r = await produce({ title, slides });
  const { pages } = r.plan;
  for (const s of slides)
    assert.ok(pages.filter((p) => p.type === s.type).length >= 2, pages.map((p) => p.type).join(' '));
  assert.deepEqual(
    pages.flatMap((p) => p.metricCardsData?.cards ?? []),
    cards,
  );
  assert.deepEqual(
    pages.flatMap((p) => p.teamData?.members ?? []),
    members,
  );
  const board = pages.filter((p) => p.type === 'kanban');
  for (const [i, c] of columns.entries()) {
    assert.deepEqual(
      board.flatMap((p) => p.kanbanData!.columns[i].cards),
      c.cards,
    );
    assert.ok(board.every((p) => p.kanbanData!.columns[i].header === c.header));
  }
  const zip = openPackage(r.buffer);
  for (const [i, p] of pages.entries()) {
    const xml = zip.readAsText('ppt/slides/slide' + (i + 1) + '.xml');
    assert.match(xml, /name="(?:Task |Name |Metric )/);
    if (p.type === 'kanban')
      assert.match(zip.readAsText('ppt/notesSlides/notesSlide' + (i + 1) + '.xml'), /Keep owner assignments/);
  }
  const path = 'ppt/slides/slide1.xml';
  zip.updateFile(path, Buffer.from(zip.readAsText(path).replace('Service 0', 'Wrong value')));
  assert.match(
    (await critique(zip.toBuffer(), pages)).issues.join(' '),
    /Missing or clipped content: Service 0/,
  );
});

test('mixed briefs convert supported business data and retain technical or explicitly supplied Mermaid', () => {
  const request = 'Use a mix of native PowerPoint diagrams and Mermaid.';
  const timeline = 'timeline\n' + services.map((s, i) => 'Month ' + (i + 1) + ' : ' + s).join('\n');
  const pie = 'pie\n"Closed" : 5\n"Open" : 3';
  const sequence = 'sequenceDiagram\nClient->>Server: Query';
  const choose = (mermaid: string, brief = request) =>
    diagramChoice({ type: 'mermaid', title, mermaid, mermaidMode: 'vector' }, brief);
  const slides = [timeline, pie, DIAGRAM_TEMPLATES.kanban.example, sequence].map((m) => choose(m));
  const { pages } = storyboard({ title, slides });
  assert.deepEqual(
    pages.map((p) => p.type),
    ['timeline', 'chart', 'kanban', 'mermaid'],
  );
  assert.deepEqual(
    pages[0].timelineData?.events.map((e) => e.title),
    services,
  );
  assert.equal(choose(pie, request + '\n' + pie).mermaidMode, 'vector');
  assert.equal(choose(timeline, 'Use only Mermaid.').mermaidMode, 'vector');
  assert.equal(choose(sequence, 'Use native PowerPoint shapes and Mermaid.').mermaidMode, 'vector');
  assert.throws(
    () => storyboard({ title, slides: [choose(sequence, 'Use native shapes only.')] }),
    /needs a vector/,
  );
  const tasks = Array.from({ length: 19 }, (_, i) => '    t' + i + '[Task ' + i + ']');
  const board = 'kanban\n  a[Open]\n' + tasks.join('\n') + '\n  b[Closed]\n    done[Delivered]';
  const native = storyboard({ title, slides: [choose(board, 'Use only native PowerPoint objects.')] });
  assert.ok(native.pages.length > 1);
  assert.deepEqual(
    native.pages.flatMap((p) => p.kanbanData?.columns[0].cards),
    tasks.map((_, i) => 'Task ' + i),
  );
});

test('protected pages exclude complete exhibits and cannot silently trigger a full-deck rewrite', () => {
  const data = saved([chart, end, { type: 'content', title: 'Wrap', content: 'Next steps' }], [1, 1, 2, 3]);
  const select = (task: string, comments: number[] = []) =>
    baseFor(label, data, Buffer.alloc(0), task, comments);
  assert.deepEqual(selectedPages('Update slides #2, #4–#6, and #8 to match slide 9.'), [2, 4, 5, 6, 8]);
  assert.deepEqual(select('Revise the presentation except slide 2.').indices, [1, 2]);
  assert.deepEqual(select('Revise the presentation except slide 2 and slide 4.').indices, [1]);
  assert.deepEqual(select('Edit the last slide. Keep the first slide unchanged.').indices, [2]);
  assert.throws(() => select('Update slide 1 but keep slide 2.'), /preserve/);
  assert.throws(() => select('Improve the presentation. Leave pages 1-4 unchanged.'), /protected/);
  assert.throws(() => select('Revise the deck except page 2.', [1]), /preserve/);
  assert.throws(() => select('Edit the deck except slide 8.'), /outside/);
});

test('whole-deck edits can reuse earlier page breaks when the old count is required', () => {
  for (const [request, max] of [
    ['Keep it to 12 slides', 12],
    ['Use at most 14 slides. Keep it to 8 minutes.', 14],
    ['max. 9 slides', 9],
    ['under 12 slides', 11],
    ['12 slides maximum', 12],
    ['fewer than 10 slides', 9],
  ] as const)
    assert.deepEqual(slideBounds(request), { min: 1, max, pinned: [] });
  const data = saved([chart, end], [1, 1, 2]);
  const base = baseFor(
    label,
    data,
    Buffer.alloc(0),
    'Revise the presentation. Do not change the number of slides.',
    [],
  );
  const { revisionPageCount } = pageBudget(base, base.task, 50);
  assert.equal(revisionPageCount, 3);
  assert.equal(pageBudget({ ...base, task: 'Keep the slide count at 12' }, '', 50).max, 12);
  const layout = revisionLayout(base, data.deck.slides);
  assert.equal(storyboard({ ...data.deck, ...layout, revisionPageCount }).pages.length, 3);
  assert.equal(storyboard({ ...data.deck, ...layout }).pages.length, 2);
});

test('a compact multi-slide correction binds by position, restores sources and prevents relabelled values', async () => {
  const table: Frame = {
    title: 'Owners',
    type: 'table',
    tableData: {
      headers: ['Team', 'Owner'],
      rows: [
        ['Support', 'Sam'],
        ['Intake', 'Lee'],
      ],
    },
  };
  const prior = { title, slides: [end, { ...chart, speakerNotes: 'Log extract' }, end, table] };
  const changed = [
    { ...table, layout: 'full' },
    { ...chart, layout: 'full' },
  ];
  const retry = async (slides: unknown[]) => {
    const turn = deckResearch();
    await turn.run('pptx_gen', JSON.stringify(prior), async () =>
      JSON.stringify({
        success: false,
        requestId: 'r',
        errorCode: 'SLIDE_LAYOUT',
        stage: 'plan',
        retryable: true,
        affected: [4, 2],
      }),
    );
    return JSON.parse(
      await turn.run('pptx_gen', JSON.stringify({ title: 'Drift', slides }), async (args) => args),
    );
  };
  assert.deepEqual(await retry(changed), {
    title,
    slides: [end, { ...changed[1], speakerNotes: 'Log extract' }, end, changed[0]],
  });
  assert.equal((await retry(changed.slice().reverse())).errorCode, 'REPAIR_REJECTED');
  assert.equal(
    (
      await retry([
        { ...changed[0], tableData: { ...table.tableData, rows: [['Support', 'Sam']] } },
        changed[1],
      ])
    ).errorCode,
    'REPAIR_REJECTED',
  );
  assert.equal(
    (
      await retry([
        changed[0],
        { ...changed[1], chartData: { ...chart.chartData, categories: services.slice().reverse() } },
      ])
    ).errorCode,
    'REPAIR_REJECTED',
  );
});
