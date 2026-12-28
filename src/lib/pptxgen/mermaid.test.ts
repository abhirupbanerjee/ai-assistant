import test from 'node:test';
import assert from 'node:assert/strict';
import { DIAGRAM_TEMPLATES } from '../diagram-gen/templates';
import { diagramConcerns, editorialOutline } from './editorial';
import { diagramReviewGuide } from './diagram-guidance';
import { architectureIssues } from './architecture';
import regression from '../../../scripts/diagram-regressions.json';
import { storyboard } from './storyboard';

const plan = (mermaid: string, mermaidMode: 'auto' | 'native' | 'vector' = 'auto') =>
  storyboard({ title: 'Team', slides: [{ type: 'mermaid', title: 'Team', mermaid, mermaidMode }] }).pages;
const lanes = DIAGRAM_TEMPLATES.swimlane.example;
const board = DIAGRAM_TEMPLATES.kanban.example;

test('native lane conversion preserves owners, decision labels, return and direction', () => {
  for (const [direction, orientation] of [
    ['TD', 'vertical'],
    ['LR', 'horizontal'],
  ]) {
    const source = lanes.replace('TD', direction);
    const frames = plan(source);
    assert.equal(frames[0].type, 'swimlane');
    const data = frames[0].swimlaneData!;
    assert.deepEqual(data.lanes, ['Requester', 'Reviewer', 'Finance']);
    assert.equal(data.orientation, orientation);
    assert.deepEqual(
      data.steps.map((s) => s.lane),
      ['Requester', 'Reviewer', 'Requester', 'Finance'],
    );
    assert.deepEqual(
      data.edges?.map((e) => [e.from, e.to, e.label]),
      [
        [1, 2, undefined],
        [2, 3, 'No'],
        [3, 2, undefined],
        [2, 4, 'Yes'],
      ],
    );
    assert.deepEqual(diagramConcerns(frames, 'Editable swimlane with a return loop'), []);
    assert.ok(diagramConcerns(frames, 'A swimlane without using Mermaid').length);
  }
});

test('native cards preserve column order, tasks, owner and priority', () => {
  const frame = plan(board)[0];
  assert.equal(frame.type, 'kanban');
  assert.deepEqual(
    frame.kanbanData?.columns.map((c) => c.header),
    ['To do', 'In progress', 'Done'],
  );
  assert.deepEqual(frame.kanbanData?.columns[0].cards, ['Draft brief\nMaya · High priority', 'Check budget']);
  assert.equal(frame.mermaid, board);
  assert.deepEqual(diagramConcerns([frame], 'Editable Kanban board'), []);
});

test('vector and native choices do not silently flatten unsupported source', () => {
  for (const source of [lanes, board]) {
    const vector = plan(source, 'vector');
    assert.equal(vector[0].type, 'mermaid');
    const name = source === lanes ? 'swimlane' : 'kanban';
    assert.deepEqual(diagramConcerns(vector, 'Mermaid ' + name + ' slide'), []);
    assert.deepEqual(diagramConcerns(vector, 'Editable ' + name + ' slide'), []);
    assert.ok(diagramConcerns(vector, 'Editable ' + name + ' slide with native shapes only').length);
  }
  for (const source of [
    lanes.replace('TD', 'RL'),
    lanes + '\nclassDef action fill:#eef',
    board.replace("assigned: 'Maya'", "assigned: 'Maya, Dev'"),
  ]) {
    assert.equal(plan(source)[0].type, 'mermaid');
    assert.throws(() => plan(source, 'native'), /editable/);
  }
});

test('inline and separate pie titles keep editable values without losing source or vector choice', () => {
  for (const header of ['pie title Allocation', 'pie showData title Allocation', 'pie\n title Allocation']) {
    const source = header + '\n "Design" : 45\n "Build" : 35\n "Test" : 20';
    for (const mode of ['auto', 'native'] as const) {
      const frame = plan(source, mode)[0];
      assert.equal(frame.type, 'chart');
      assert.equal(frame.mermaid, source);
      assert.deepEqual(frame.chartData?.series[0], { name: 'Allocation', values: [45, 35, 20] });
    }
    assert.equal(plan(source, 'vector')[0].type, 'mermaid');
  }
});

test('vertical returns avoid out-of-bounds bend adjustments in either outcome order', () => {
  for (const source of [lanes, regression.swimlane]) {
    const frame = plan(source)[0];
    const edges = frame.swimlaneData!.edges!;
    const wires = frame.diagram!.wires;
    assert.deepEqual(
      wires.map((w) => [w.from, w.to, w.label]),
      edges.map((e) => [e.from, e.to, e.label]),
    );
    assert.ok(wires.every((w) => w.points.length <= 3));
    assert.ok(frame.diagram!.parts.some((p) => p.kind === 'diamond'));
  }
});

test('diagram review applies the engine contract without imposing a solution or shared chronology', () => {
  const brief =
    'Make editable PowerPoint slides with separate synthetic diagram examples. Preserve the direction in Architecture.';
  const slides = Object.values(regression).map((mermaid) => ({
    title: 'Example',
    type: 'mermaid' as const,
    mermaid,
  }));
  const request = brief + '\n\n' + slides.map((s) => s.mermaid).join('\n\n');
  const prepared = storyboard({ title: 'Samples', slides, request });
  assert.deepEqual(architectureIssues(request, prepared.pages), []);
  assert.deepEqual(prepared.dataChecks, []);
  assert.deepEqual(diagramConcerns(prepared.pages, request), []);
  const guide = diagramReviewGuide(request, prepared.pages);
  assert.match(guide, /supports swimlane-beta, kanban/);
  assert.match(guide, /independent examples/);
  assert.doesNotMatch(diagramReviewGuide('Show actual operating metrics', slides), /independent examples/);
  assert.ok(
    architectureIssues('Include a dedicated editable solution architecture slide.', prepared.pages).length,
  );
  const architecture = prepared.pages.find(p => p.mermaid?.startsWith('architecture-beta'));
  assert.ok(architecture);
  assert.deepEqual(architectureIssues('Include a dedicated editable solution architecture slide.',
    [{...architecture, title: 'Solution architecture'}]), []);
  const changed = storyboard({ title: 'Samples', slides, request: request.replace('45', '44') });
  assert.ok(changed.dataChecks.length);
  const sourced = storyboard({ title: 'Samples', slides, request: 'Cite real-world figures. ' + request });
  assert.ok(sourced.dataChecks.length);
  const outline = JSON.parse(editorialOutline({ title: 'Examples', slides }, request).outline);
  assert.equal(outline.diagramBrief.trim(), brief);
  assert.ok(outline.slides[0].mermaid);
  assert.ok(outline.slides.every((s: { suppliedExample: boolean }) => s.suppliedExample));
});
