import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { openPackage } from '../projects/office';
import { produce } from './produce';
import { critique } from './critic';
import { diagramConcerns } from './editorial';
import { storyboard, type Frame } from './storyboard';
import type { ProcessSlideData } from '@/types/pptx-gen';
import { connectorGeometry } from './routing';

const lanes = ['Requester', 'Manager', 'IT support'];
const steps = ['Submit form', 'Review request', 'Grant access', 'Check access'].map((title, i) => ({
  title,
  number: i + 1,
  lane: lanes[[0, 1, 2, 0][i]],
  kind: i === 1 ? ('decision' as const) : ('task' as const),
}));
const edges = [
  { from: 1, to: 2 },
  { from: 2, to: 1, label: 'Revise' },
  { from: 2, to: 3, label: 'Approved' },
  { from: 3, to: 4 },
];
const swimlane: Frame = {
  type: 'swimlane',
  title: 'Access approval workflow',
  swimlaneData: { lanes, steps, edges },
};
const plan = (...slides: Frame[]) => storyboard({ title: 'Service desk', slides });
const processSlide = (processData: ProcessSlideData): Frame => ({
  type: 'process',
  title: 'Workflow',
  processData,
});
const simple = steps.map(({ number, title }) => ({ number, title }));
const path = 'ppt/slides/slide1.xml';
async function sample(slide: Frame) {
  const previous = process.env.ARTIFACT_PREVIEW_ENABLED;
  try {
    process.env.ARTIFACT_PREVIEW_ENABLED = 'false';
    const { buffer, plan } = await produce({ title: 'Service desk', slides: [slide] });
    const original = await critique(buffer, plan.pages);
    assert.deepEqual(original.issues, []);
    return { buffer, pages: plan.pages };
  } finally {
    if (previous === undefined) delete process.env.ARTIFACT_PREVIEW_ENABLED;
    else process.env.ARTIFACT_PREVIEW_ENABLED = previous;
  }
}
const all = (e: Document | Element, tag: string) => Array.from(e.getElementsByTagName(tag));
function named(doc: Document, name: string) {
  return all(doc, 'p:cNvPr').find((e) => e.getAttribute('name') === name)!.parentNode!.parentNode as Element;
}
function change(bytes: Buffer, mutate: (d: Document) => void) {
  const zip = openPackage(bytes),
    doc = new DOMParser().parseFromString(zip.readAsText(path), 'application/xml');
  mutate(doc);
  zip.updateFile(path, Buffer.from(new XMLSerializer().serializeToString(doc)));
  return zip.toBuffer();
}

test('the critic rejects damaged exported swimlane objects', async (t) => {
  const { buffer, pages } = await sample(swimlane);
  const cases: [string, (doc: Document) => void, RegExp][] = [
    [
      'missing return',
      (d) => {
        const w = named(d, 'Edge 2 to 1');
        w.parentNode!.removeChild(w);
      },
      /Missing branch/,
    ],
    [
      'redirected branch with unchanged count',
      (d) =>
        all(named(d, 'Edge 2 to 1'), 'a:endCxn')[0].setAttribute(
          'id',
          all(named(d, 'Step 3'), 'p:cNvPr')[0].getAttribute('id')!,
        ),
      /misdirected/,
    ],
    [
      'wrong branch label',
      (d) => {
        all(named(d, 'Edge 2 to 1 label'), 'a:t')[0].textContent = 'Approved';
      },
      /Changed text/,
    ],
    [
      'wrong owner',
      (d) => {
        all(named(d, 'Lane 2 owner'), 'a:t')[0].textContent = 'Requester';
      },
      /Changed text/,
    ],
    [
      'moved into another lane',
      (d) =>
        all(named(d, 'Step 2'), 'a:off')[0].setAttribute(
          'y',
          all(named(d, 'Step 1'), 'a:off')[0].getAttribute('y')!,
        ),
      /wrong lane/,
    ],
    [
      'group transform spill',
      (d) => all(named(d, 'Step 2'), 'a:ext')[0].setAttribute('cx', '20000000'),
      /incorrect layout/,
    ],
    [
      'off-page title',
      (d) => all(named(d, 'Step 3 title'), 'a:off')[0].setAttribute('x', '20000000'),
      /outside the canvas/,
    ],
    [
      'oversized text',
      (d) => all(named(d, 'Step 3 title'), 'a:rPr')[0].setAttribute('sz', '8000'),
      /type size/,
    ],
    ['hidden step', (d) => all(named(d, 'Step 2'), 'p:cNvPr')[0].setAttribute('hidden', '1'), /Hidden/],
    [
      'locked group',
      (d) => {
        const lock = d.createElement('a:grpSpLocks');
        lock.setAttribute('noMove', '1');
        all(named(d, 'Step 2'), 'p:cNvGrpSpPr')[0].appendChild(lock);
      },
      /locked/,
    ],
    [
      'changed elbow geometry',
      (d) => all(named(d, 'Edge 1 to 2'), 'a:prstGeom')[0].setAttribute('prst', 'straightConnector1'),
      /connector route/,
    ],
    [
      'invisible connector',
      (d) => all(named(d, 'Edge 2 to 1'), 'a:ln')[0].setAttribute('w', '0'),
      /Invisible branch/,
    ],
    [
      'reversed arrowhead',
      (d) => all(named(d, 'Edge 2 to 1'), 'a:tailEnd')[0].setAttribute('type', 'none'),
      /misdirected/,
    ],
  ];
  for (const [name, mutate, expected] of cases)
    await t.test(name, async () => {
      const review = await critique(change(buffer, mutate), pages);
      assert.equal(review.verified, 'draft');
      assert.equal(review.passed, false);
      assert.match(review.issues.join(' '), expected);
    });
});
test('owner lanes and step positions must agree with the requested orientation', async () => {
  const { buffer, pages } = await sample(swimlane);
  const alt = plan({ ...swimlane, swimlaneData: { ...swimlane.swimlaneData!, orientation: 'vertical' } });
  assert.equal((await critique(buffer, alt.pages)).passed, false);
  assert.equal(new Set([...pages[0].diagram!.groups.values()].map((b) => b.y)).size, 3);
  assert.equal(new Set([...alt.pages[0].diagram!.groups.values()].map((b) => b.x)).size, 3);
  const equivalent = await sample({ ...processSlide({ lanes, steps, edges }), title: swimlane.title });
  assert.equal((await critique(equivalent.buffer, pages)).passed, true);
});
test('missing branches, disconnected steps, duplicate IDs and ambiguous lane ownership fail planning', () => {
  const check = (opts: Partial<ProcessSlideData>) => plan(processSlide({ lanes, steps, edges, ...opts }));
  assert.throws(() => check({ edges: edges.filter((e) => e.to !== 1) }), /Missing branches/);
  assert.throws(
    () =>
      check({
        steps: steps.map(({ number, title, lane }) => ({ number, title, lane })),
        edges: edges.filter((e) => e.to !== 1),
      }),
    /Missing branches/,
  );
  assert.throws(() => check({ edges: edges.slice(0, 3) }), /reachable/);
  assert.throws(() => check({ edges: [...edges, { from: 1, to: 9 }] }), /endpoint/);
  assert.throws(() => check({ edges: [...edges, edges[0]] }), /Duplicate/);
  assert.throws(() => check({ steps: [...steps, steps[0]] }), /unique/);
  assert.throws(() => check({ lanes: lanes.slice(1) }), /declared lane/);
  assert.throws(() => check({ showArrows: false }), /visible arrows/);
  assert.throws(() => check({ edges: edges.map((e) => ({ ...e, label: undefined })) }), /distinct label/);
  assert.throws(
    () => plan(processSlide({ steps: [{ number: 1, title: 'Approve or return' }] })),
    /Missing branches/,
  );
  assert.throws(() => plan({ ...swimlane, type: 'table' }), /layout/);
});
test('request checks flag missing lanes, return paths, parallel edges and incorrect orientation', () => {
  const request = 'Make a vertical swimlane with parallel branches and a return loop';
  assert.equal(diagramConcerns([processSlide({ steps: simple })], request).length, 4);
  assert.equal(diagramConcerns([swimlane], 'Include parallel checks').length, 1);
  assert.equal(
    diagramConcerns([{ type: 'table', title: 'Table' }], 'Editable roadmap and workflow diagrams').length,
    2,
  );
  assert.deepEqual(diagramConcerns([swimlane], 'Draw a horizontal swimlane with a return path'), []);
});
test('fork, join and return connections survive as finite, attached native objects', async () => {
  const fork: ProcessSlideData = {
    steps: simple.map((s, i) => ({ ...s, kind: i === 0 ? 'fork' : i === 3 ? 'join' : 'task' })),
    edges: [
      { from: 1, to: 2 },
      { from: 1, to: 3 },
      { from: 2, to: 4 },
      { from: 3, to: 4 },
    ],
  };
  for (const d of [fork, { ...fork, orientation: 'vertical' as const }, { steps: simple, edges }]) {
    const { pages, buffer } = await sample(processSlide(d));
    const xml = openPackage(buffer).readAsText(path);
    assert.doesNotMatch(xml, /Infinity|NaN/);
    assert.equal((xml.match(/<p:cxnSp>/g) ?? []).length, 4);
    for (const wire of pages[0].diagram!.wires)
      assert.ok(connectorGeometry(wire).adj.every(Number.isSafeInteger));
  }
});
test('vertical processes honor numbering and arrow settings', async () => {
  const { pages, buffer } = await sample(
    processSlide({ orientation: 'vertical', steps: simple, showArrows: false, showNumbers: true }),
  );
  const xml = openPackage(buffer).readAsText(path);
  assert.doesNotMatch(xml, /p:cxnSp/);
  assert.equal((xml.match(/Step \d number/g) ?? []).length, 4);
  assert.equal(new Set([...pages[0].diagram!.groups.values()].map((g) => g.y)).size, 4);
  const noNumbers = await sample(
    processSlide({ orientation: 'vertical', steps: simple, showNumbers: false }),
  );
  assert.equal(noNumbers.pages[0].diagram!.wires.length, 3);
  assert.doesNotMatch(openPackage(noNumbers.buffer).readAsText(path), /Step \d number/);
});
test('roadmaps and linear workflows paginate without losing milestones, numbers or destinations', async () => {
  const events = Array.from({ length: 6 }, (_, i) => ({
    date: 'Month ' + (i + 1),
    title: 'Release ' + (i + 1),
    description: 'Gather feedback',
  }));
  for (const orientation of ['horizontal', 'vertical'] as const) {
    const slide: Frame = {
      type: 'timeline',
      title: 'Service rollout',
      timelineData: { events, orientation },
      jump: { label: 'Return', slide: 1 },
    };
    const { pages, buffer } = await sample(slide);
    assert.equal(pages.length, 2);
    assert.deepEqual(
      pages.flatMap((p) => p.timelineData!.events),
      events,
    );
    assert.equal(pages[1].jump?.slide, 1);
    assert.equal(pages[0].diagram?.groups.size, 3);
    const changed = change(buffer, (d) =>
      all(named(d, 'Milestone 1 date'), 'a:off')[0].setAttribute('x', '-999999'),
    );
    assert.equal((await critique(changed, pages)).passed, false);
  }
  const long = events
    .map((e, i) => ({ ...e, number: i + 1 }))
    .map(({ title, number }) => ({ title, number }));
  const { pages } = await sample(processSlide({ steps: long }));
  assert.deepEqual(
    pages.flatMap((p) => p.processData!.steps),
    long,
  );
  assert.equal(pages[1].diagram!.groups.has('Step 4'), true);
});
