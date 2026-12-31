import { outputIntent } from '../image-gen/intent';
import {architectureRows} from '../design-library/architecture-patterns';
import { requiresNative } from './workflow-fallback';
import { connected } from './workflow-consistency';
import { diagramBrief, diagramGallery } from '../diagram-gen/brief';
import type { Frame } from './storyboard';

// A format attached to a different deliverable (e.g. Excel catalogue) must
// not change the architecture brief.
export function architectureIntent(request: string) {
  if (!['default','deck','both'].includes(outputIntent(request).kind)) return [];
  const brief = diagramBrief(request);
  const gallery = diagramGallery(brief);
  const clauses = brief
    .replace(/^\s*#{1,6}\s+(?:\d+[.)]?\s+)?architecture(?:-beta)?\s*$/gim, '')
    .toLowerCase()
    .split(
      /[,;\n]|[.!?]\s+(?=(?:add|include|prepare|create|provide|show|generate|build)\b)|\band\s+(?=(?:an?\s+)?(?:excel|xlsx|word|docx|markdown|pdf)\s+(?:data|catalog|register|report|memo))/,
    );
  const views = new Set<'solution' | 'performance'>();
  for (const clause of clauses) {
    if (!/\b(?:architectures?|solution designs?)\b/.test(clause)) continue;
    if (
      /\b(word|docx?|markdown|md|pdf|html|mermaid|plain text|text only|in chat|no slides|no pptx|no powerpoint)\b/.test(
        clause,
      ) &&
      !/\b(?:also|and) (?:a |the )?(?:pptx|powerpoint|slides)\b/.test(clause)
    )
      continue;
    if (
      /^\s*(?:please )?(?:why|how|what|is|can you explain|explain|review|assess|check|inspect|edit|update|revise|compare|critique)\b/.test(
        clause,
      ) &&
      !/\b(create|generate|prepare|deliver|produce)\b/.test(clause)
    )
      continue;
    const performance = /\b(?:performance|kpi)s?\b/.test(clause);
    if (gallery && !performance && !/\b(?:solution (?:design|architecture)|dedicated (?:editable )?architecture|architecture (?:deliverable|design|slide))\b/.test(clause))
      continue;
    if (performance) views.add('performance');
    if (!performance || /\bsolution (?:design|architecture)/.test(clause)) views.add('solution');
  }
  return [...views];
}
export const architectureGuidance =
  'Default new solution design and architecture deliverables to pptx_gen unless the user specifies another format. Keep requested Excel catalogues separate. Preserve existing formats for edits and do not regenerate on review alone. Use a dedicated Solution architecture exhibit graph, process or swimlane slide with connected steps, interfaces and boundaries. Choose native shapes or Mermaid per diagram. For performance architecture include separate Performance map and KPI tree process slides, calculation inputs, owners, comparative data and decision workflow.';
export function architectureIssues(request: string, pages: Frame[]) {
  const required = architectureIntent(request);
  const sourceArchitecture = !requiresNative(request) && pages.some(p =>
    (!/\bdedicated\b/i.test(request) || /architecture|solution design/i.test(p.title ?? '')) &&
    p.type === 'mermaid' && /^\s*(?:C4(?:Context|Container|Component|Dynamic|Deployment)|architecture-beta)\b/i.test(p.mermaid ?? ''));
  const diagrams = pages.filter(
    (p) =>
      p.exhibit?.blocks.some(
        (b) => (b.kind === 'graph' && b.edges.length) || (b.kind === 'layers' && b.rows.length >= 3),
      ) ||
      ((p.type === 'process' || p.type === 'swimlane') && p.diagram?.wires.length),
  );
  const issues: string[] = [];
  if (
    required.includes('solution') && !sourceArchitecture &&
    !diagrams.some(
      (p) =>
        !/performance|kpi/i.test(p.title) &&
        (p.exhibit?.blocks.some(
          (b) =>
            (!/\b(?:editable|native|attached connectors)\b/i.test(request) && b.kind === 'layers' && b.rows.length >= 3) ||
            (b.kind === 'graph' &&
              (/architecture/i.test(p.title) || b.nodes.every((n) => n.detail || n.role)) &&
              (connected(b) || ((p.design?.baseId ?? p.design?.id)==='data-architecture' && !!architectureRows('pipelines',b)))),
        ) ||
          (/architecture/i.test(p.title) &&
            !!p.diagram?.wires.length)),
    )
  )
    issues.push(
      'Include a dedicated solution architecture slide with editable components and attached connectors.',
    );
  if (required.includes('performance')) {
    if (!diagrams.some((p) => /performance (?:map|architecture)|management map/i.test(p.title)))
      issues.push('Include an editable performance map with owners and decisions.');
    if (!diagrams.some((p) => /KPI (?:tree|architecture)|metric tree/i.test(p.title)))
      issues.push('Include an editable KPI tree that traces inputs to measures.');
  }
  return issues;
}
