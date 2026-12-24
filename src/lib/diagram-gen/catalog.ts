import type { FlowDirection, MermaidDiagramType } from '@/types/diagram-gen';

// No server imports. Tool schemas, persisted plans and browser recognition use the same IDs.
export const diagrams = {
  flowchart: [
    'flowchart',
    'Process steps, decisions, retries and data flow',
    ['flow chart', 'process diagram', 'flow diagram', 'process flow', 'workflow diagram'],
  ],
  sequence: [
    'sequenceDiagram',
    'Messages between actors or services over time',
    ['sequence diagram', 'interaction diagram', 'message sequence'],
  ],
  mindmap: ['mindmap', 'Topic hierarchy or brainstorming', ['mind map', 'concept map']],
  'c4-context': [
    'C4Context',
    'People, systems and external dependencies',
    ['c4 context', 'system context diagram'],
  ],
  'c4-container': [
    'C4Container',
    'Internal applications, APIs, queues and stores of a system',
    ['c4 container', 'container diagram'],
  ],
  'c4-component': ['C4Component', 'Modules inside a single container', ['c4 component', 'component diagram']],
  'c4-dynamic': ['C4Dynamic', 'Numbered interactions between C4 elements', ['c4 dynamic', 'dynamic c4']],
  'c4-deployment': [
    'C4Deployment',
    'Instances mapped to hosts and networks',
    ['c4 deployment', 'deployment diagram'],
  ],
  gantt: ['gantt', 'Work with dates, durations or dependencies', ['gantt chart', 'gantt diagram']],
  timeline: [
    'timeline',
    'Chronological milestones without durations',
    ['event timeline', 'timeline diagram'],
  ],
  block: ['block-beta', 'Components in a structured grid or stack', ['block diagram', 'block chart']],
  quadrant: [
    'quadrantChart',
    'Two named axes with supplied coordinates from 0 to 1',
    ['quadrant chart', 'priority matrix', '2x2 matrix', 'quadrant diagram'],
  ],
  classDiagram: ['classDiagram', 'Software classes, methods and inheritance', ['class diagram', 'uml class']],
  stateDiagram: [
    'stateDiagram-v2',
    'Lifecycle states and transitions of one entity',
    ['state diagram', 'state machine', 'statechart'],
  ],
  erDiagram: [
    'erDiagram',
    'Database entities, keys and relationships',
    ['er diagram', 'erd', 'entity relationship', 'database diagram'],
  ],
  pie: [
    'pie',
    'Few supplied proportions of one whole. Prefer a native chart for data unless Mermaid is requested',
    ['pie chart', 'pie diagram'],
  ],
  journey: [
    'journey',
    'Experience steps with supplied satisfaction ratings from 1 to 5',
    ['user journey', 'journey map', 'customer journey'],
  ],
  architecture: [
    'architecture-beta',
    'Physical infrastructure. Prefer up to 8 services, split above 20. Use C4 container for application structure',
    ['architecture diagram', 'infrastructure diagram'],
  ],
  gitGraph: [
    'gitGraph',
    'Git branches, merges and commit history',
    ['git graph', 'git branching', 'git diagram'],
  ],
  swimlane: [
    'swimlane-beta',
    'Who does each step? Show handoffs, approvals and rework across owners. Use one subgraph per owner, assign every step once and link the steps',
    ['swimlane', 'swim lane', 'cross functional flowchart', 'cross functional workflow', 'handoff diagram'],
  ],
  kanban: [
    'kanban',
    'What is the status of each task? Group independent cards by work state, with supplied assignees and priorities. Use status[Column] and indent each unique task[Card] below its status',
    ['kanban board', 'sprint board', 'task board', 'work status board'],
  ],
} as const satisfies Record<MermaidDiagramType, readonly [string, string, readonly string[]]>;

export const diagramTypes = Object.keys(diagrams) as MermaidDiagramType[];
export const directions: FlowDirection[] = ['TD', 'LR', 'BT', 'RL'];
export const genericChartTrigger = /^(?:chart|graph|plot|visualize|visualization|pie chart)$/i;
export const diagramHeaders = diagramTypes.map((t) => diagrams[t][0]);
export const diagramGuide = diagramTypes.map((t) => '- ' + t + ': ' + diagrams[t][1]).join('\n');
export const sourceGuide = diagramTypes.map((t) => diagrams[t][0] + ' — ' + diagrams[t][1]).join('\n');
export const flowGuide =
  'Prefer concise labels and compact layouts. When multiple diagrams are allowed, split dense processes into an overview and focused subflows with consistent names. For simple workflows use one edge per line, stable IDs, [actions], {questions} and labeled Yes/No branches. Add a separate Mermaid comment line such as "%% role A checkpoint" ONLY for an explicitly confirmed checkpoint, success or failure. Use one line per marked node with its exact ID. Mark the whole failure path when specified. Ordinary completion is neutral. Use "%% layout original" for authored placement or conventional shapes. Use "%% layout fixed" for a requested direction.';
const headers = new Map<string, MermaidDiagramType>(
  diagramTypes.map((t) => [diagrams[t][0].toLowerCase(), t]),
);
for (const [key, type] of Object.entries({
  swimlane: 'swimlane',
  graph: 'flowchart',
  statediagram: 'stateDiagram',
  quadrant: 'quadrant',
  architecture: 'architecture',
  block: 'block',
} as const))
  headers.set(key, type);
export function sourceType(code: string) {
  return headers.get(code.trim().split(/\s+/, 1)[0].toLowerCase()) ?? null;
}
export const recognizedHeaders = [...headers.keys()];

export function isDiagramType(value: unknown): value is MermaidDiagramType {
  return typeof value === 'string' && Object.hasOwn(diagrams, value);
}
const aliases = diagramTypes.flatMap((type) => {
  const [header, , names] = diagrams[type];
  const words: string[] = [...names, header];
  if (['pie', 'journey'].includes(header)) words.pop();
  return words.map((name) => ({ type, match: new RegExp('\\b' + name.replace(/ /g, '[ -]+') + '\\b', 'i') }));
});
export function namedDiagram(text: string) {
  const exact = text
    .trim()
    .replace(/^(?:please\s+)?(?:draw|generate|show|create|make)\s+(?:an?\s+)?(?:Mermaid\s+)?/i, '')
    .replace(/[.?!]$/, '');
  if (isDiagramType(exact)) return exact;
  const matches = new Set(aliases.filter((a) => a.match.test(text)).map((a) => a.type));
  if (matches.has('swimlane') && /\b(?:cross[ -]functional|swim[ -]?lane) flowchart\b/i.test(text) &&
      !/\b(?:and|plus|or) (?:an? )?flowchart\b/i.test(text)) matches.delete('flowchart');
  return matches.size === 1 ? [...matches][0] : undefined;
}
export function technicalDiagram(text: string) {
  if (/\b(?:bar chart|line chart|histogram|scatter plot|chart_gen)\b/i.test(text)) return false;
  const kind = namedDiagram(text);
  return !!kind && (kind !== 'pie' || /\bmermaid\b/i.test(text));
}
export function flowDirection(text: string): FlowDirection | undefined {
  const match = text.match(
    /\b(left[ -]to[ -]right|right[ -]to[ -]left|top[ -](?:to[ -]bottom|down)|bottom[ -](?:to[ -]top|up)|TD|TB|LR|BT|RL)\b/i,
  );
  if (!match) return;
  const key = match[1].toUpperCase();
  if (key === 'TB' || key.startsWith('TOP')) return 'TD';
  if (key.startsWith('LEFT')) return 'LR';
  if (key.startsWith('RIGHT')) return 'RL';
  if (key.startsWith('BOTTOM')) return 'BT';
  return directions.find((d) => key === d);
}

// Legacy plans have only free text. Keep the model's choice when there is
// more than one possible diagram instead of silently returning a flowchart.
export async function diagramIntent(
  task: { target: string; description: string; diagram_type?: MermaidDiagramType; direction?: FlowDirection },
  choose: (prompt: string) => Promise<string>,
) {
  const text = task.target + ' ' + task.description;
  let type = isDiagramType(task.diagram_type)
    ? task.diagram_type
    : (namedDiagram(task.target) ?? namedDiagram(task.description));
  const askedModel = !type;
  if (!type) {
    const result = await choose(
      'Choose the best diagram for this task. Return exactly one ID from the following list.\n' +
        diagramGuide +
        '\nTask: ' +
        text,
    );
    const id = result.trim().replace(/^["`]|["`]$/g, '');
    if (!isDiagramType(id)) throw Error('Invalid diagram choice. Supply an allowed diagram_type.');
    type = id;
  }
  const direction =
    type === 'flowchart' || type === 'swimlane' ? (directions.find((d) => d === task.direction) ?? flowDirection(text)) : undefined;
  return { diagram_type: type, direction, askedModel };
}
