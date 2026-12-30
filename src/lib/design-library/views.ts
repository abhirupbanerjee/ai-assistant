import { benchmarks, viewPatterns, patternFor, architectureRows } from './architecture-patterns';
import type { Frame } from '../pptxgen/storyboard';

// The author sees only these host-written instructions. Sample copy stays in examples.
export const architectureViews = {
  'solution-overview': [
    'graph',
    /\b(?:solution|architecture|platform|system) overview|solution architecture|reference architecture|layered architecture/i,
    'entry points, common controls, services and supporting infrastructure',
  ],
  'system-context': [
    'graph',
    /\b(?:system|solution|business) context|context diagram|external actors/i,
    'actors and external systems around the owned system, with labelled exchanges',
  ],
  'service-architecture': [
    'graph',
    /\b(?:functional|service|shared service|application) (?:architecture|view|map)|business capabilities/i,
    'group functions by responsibility and show the owner of each group',
  ],
  'integration-architecture': [
    'graph',
    /\b(?:integration|interface|api|operational) (?:architecture|view|map|flow|diagram|pattern|workflow)|message routing|scheduled operations/i,
    'interfaces, payloads, transport, acknowledgement and retry ownership',
  ],
  'data-architecture': [
    'graph',
    /\bparallel data pipelines?|data (?:architecture|view|flow|lineage|pipeline)|analytics architecture/i,
    'source, validation, storage, consumers and rejected records',
  ],
  'deployment-architecture': [
    'graph',
    /\b(?:deployment|hosting|infrastructure|network|physical|cloud) (?:architecture|view|topology|diagram|model)|failover/i,
    'network zones, runtime, storage, backup and recovery path',
  ],
  'security-architecture': [
    'graph',
    /\b(?:security|identity|access) (?:architecture|view|flow|diagram)|trust boundar|access controls/i,
    'identity, trust boundary, policy, permitted path and denied access',
  ],
  'solution-design': [
    'graph',
    /\bend[ -]to[ -]end (?:flow|transaction|journey)|transaction (?:flow|view|sequence)|solution design/i,
    'trace one transaction across systems, including its exception and return',
  ],
} as const;
export type View = keyof typeof architectureViews;
export const viewIds = Object.keys(architectureViews) as View[];
const analysisViews = {
  'priority-actions': [/\bpriorit(?:y actions|ies and actions)|action priorities/i, 'table', 'list'],
  'measure-definition': [
    /\b(?:measure|metric|kpi) definition|how .* (?:calculated|measured)/i,
    'equation',
    'list',
  ],
  'explain-difference': [
    /\b(?:explain|explaining) (?:the |a )?(?:gap|difference|variance)|variance drivers/i,
    'chart',
    'list',
  ],
  'role-interaction': [/\brole interactions?|handoff responsibilities|role handoffs?/i, 'steps', 'list'],
} as const;
export const analysisIds = Object.keys(analysisViews) as (keyof typeof analysisViews)[];
export function viewPreference(frame: Frame) {
  if (!frame.exhibit) return;
  return (
    analysisIds.find((id) => analysisViews[id][0].test(frame.title) && compatibleView(id, frame)) ??
    viewIds.find((id) => architectureViews[id][1].test(frame.title) && compatibleView(id, frame))
  );
}
export function compatibleView(id: string, frame: Frame) {
  const blocks = frame.exhibit?.blocks ?? [];
  if (Object.hasOwn(analysisViews, id))
    return (
      analysisViews[id as keyof typeof analysisViews].slice(1).join('-') ===
      blocks.map((b) => b.kind).join('-')
    );
  if (!Object.hasOwn(architectureViews, id)) return true;
  const pattern = patternFor(id)!;
  if (
    (id === 'solution-overview' || id === 'service-architecture') &&
    blocks.some((b) => b.kind === 'layers' && b.rows.length >= (id === 'solution-overview' ? 5 : 2))
  )
    return true;
  const kind = architectureViews[id as View][0];
  return blocks.some(
    (b) =>
      b.kind === kind &&
      (architectureRows(pattern, b) || !Object.values(viewPatterns).some((p) => architectureRows(p, b))),
  );
}
export function specialist(id: string) {
  return Object.hasOwn(analysisViews, id) || Object.hasOwn(architectureViews, id);
}
export function analysisAdvice(cues: string[], brief: string) {
  return analysisIds.flatMap((id) => {
    const [pattern, first, second] = analysisViews[id];
    if (!cues.some((c) => pattern.test(c))) return [];
    if (
      [first, second].some((kind) =>
        new RegExp('\\b(?:no|avoid|without|omit|exclude|do not use) (?:any )?' + kind + 's?\\b', 'i').test(
          brief,
        ),
      )
    )
      return [];
    return [
      'Use storyboard templateId ' + id + ' and native exhibit columns [' + first + ', ' + second + '].',
    ];
  });
}
export function architectureAdvice(cues: string[], graphs: boolean, native: boolean, request: string) {
  const brief = cues.join(' ');
  const general =
    /\b(?:solution|enterprise|technical|platform|reference|target|system|comprehensive|detailed|executive) architecture\b|\bsolution design\b/i.test(
      brief,
    );
  const specific = viewIds.filter((id) =>
    architectureViews[id][1].test(brief.replace(/solution (?:architecture|design)/gi, '')),
  );
  if (!general && !specific.length) return '';
  const full = /\b(?:detailed|technical|comprehensive|all eight|all 8|in[ -]depth|engineering)\b/i.test(
    brief,
  );
  const executive = /\b(?:executive|board|leadership|high[ -]level)\b/i.test(brief);
  const ids: View[] =
    full && general && !executive && !/\bonly\b/i.test(brief)
      ? [...viewIds]
      : specific.length
        ? specific
        : executive || /\boverview\b/i.test(brief)
          ? ['solution-overview', 'solution-design']
          : ['solution-overview'];
  const excluded = request
    .split(/[.!?;\n]/)
    .flatMap((line) => line.split(/\b(?:no|omit|avoid|exclude|skip|without|do not include)\b/i).slice(1));
  const labels: Partial<Record<View, string>> = {
    'solution-design': 'transaction',
    'service-architecture': 'functional',
    'system-context': 'context',
    'solution-overview': 'overview',
  };
  const choices = ids
    .filter((id) => {
      const [kind, cue] = architectureViews[id];
      const term = labels[id] ?? id.split('-')[0];
      return (
        (graphs || kind !== 'graph') &&
        !excluded.some((text) => cue.test(text) || new RegExp('\\b' + term + '\\b', 'i').test(text))
      );
    })
    .map((id) => {
      const [kind, , purpose] = architectureViews[id];
      return id + ' (' + kind + ') ' + purpose + '. ' + benchmarks[viewPatterns[id]].structure;
    });
  return choices.length
    ? 'Choose only relevant storyboard templateId values within the slide limit. Use native exhibit blocks, a subtitle, one responsibility per node, role colours and a practical callout. Supply explicit edges, label exceptions and leave obvious links unlabelled. ' +
        (native ? 'Attach connectors within every path. ' : '') +
        'Use supported facts only. ' +
        choices.join(' ')
    : '';
}
