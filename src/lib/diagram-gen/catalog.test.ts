import assert from 'node:assert/strict';
import test from 'node:test';
import { AVAILABLE_TOOLS } from '../tools';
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
import { DIAGRAM_TEMPLATES, buildGenerationPrompt, diagramPrompt } from './templates';
import { validateMermaidSyntax, sanitizeMermaidCode } from './validator';
import { diagramInstructions } from '../pptxgen/editorial';
import { outlineGuide } from '../docgen/html/long-form';
import { detectPageType, resolveDiagramPageType } from '../docgen/html/parsing/page-type';
import { architectureIntent } from '../pptxgen/architecture';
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

test('the planner, document guides, templates and detector share exactly 21 choices', () => {
  assert.equal(diagramTypes.length, 21);
  assert.deepEqual(new Set(diagramTypes), new Set(Object.keys(DIAGRAM_TEMPLATES)));
  assert.ok(diagramInstructions.includes(sourceGuide) && outlineGuide.includes(sourceGuide));
  for (const id of diagramTypes) {
    const template = DIAGRAM_TEMPLATES[id];
    assert.equal(template.prefix, diagrams[id][0]);
    const source = sanitizeMermaidCode(template.example);
    assert.equal(sourceType(source), id);
    assert.equal(validateMermaidSyntax(source, id).valid, true);
    assert.ok(buildGenerationPrompt(id, 'test').user.includes(template.example));
    assert.equal(diagramPrompt(id), template.systemPrompt);
    const custom = { [id]: 'Use supplied labels verbatim.' };
    assert.ok(buildGenerationPrompt(id, 'test', undefined, undefined, custom).system.includes(diagramPrompt(id, custom)));
    assert.equal(diagramPrompt(id, { [id]: '  ' }), template.systemPrompt);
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
test('admin defaults allow directed architecture ports and Git graph instructions', () => {
  assert.match(diagramPrompt('architecture'), /db:R --> L:server/);
  assert.match(diagramPrompt('gitGraph'), /Start with: gitGraph/);
  assert.match(buildGenerationPrompt('swimlane', 'test', 'LR', undefined, {
    swimlane: 'Use swimlane-beta {DIRECTION}',
  }).system, /Use swimlane-beta LR/);
});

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

test('diagram examples match the axes and preserve the requested document type', () => {
  assert.match(DIAGRAM_TEMPLATES.quadrant.example, /quadrant-1 Major Projects\s+quadrant-2 Quick Wins/);
  const sample = '\x60\x60\x60mermaid\narchitecture-beta\nservice report(server)[Website]\n\x60\x60\x60';
  const brief = 'Make an HTML report containing the diagrams\n' + sample;
  assert.equal(resolveDiagramPageType('website', brief, sample), 'report');
  assert.equal(resolveDiagramPageType('book', brief, sample), 'book');
  assert.equal(resolveDiagramPageType('website', 'Website for a report', sample), 'website');
  assert.equal(resolveDiagramPageType(undefined, 'Draw a diagram\n' + sample, sample), undefined);
  assert.equal(resolveDiagramPageType('website', brief, 'Just text'), 'website');
  assert.equal(
    detectPageType([{ type: 'mermaid', code: 'gantt', diagramType: 'gantt' }], 'Gantt report'),
    'report',
  );
  assert.deepEqual(architectureIntent('Create example slides\n## 15. Architecture\n' + sample), []);
  assert.deepEqual(architectureIntent('Include solution architecture\n' + sample), ['solution']);
});

test('choose by handoff or status and preserve the requested medium', async () => {
  const profile = (s: string) => selectChatTools(s, allowed, new Set())?.profile;
  assert.equal(profile('Draw a cross-functional flowchart'), 'diagram');
  assert.equal(profile('Create a sprint board'), 'diagram');
  assert.equal(profile('Create a swimlane in PowerPoint'), undefined);
  assert.equal(profile('Generate a Kanban board in HTML'), undefined);
  assert.equal(namedDiagram('Swimlane and Kanban'), undefined);
  assert.equal((await diagramIntent(prompt('Show a right-to-left swim lane'), noModel)).direction, 'RL');
  assert.equal((await diagramIntent({ ...prompt('Kanban'), direction: 'LR' }, noModel)).direction, undefined);
  const p = buildGenerationPrompt('swimlane', 'Handoff', 'LR');
  assert.match(p.system, /swimlane-beta LR/);
  assert.match(p.user, /swimlane-beta LR/);
  assert.equal(
    sanitizeMermaidCode('swimlane TD\n subgraph Sales\n A\n end').split('\n')[0],
    'swimlane-beta TD',
  );
  assert.equal(validateMermaidSyntax('swimlane-beta TD\n A --> B', 'swimlane').valid, false);
  assert.equal(validateMermaidSyntax('swimlane-beta TD\n subgraph Sales\n A', 'swimlane').valid, false);
  assert.equal(validateMermaidSyntax('kanban\n a[Open]\n b[Task]', 'kanban').valid, false);
  assert.equal(validateMermaidSyntax('kanban\n a[Open]\n   a[Conflict]', 'kanban').valid, false);
});

test('the model sees native PowerPoint choices and both new Mermaid types', () => {
  const ppt = AVAILABLE_TOOLS.pptx_gen.definition!.function;
  const diagram = AVAILABLE_TOOLS.diagram_gen.definition!.function;
  const schema = JSON.stringify(ppt.parameters);
  assert.match(ppt.description!, /native type swimlane with swimlaneData/);
  assert.match(ppt.description!, /native type kanban with kanbanData/);
  assert.match(ppt.description!, /Omit mermaid and mermaidMode/);
  assert.match(schema, /Native owner lanes and attached connectors/);
  for (const id of diagramTypes) assert.ok(JSON.stringify(diagram.parameters).includes('"' + id + '"'));
  assert.match(diagram.description!, /Who does each step/);
  assert.match(diagram.description!, /status of each task/);
});

test('valid architecture port arrows survive repeated cleanup', () => {
  const example =
    'architecture-beta\n service api(server)[API]\n service db(database)[Orders]\n api:R --> L:db';
  for (const edge of ['-->', '<--', '<-->', '--']) {
    const source = example.replace('-->', edge);
    assert.equal(sanitizeMermaidCode(source), source);
    assert.equal(validateMermaidSyntax(source, 'architecture').valid, true);
  }
  assert.equal(sanitizeMermaidCode(example.replace('-->', '->')), example);
  assert.equal(validateMermaidSyntax(example.replace('-->', '---'), 'architecture').valid, false);
  assert.equal(
    validateMermaidSyntax(
      sanitizeMermaidCode(example.replace('api:R --> L:db', 'api --> db')),
      'architecture',
    ).valid,
    false,
  );
});
