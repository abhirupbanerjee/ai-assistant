import { closeBrowser } from '../docgen/html/server-renderer';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { openPackage, readSlides } from '../projects/office';
import { storyboard, type Frame } from './storyboard';
import { produce } from './produce';
import { plan } from './intent';
import { semanticReview } from './semantic-review';
import { pageSignatures } from './revisions';
import { exportedLimits, workflowPages } from './workflow-pages';
import { slideReferences } from './page-references';
import type { Graph } from './planning';

after(closeBrowser);

function handoffs(): Graph {
  const labels = [
    'Name owner',
    'Define service',
    'Ready?',
    'Revise scope',
    'Map evidence',
    'Legal review',
    'Lawful?',
    'Fix controls',
    'Connect systems',
    'Test process',
    'Tests pass?',
    'Fix issues',
    'Train staff',
    'Pilot',
    'Expand?',
    'Adjust pilot',
    'Release',
  ];
  const links: [number, number, string?][] = [
    [1, 2],
    [2, 3],
    [3, 4, 'No'],
    [3, 5, 'Yes'],
    [4, 2],
    [5, 6],
    [6, 7],
    [7, 8, 'No'],
    [7, 9, 'Yes'],
    [8, 6],
    [9, 10],
    [10, 11],
    [11, 12, 'No'],
    [11, 13, 'Yes'],
    [12, 9],
    [13, 14],
    [14, 15],
    [15, 16, 'Hold'],
    [15, 17, 'Yes'],
    [16, 14],
    [15, 5, 'Redesign'],
    [11, 6, 'Legal issue'],
    [7, 2, 'New scope'],
  ];
  return {
    kind: 'graph',
    nodes: labels.map((label, i) => ({
      id: 's' + (i + 1),
      label,
      role: label.endsWith('?') ? 'decision' : i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'task',
    })),
    edges: links.map(([from, to, label]) => ({ from: 's' + from, to: 's' + to, label })),
  };
}

function workflow(): Frame {
  return {
    title: 'Service onboarding and pilot approval',
    type: 'exhibit',
    speakerNotes: 'Review before rollout.',
    exhibit: { version: 1, blocks: [handoffs()] },
  };
}
const closing: Frame = { title: 'Next steps', type: 'closing' };

test('oversized flow keeps all decisions and return paths on linked editable pages', async () => {
  const story = { title: 'Test', slides: [workflow(), closing] };
  const r = await produce(story, { allowTextHints: true });
  assert.deepEqual(
    r.review.issues.filter((issue) => !issue.startsWith('Render service disabled.')),
    [],
  );
  const pages = r.plan.pages;
  assert.deepEqual(
    pages.map((p) => p.workflowPart?.section),
    [0, 1, 2, 3, 4, undefined],
  );
  const workflowLimits: [number, number][] = JSON.parse(JSON.stringify(exportedLimits(pages)));
  assert.deepEqual(workflowLimits, [[1, 6]] as [number, number][]);
  const revision = await produce(
    {
      ...story,
      slides: [workflow(), { ...closing, title: 'Revised closing' }],
      revisionPageCount: pages.length,
      workflowLimits,
    },
    { allowTextHints: true },
  );
  assert.deepEqual(pageSignatures(r.buffer, 6).slice(0, 5), pageSignatures(revision.buffer, 6).slice(0, 5));
  const zip = openPackage(r.buffer);
  const links = (n: number) =>
    Array.from(
      zip.readAsText('ppt/slides/_rels/slide' + n + '.xml.rels').matchAll(/Target="slide(\d+)\.xml"/g),
      (m) => Number(m[1]),
    );
  assert.deepEqual(links(1), [2, 3, 4, 5]);
  const edges: Graph['edges'] = [];
  for (const [i, p] of pages.slice(1, -1).entries()) {
    const b = p.exhibit!.blocks[0];
    assert.ok(b.kind === 'graph');
    assert.equal(p.speakerNotes, story.slides[0].speakerNotes);
    edges.push(...b.edges);
    const xml = zip.readAsText('ppt/slides/slide' + (i + 2) + '.xml');
    assert.equal(xml.match(/<p:cxnSp>/g)?.length, b.edges.length);
    assert.ok(links(i + 2).includes(1));
    for (const target of p.workflowPart!.destinations!.values()) assert.ok(links(i + 2).includes(target));
  }
  const keys = (es: Graph['edges']) => es.map((e) => JSON.stringify([e.from, e.to, e.label])).sort();
  assert.deepEqual(keys(edges), keys(handoffs().edges));
  assert.deepEqual(
    semanticReview(r.buffer, readSlides(r.buffer, true), r.review, story.slides, plan(story, []), ''),
    [],
  );
});

test('strict slide budgets retain the guide while missing workflow endpoints fail validation', async () => {
  const r = await produce(
    { title: 'Case', slides: [workflow(), closing], request: 'Exactly 2 slides' },
    { allowTextHints: true },
  );
  assert.equal(r.plan.pages.length, 2);
  assert.ok(r.plan.pages[0].revisionGuide);
  const graph = handoffs();
  const s: Frame = {
    title: 'Approval',
    type: 'process',
    processData: {
      steps: graph.nodes.map((n, i) => ({ title: n.label, number: i + 1, kind: n.role })),
      edges: graph.edges.map((e) => ({
        from: Number(e.from.slice(1)),
        to: Number(e.to.slice(1)),
        label: e.label,
      })),
    },
  };
  const parts = workflowPages(s, 6, 3)!;
  assert.equal(parts.length, 5);
  assert.equal(parts[1].jump?.slide, 3);
  s.processData!.edges![0].to = 99;
  assert.throws(() => workflowPages(s, 6, 3), /Invalid workflow endpoint/);
});

function table(n: number): Frame {
  return {
    title: 'Tasks',
    type: 'table',
    tableData: {
      headers: ['Stage', 'Owner'],
      rows: Array.from({ length: n }, (_, i) => ['Stage ' + (i + 1), 'Team']),
    },
  };
}
test('compact rows only when that saves a page and preserve earlier export boundaries', () => {
  const slides = [table(8), closing];
  const current = storyboard({ title: 'Test', slides });
  const old = storyboard({ title: 'Test', slides, legacyPagination: true });
  assert.equal(current.pages.length, 2);
  assert.equal(old.pages.length, 3);
  assert.deepEqual(current.pages[0].tableData!.rows, slides[0].tableData!.rows);
  assert.deepEqual(
    storyboard({ title: 'Test', slides: [table(4)] }).pages[0].rowHeights,
    storyboard({ title: 'Test', slides: [table(4)], legacyPagination: true }).pages[0].rowHeights,
  );
});
test('visible references, notes and links use final page numbers once, preserving the authored source', () => {
  const slides: Frame[] = [
    table(12),
    {
      type: 'content',
      title: 'Check slide 3',
      content: 'See slides 1–2 and page 4.',
      speakerNotes: 'Slide 2',
      jump: { slide: 3, label: 'Slide 3' },
    },
    closing,
  ];
  const original = structuredClone(slides);
  const pages = storyboard({ title: 'Test', slides }).pages;
  assert.equal(pages.length, 4);
  assert.equal(pages[2].title, 'Check slide 4');
  assert.equal(pages[2].content, 'See slides 1–3 and page 4.');
  assert.equal(pages[2].speakerNotes, 'Slide 3');
  assert.deepEqual(pages[2].jump, { slide: 4, label: 'Slide 4' });
  assert.deepEqual(slides, original);
  const issues: string[] = [];
  const resolve = slideReferences([1, 3, 4], 4, issues);
  assert.equal(
    resolve('Slides 1, 2 and 3. https://example.org/slides-2'),
    'Slides 1, 3 and 4. https://example.org/slides-2',
  );
  assert.equal(resolve('On slide 2, 3 applications remain.'), 'On slide 3, 3 applications remain.');
  assert.equal(resolve('slide 99'), 'slide 99');
  assert.equal(issues.length, 1);
});
