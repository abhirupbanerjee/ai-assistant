import test from 'node:test';
import assert from 'node:assert/strict';
import { readSlides } from '../projects/office';
import { produce } from './produce';
import { critique } from './critic';
import { routeQuality } from './routing';
import { measuredPositions } from './graph-fit';
import { plan } from './intent';
import { semanticReview } from './semantic-review';
import type { Frame } from './storyboard';
import type { Graph } from './planning';

process.env.ARTIFACT_PREVIEW_ENABLED = 'false';
const intro: Frame = { type: 'content', title: 'Purpose', content: 'Route incoming tasks.' };
const fan: Graph = {
  kind: 'graph',
  nodes: ['Route?', 'Systems', 'Accounts', 'Help desk'].map((label, i) => ({
    id: 's' + i,
    label,
    role: i === 0 ? 'decision' : 'task',
  })),
  edges: ['Outage', 'Payment', 'Question'].map((label, i) => ({ from: 's0', to: 's' + (i + 1), label })),
};
const exhibit = (graph: Graph): Frame => ({
  title: 'Responsibility',
  type: 'exhibit',
  exhibit: { version: 1, blocks: [graph] },
});

test('one decision over three outcomes uses one aligned row with readable labels', async () => {
  const slides = [intro, exhibit(fan)];
  const r = await produce({ title: 'Support', slides });
  const d = r.plan.pages[1].diagram!;
  const [head, a, b, c] = Array.from(d.groups.values());
  assert.ok(head.y + head.h < a.y);
  assert.deepEqual([a.y, c.y], [b.y, b.y]);
  assert.ok(Math.abs(head.x - b.x) < 0.001);
  assert.ok(a.x + a.w < b.x && b.x + b.w < c.x);
  assert.ok([...d.groups.values()].every((v) => v.h <= 0.8 && v.w < 2.6));
  const titles = d.parts.filter((p) => p.name.includes(' node title '));
  assert.equal(titles.length, 4);
  assert.ok(titles.every((p) => p.size! >= 15));
  assert.equal(routeQuality(d.wires).ambiguous, 0);
  assert.equal(routeQuality(d.wires).crossings, 0);
  assert.deepEqual((await critique(r.buffer, r.plan.pages)).issues, []);
});

test('folded processes keep native titles, sequence and numbers on the same line', async () => {
  const steps = ['Load', 'Verify', 'Sort', 'Group', 'Compute', 'Audit', 'Review', 'Send'].map((title, i) => ({
    number: i + 1,
    title,
  }));
  for (const showNumbers of [true, false]) {
    const slides: Frame[] = [
      intro,
      {
        type: 'process',
        title: 'Reports',
        processData: {
          steps,
          showNumbers,
          edges: steps.slice(1).map((s, i) => ({ from: i + 1, to: s.number })),
        },
      },
    ];
    const story = { title: 'Records', slides, maxSlides: 2 };
    const r = await produce(story, { allowTextHints: true });
    const d = r.plan.pages[1].diagram!;
    assert.equal(d.wires.length, 7);
    assert.ok([...d.groups.values()].every((b) => b.h < 0.9));
    for (const step of steps) {
      const parts = d.parts.filter((p) => p.group === 'Step ' + step.number);
      const title = parts.find((p) => p.name.includes(' node title '))!;
      assert.equal(title.text, step.title);
      const number = parts.find((p) => p.name.includes(' node number '));
      assert.equal(number?.text, showNumbers ? step.number + '.' : undefined);
      if (number) assert.ok(number.x + number.w <= title.x && Math.abs(number.y - title.y) < 0.001);
    }
    assert.deepEqual(
      semanticReview(r.buffer, readSlides(r.buffer, true), r.review, slides, plan(story, []), ''),
      [],
    );
  }
});

test('authored details resembling step numbers remain visible and unchanged', async () => {
  const graph: Graph = {
    kind: 'graph',
    nodes: [
      { id: 'n1', label: 'Prepare', detail: 'Step 1' },
      { id: 'n2', label: 'Store', detail: 'Keep the original evidence' },
    ],
    edges: [{ from: 'n1', to: 'n2' }],
  };
  const r = await produce({ title: 'Archive', slides: [exhibit(graph)] });
  assert.deepEqual(
    r.plan.pages[0].diagram!.parts.filter((p) => p.name.includes(' node detail ')).map((p) => p.text),
    graph.nodes.map((n) => n.detail),
  );
  assert.deepEqual((await critique(r.buffer, r.plan.pages)).issues, []);
});

test('measured sizing respects explicit direction and declines a region too small for the text', () => {
  const area = { x: 0, y: 0, w: 9, h: 4 };
  const boxes = fan.nodes.map((_, i) => ({ ...area, x: i ? 3 : 0, y: i }));
  const graph: Graph = { ...fan, direction: 'right' };
  const [start, ...ends] = measuredPositions(graph, area, boxes, 'Liberation Sans', 0.75, false, false)!;
  assert.ok(ends.every((e) => e.x > start.x + start.w));
  assert.equal(
    measuredPositions(graph, { ...area, h: 1 }, boxes, 'Liberation Sans', 0.75, false, false),
    undefined,
  );
});

test('a small label size gain cannot send the forward path around two return loops', async () => {
  const graph: Graph = {
    kind: 'graph',
    nodes: [
      'Stock ready?',
      'Wait for supplies',
      'Delivery on time?',
      'Last shipment?',
      'Complete order',
      'Trace delivery',
    ].map((label, i) => ({ id: 's' + i, label, role: [0, 2, 3].includes(i) ? 'decision' : 'task' })),
    edges: [
      { from: 's0', to: 's1', label: 'No' },
      { from: 's0', to: 's2', label: 'Start batch' },
      { from: 's2', to: 's3', label: 'Yes' },
      { from: 's3', to: 's4', label: 'Yes' },
      { from: 's3', to: 's2', label: 'Next batch' },
      { from: 's2', to: 's5', label: 'No' },
      { from: 's5', to: 's2', label: 'Retry delivery' },
    ],
  };
  const slide = exhibit(graph);
  slide.description = 'Check each shipment and follow up on delays.';
  slide.exhibit!.blocks.push({
    kind: 'table',
    headers: ['Item', 'Team', 'Check'],
    rows: ['Pack', 'Load', 'Drive', 'Unload', 'Deliver'].map((s) => [s, 'Shipping', 'Check the order']),
  });
  const r = await produce({ title: 'Delivery', slides: [slide] });
  const d = r.plan.pages[0].diagram!;
  assert.equal(d.wires.length, 7);
  const forward = d.wires.find((w) => w.from === 3 && w.to === 4)!;
  assert.ok(forward.points.length <= 4);
  assert.ok(forward.points.every((p, i) => !i || p.x >= forward.points[i - 1].x));
  assert.equal(routeQuality(d.wires).crossings, 0);
  assert.equal(routeQuality(d.wires).ambiguous, 0);
});
