import test from 'node:test';
import assert from 'node:assert/strict';
import { DIAGRAM_TEMPLATES } from '../diagram-gen/templates';
import { diagramConcerns } from './editorial';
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
    assert.ok(diagramConcerns(vector, 'Editable ' + name + ' slide').length);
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
