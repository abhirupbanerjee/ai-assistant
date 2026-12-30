import {
  architectureRows,
  benchmarkFor,
  benchmarks,
  viewPatterns,
  patternFor,
} from './architecture-patterns';
import { benchmarkGrades } from './research';
import { visualPass } from './certify';
import { architectureIssues } from '../pptxgen/architecture';
import { routeQuality } from '../pptxgen/routing';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { viewIds, analysisIds } from './views';
import { choose, resolve, starters } from './catalog';
import { example, specimen } from './examples';
import { authorBrief } from '../pptxgen/workspace';
import { layoutGuidance } from '../pptxgen/layout-guidance';
import { produce } from '../pptxgen/produce';
import { openPackage } from '../projects/office';

const ids = [...viewIds, ...analysisIds];
const templates = ids.map((id) => starters.find((d) => d.id === id)!);

test('architecture advice follows audience, scope and exclusions', () => {
  const full = authorBrief('Create a detailed technical solution architecture.');
  for (const id of viewIds) assert(full.includes(id), id);
  assert.doesNotMatch(full, /case service|registry|applicant/i);
  const exec = authorBrief('Prepare an executive solution architecture.');
  assert.deepEqual(
    viewIds.filter((id) => exec.includes(id)),
    ['solution-overview', 'solution-design'],
  );
  const data = authorBrief('Prepare a data architecture diagram.');
  assert.deepEqual(
    viewIds.filter((id) => data.includes(id)),
    ['data-architecture'],
  );
  assert(
    !layoutGuidance('Comprehensive solution architecture. Exclude deployment and security.').includes(
      'deployment-architecture',
    ),
  );
  assert.equal(layoutGuidance('Use my existing template for a solution architecture.'), '');
  assert.equal(layoutGuidance('Avoid the system context diagram.'), '');
  assert(!layoutGuidance('Explain the difference. No charts.').includes('explain-difference'));
  assert(layoutGuidance('Show the measure definition.').includes('measure-definition'));
});
test('compatible templates are selectable across families, with no specialist fallback on unrelated exhibits', () => {
  const titles = [
    'Solution overview',
    'System context',
    'Functional architecture',
    'Integration architecture',
    'Data lineage',
    'Deployment topology',
    'Security architecture',
    'Transaction flow',
    'Priority actions',
    'Metric definition',
    'Explain the gap',
    'Role interactions',
  ];
  for (const family of ['consulting', 'executive', 'proposal'] as const) {
    const slides = templates.map((d, i) => ({ ...example(d), title: titles[i] }));
    const pool = choose({ title: 'Example', slides }, starters, family)!;
    resolve(slides, pool);
    assert.deepEqual(
      slides.map((p) => p.design?.id),
      ids,
    );
    assert.equal(pool.pack.family, family);
    const other = example(templates[0]);
    other.title = 'Deployment architecture';
    resolve([other], pool);
    assert.notEqual(other.design?.id, 'deployment-architecture');
  }
});
test('all six compositions retain their hierarchy, controls and native endpoints', async () => {
  const story = specimen(templates);
  const result = await produce(story);
  const zip = openPackage(result.buffer);
  assert.equal(result.plan.pages.length, 12);
  for (const [i, f] of story.slides.entries()) {
    const xml = zip.readAsText('ppt/slides/slide' + (i + 1) + '.xml');
    const text = xml.replace(/<[^>]+>/g, '').replace(/\s+/g, '');
    assert(!xml.includes('<p:pic>'));
    const pattern = patternFor(ids[i]);
    if (pattern) {
      assert.equal(result.plan.pages[i].placement?.layout, 'architecture-' + pattern);
      const quality = routeQuality(result.plan.pages[i].diagram!.wires);
      assert.equal(quality.crossings + quality.ambiguous, 0, ids[i]);
      assert(f.description && f.exhibit?.callout);
      for (const required of [f.description, f.exhibit.callout])
        assert(text.includes(required.replace(/\s+/g, '')), required);
    }
    if (!i) {
      for (const label of [
        'Online applicants',
        'Shared application and access controls',
        'External registry',
        'Case database',
      ])
        assert(text.includes(label.replace(/\s+/g, '')), label);
      assert.match(f.speakerNotes!, /Security, privacy, governance and monitoring/);
    }
    for (const b of f.exhibit!.blocks) {
      if (b.kind === 'graph') {
        for (const tag of ['stCxn', 'endCxn'])
          assert.equal(xml.split('<a:' + tag + ' ').length - 1, b.edges.length, ids[i]);
        for (const edge of b.edges)
          if (edge.label) assert(text.includes(edge.label.replace(/\s+/g, '')), edge.label);
      }
      if (b.kind === 'chart') assert(xml.includes('<c:chart'));
      if (b.kind === 'table') assert(xml.includes('<a:tbl'));
    }
  }
});

test('architecture controls use a closed reference for every view and preserve scope', () => {
  assert.deepEqual(new Set(Object.values(viewPatterns)), new Set(Object.keys(benchmarks)));
  for (const id of viewIds) {
    const benchmark = benchmarkFor(id)!;
    assert(benchmark.rubric.includes(benchmarks[benchmark.key].check));
    assert(!benchmark.rubric.includes('permit'));
  }
  assert(!benchmarkFor('project-team'));
  assert.match(layoutGuidance('Create a solution architecture.'), /solution-overview/);
  assert.match(layoutGuidance('Show parallel data pipelines.'), /data-architecture/);
  assert.match(layoutGuidance('Show the shared service architecture.'), /service-architecture/);
  assert.match(layoutGuidance('Show an operational workflow.'), /integration-architecture/);
  assert(!layoutGuidance('Text only. Deployment topology.'));
});
test('parallel sources are independent complete paths, and malformed graphs retain normal checks', () => {
  const frame = example(templates[4]);
  const g = frame.exhibit!.blocks[0];
  assert(g.kind === 'graph');
  frame.design = templates[4];
  assert.deepEqual(
    architectureRows('pipelines', g)?.map((r) => r.length),
    [4, 4, 4],
  );
  assert.deepEqual(architectureIssues('Create an editable data architecture.', [frame]), []);
  g.edges.pop();
  assert.equal(architectureRows('pipelines', g), undefined);
  assert(architectureIssues('Create an editable data architecture.', [frame]).length);
});
test('a benchmark miss on either randomized side vetoes a candidate even with three wins', () => {
  const order = [true, false, true];
  const grades = order.map((a) => ({ winner: a ? 'A' : 'B', regression: false, meetsA: true, meetsB: true }));
  assert(visualPass(benchmarkGrades(grades, order, true)));
  for (let i = 0; i < 3; i++) {
    const fail = structuredClone(grades);
    fail[i][order[i] ? 'meetsA' : 'meetsB'] = false;
    assert(!visualPass(benchmarkGrades(fail, order, true)));
  }
  assert.throws(() =>
    benchmarkGrades(
      grades.map(({ winner, regression }) => ({ winner, regression })),
      order,
      true,
    ),
  );
});

test('a neutral workflow or an incompatible direction does not force an architecture pattern', async () => {
  const ordinary = example(templates[3]);
  ordinary.title = 'Next steps';
  resolve([ordinary], choose({ title: 'Workshop', slides: [ordinary] }, starters, 'consulting'));
  assert.equal(patternFor(ordinary.design?.id), undefined);
  const story = specimen([templates[1]]);
  const g = story.slides[0].exhibit!.blocks[0];
  assert(g.kind === 'graph');
  g.direction = 'right';
  const deck = await produce(story);
  assert(!deck.plan.pages[0].placement?.layout.startsWith('architecture-'));
});
