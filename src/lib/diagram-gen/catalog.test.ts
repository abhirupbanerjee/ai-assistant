import assert from 'node:assert/strict';
import test from 'node:test';
import {
  diagramIntent,
  diagramTypes,
  diagrams,
  directions,
  namedDiagram,
  sourceType,
  sourceGuide,
} from './catalog';
import { workflowLayout } from './workflow';
import { selectChatTools } from '../chat-tool-selection';
import { parseAndValidateJSON, PLANNER_RESPONSE_SCHEMA } from '../agent/json-parser';
import { DIAGRAM_TEMPLATES, buildGenerationPrompt } from './templates';
import { validateMermaidSyntax, sanitizeMermaidCode } from './validator';
import { diagramInstructions } from '../pptxgen/editorial';
import { outlineGuide } from '../docgen/html/long-form';
import fixtures from '../../../scripts/diagram-workflows.json';
import type { AgentTask, PlannerResponse } from '@/types/agent';

const allowed = ['chart_gen', 'diagram_gen', 'web_search', 'html_gen', 'pptx_gen'].map((name) => ({
  type: 'function' as const,
  function: { name },
}));
const prompt = (description: string) => ({ description, target: 'Requested figure' });
const noModel = async () => {
  throw Error('Explicit selection must survive without reclassification');
};

test('the planner, document guides, templates and detector share exactly 19 choices', () => {
  assert.equal(diagramTypes.length, 19);
  assert.deepEqual(new Set(diagramTypes), new Set(Object.keys(DIAGRAM_TEMPLATES)));
  assert.ok(diagramInstructions.includes(sourceGuide) && outlineGuide.includes(sourceGuide));
  for (const id of diagramTypes) {
    const template = DIAGRAM_TEMPLATES[id];
    assert.equal(template.prefix, diagrams[id][0]);
    const source = sanitizeMermaidCode(template.example);
    assert.equal(sourceType(source), id);
    assert.equal(validateMermaidSyntax(source, id).valid, true);
    assert.ok(buildGenerationPrompt(id, 'test').user.includes(template.example));
  }
});
for (const id of diagramTypes) {
  test('delegated ' + id + ' retains named, alias, persisted and purpose-only choices', async () => {
    const [header, purpose, names] = diagrams[id];
    for (const name of [header, ...names]) {
      assert.equal((await diagramIntent(prompt('Create a ' + name), noModel)).diagram_type, id, name);
    }
    const task = { id: 1, type: 'diagram', ...prompt(purpose), diagram_type: id };
    const result = await parseAndValidateJSON<PlannerResponse>(
      JSON.stringify({ title: 'Figures', tasks: [task] }),
      PLANNER_RESPONSE_SCHEMA,
    );
    assert.ok(result.success);
    const saved = JSON.parse(JSON.stringify(result.data.tasks[0])) as AgentTask;
    assert.equal((await diagramIntent(saved, noModel)).diagram_type, id);
    const legacy = await diagramIntent(prompt('Represent the supplied example'), async (s) => {
      assert.ok(s.includes(purpose));
      return id;
    });
    assert.equal(legacy.diagram_type, id);
    assert.equal(legacy.askedModel, true);
  });
}
test('unknown choices fail visibly, direction survives, substrings do not select a type', async () => {
  assert.equal(namedDiagram('consequences'), undefined);
  assert.equal(namedDiagram('A sequence diagram and a class diagram'), undefined);
  await assert.rejects(diagramIntent(prompt('Show the relationships'), async () => 'other'));
  for (const direction of directions)
    assert.equal((await diagramIntent({ ...prompt('flowchart'), direction }, noModel)).direction, direction);
  assert.equal((await diagramIntent(prompt('Draw a left-to-right flowchart'), noModel)).direction, 'LR');
  assert.equal((await diagramIntent(prompt('Create an ER diagram'), noModel)).diagram_type, 'erDiagram');
});
test('diagram-specific charts, data and documents use their own tools without bypassing restrictions', () => {
  const pick = (text: string, tools = allowed) => selectChatTools(text, tools, new Set())?.profile;
  for (const text of ['Gantt chart', 'quadrant chart', 'Mermaid pie chart', 'Git graph', 'C4 component'])
    assert.equal(pick('Create a ' + text), 'diagram');
  assert.equal(pick('Make a pie chart'), 'chart');
  assert.equal(pick('Create a bar chart'), 'chart');
  assert.equal(pick('Make a Gantt chart in HTML'), undefined);
  assert.equal(pick('Create PowerPoint slides with a Git graph'), undefined);
  assert.equal(
    pick(
      'Draw a quadrant chart',
      allowed.filter((t) => t.function.name !== 'diagram_gen'),
    ),
    undefined,
  );
});
test('reference graphs retain every edge, label, role and return after resize', () => {
  for (const [key, code] of Object.entries(fixtures)) {
    const chapter = key === 'chapter';
    for (const width of [280, 340, 750, 1100]) {
      const scene = workflowLayout(code, width, (t) => t.length * 8);
      assert.ok(scene);
      assert.equal(scene.nodes.length, chapter ? 12 : 11);
      assert.equal(scene.edges.filter((e) => e.points.length >= 2).length, chapter ? 13 : 10);
      assert.equal(scene.edges.filter((e) => e.tag).length, chapter ? 4 : 2);
      assert.equal(scene.nodes.filter((n) => n.role === 'failure').length, chapter ? 0 : 3);
      const route = scene.edges.map((e) => e.from.id + '-' + e.label + '-' + e.to.id);
      if (chapter) {
        for (const link of ['E--F', 'F-Yes-D', 'F-No-G', 'J-No-K', 'K--I', 'J-Yes-L'])
          assert.ok(route.includes(link));
        if (width === 1100) assert.ok(scene.width <= 1100 && scene.height <= 650);
      } else {
        assert.ok(route.includes('E-Yes-I') && route.includes('E-No-F'));
        assert.equal(scene.nodes.find((n) => n.id === 'H')?.role, '');
      }
    }
  }
});
test('no styling inferred from sink or ID. Unsupported syntax is left intact', () => {
  const draw = (source: string) => workflowLayout('flowchart TD\n' + source, 1100, (t) => 8 * t.length);
  const plain = draw('A{Valid?} -->|No| Reject_now[Reject]\nA -->|Yes| B[Save]');
  assert.ok(plain?.nodes.every((n) => !n.role));
  assert.equal(draw('A-->B\n%% role B failure')?.nodes[1].role, 'failure');
  for (const text of [
    'A-->B\n%% role C failure',
    'A-->B\nclassDef red fill:red',
    'A-->B\n%% layout original',
    'subgraph Set\nA-->B\nend',
    'A((Start)) --> B',
    'A[(Database)] --> B',
    'A[/Input/] --> B',
  ])
    assert.equal(draw(text), undefined);
});
