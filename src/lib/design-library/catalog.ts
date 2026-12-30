import { compatibleView, specialist, viewPreference } from './views';
import { z } from 'zod';
import type { Frame, Story } from '../pptxgen/storyboard';

export const families = ['executive', 'consulting', 'proposal'] as const;
export type Family = (typeof families)[number];
export const density = ['short', 'normal', 'dense'] as const;
export type Density = (typeof density)[number];

// Every field of a researched design comes from a closed vocabulary. The
// model cannot supply copy, asset references, fonts, code or arbitrary CSS.
export const recipes = {
  title: ['opening', 'split', 'ledger'],
  content: ['statement', 'brief', 'numbered'],
  stats: ['measures', 'leader', 'scoreboard'],
  comparison: ['peers', 'contrast', 'rows'],
  'two-column': ['contrast', 'peers', 'rows'],
  'before-after': ['rows', 'contrast', 'peers'],
  chart: ['plot', 'trend', 'breakdown'],
  table: ['ledger', 'variance', 'matrix'],
  timeline: ['milestones', 'calendar'],
  process: ['steps', 'handoffs'],
  swimlane: ['handoffs', 'steps'],
  agenda: ['index', 'sequence'],
  closing: ['actions', 'commitments'],
  quote: ['voice', 'statement'],
  'metric-cards': ['scorecard', 'targets'],
  'radial-progress': ['targets', 'scorecard'],
  pyramid: ['layers', 'tiers'],
  funnel: ['conversion', 'pipeline'],
  swot: ['assessment', 'risks'],
  team: ['owners', 'directory'],
  'icon-grid': ['capabilities', 'services'],
  'comparison-matrix': ['options', 'matrix'],
  exhibit: ['evidence', 'architecture', 'analysis'],
} as const;
export type Kind = keyof typeof recipes;
export type Recipe = (typeof recipes)[Kind][number];
export const kinds = Object.keys(recipes) as Kind[];
export const variation = z
  .object({
    recipe: z.enum(Object.values(recipes).flat() as [Recipe, ...Recipe[]]),
    heading: z.number().int().min(23).max(29),
    spacing: z.enum(['compact', 'regular', 'open']),
    emphasis: z.enum(['plain', 'rule', 'band']),
    split: z.enum(['equal', 'primary', 'secondary']),
    density: z.enum([...density, 'any']),
  })
  .strict();
export type Variation = z.infer<typeof variation>;
export type Design = Variation & { baseId?: string; regions?: import('./definitions').Definition['draft']['regions']; id: string; family: Family; tags: Family[]; version: number; kind: Kind };
export interface DesignPack {
  family: Family;
  version: number;
  tokens: { accent: string; secondary: string; ink: string };
  layouts: Design[];
}
export interface Selection {
  storyboard?: { id: string; version: number; definition: import('./definitions').Definition };
  pack: Omit<DesignPack, 'layouts'>;
  layouts: Design[];
  // Physical choices, including an explicit native fallback, are frozen for edits.
  pinned?: (Design | null)[];
  bySource?: (Design | null)[][];
  coverInk?: boolean;
  redesign?: number[];
}
export const tokens = {
  executive: { accent: '00675D', secondary: 'AB522D', ink: '102F3A' },
  consulting: { accent: '284AB0', secondary: 'B14C20', ink: '172A50' },
  proposal: { accent: '704075', secondary: '137168', ink: '312039' },
};
type Row = [string, Kind, Recipe, Variation['emphasis'], Variation['spacing']?, Variation['split']?];
const rows: Record<Family, Row[]> = {
  executive: [
    ['board-cover', 'title', 'opening', 'plain', 'open'],
    ['decision-brief', 'content', 'brief', 'rule', 'open', 'primary'],
    ['operating-kpis', 'stats', 'leader', 'rule', 'open', 'primary'],
    ['launch-roadmap', 'timeline', 'milestones', 'rule'],
    ['meeting-agenda', 'agenda', 'index', 'plain'],
    ['strategic-options', 'comparison', 'peers', 'rule'],
    ['policy-change', 'before-after', 'rows', 'band'],
    ['service-targets', 'radial-progress', 'targets', 'plain'],
    ['growth-history', 'chart', 'trend', 'rule', 'open'],
    ['owner-register', 'table', 'matrix', 'band', 'compact'],
    ['customer-voice', 'quote', 'voice', 'plain', 'open'],
    ['leadership-team', 'team', 'owners', 'rule'],
    ['strategic-priorities', 'pyramid', 'tiers', 'band'],
    ['investment-case', 'exhibit', 'evidence', 'plain', 'regular', 'primary'],
    ['priority-actions', 'exhibit', 'analysis', 'rule'],
    ['measure-definition', 'exhibit', 'analysis', 'rule'],
    ['explain-difference', 'exhibit', 'analysis', 'rule'],
    ['role-interaction', 'exhibit', 'analysis', 'rule'],
    ['board-actions', 'closing', 'actions', 'rule'],
  ],
  consulting: [
    ['workshop-cover', 'title', 'split', 'band'],
    ['problem-solution', 'two-column', 'contrast', 'band', 'regular', 'secondary'],
    ['option-comparison', 'comparison', 'rows', 'rule', 'regular', 'primary'],
    ['intake-process', 'process', 'steps', 'plain'],
    ['service-architecture', 'exhibit', 'architecture', 'rule', 'regular', 'primary'],
    ['discovery-findings', 'content', 'numbered', 'rule'],
    ['current-future', 'before-after', 'peers', 'rule'],
    ['service-handoffs', 'swimlane', 'handoffs', 'rule', 'compact'],
    ['diagnostic-swot', 'swot', 'assessment', 'band'],
    ['capability-map', 'icon-grid', 'capabilities', 'plain'],
    ['conversion-funnel', 'funnel', 'conversion', 'plain'],
    ['implementation-waves', 'timeline', 'calendar', 'band', 'compact'],
    ['vendor-matrix', 'comparison-matrix', 'options', 'rule'],
    ['channel-mix', 'chart', 'breakdown', 'plain'],
    ['solution-overview', 'exhibit', 'architecture', 'rule'],
    ['system-context', 'exhibit', 'architecture', 'rule'],
    ['integration-architecture', 'exhibit', 'architecture', 'rule'],
    ['data-architecture', 'exhibit', 'architecture', 'rule'],
    ['deployment-architecture', 'exhibit', 'architecture', 'rule'],
    ['security-architecture', 'exhibit', 'architecture', 'rule'],
    ['project-commitments', 'closing', 'commitments', 'band'],
  ],
  proposal: [
    ['proposal-cover', 'title', 'ledger', 'rule'],
    ['executive-summary', 'content', 'statement', 'rule', 'open'],
    ['introduction', 'two-column', 'peers', 'rule'],
    ['relevant-credentials', 'table', 'matrix', 'rule'],
    ['project-team', 'exhibit', 'architecture', 'plain'],
    ['key-personnel-cv', 'content', 'brief', 'band', 'regular', 'primary'],
    ['delivery-approach', 'process', 'handoffs', 'rule'],
    ['delivery-phase', 'icon-grid', 'services', 'band', 'compact'],
    ['project-timeline', 'timeline', 'calendar', 'rule'],
    ['solution-design', 'exhibit', 'architecture', 'band', 'regular', 'primary'],
    ['service-analysis', 'chart', 'plot', 'plain', 'compact'],
    ['options-analysis', 'comparison', 'contrast', 'rule', 'regular', 'primary'],
    ['delivery-risks', 'table', 'ledger', 'band', 'compact'],
    ['cost-proposal', 'table', 'variance', 'rule', 'regular'],
    ['payment-milestones', 'stats', 'scoreboard', 'rule', 'compact'],
    ['acceptance-criteria', 'closing', 'actions', 'plain', 'compact'],
  ],
};
// Tags describe where a composition is useful. Packs are curated demonstrations,
// not limits on the number of templates or slides a deck may use.
const shared = new Set([
  'content',
  'chart',
  'timeline',
  'exhibit',
  'table',
  'comparison',
  'two-column',
  'process',
  'closing',
  'stats',
  'agenda',
  'team',
  'before-after',
]);
export const packs: DesignPack[] = families.map((family) => ({
  family,
  version: 1,
  tokens: tokens[family],
  layouts: rows[family].map(([id, kind, recipe, emphasis, spacing = 'regular', split = 'equal']) => ({
    family,
    tags: shared.has(kind) ? [...families] : id === 'delivery-phase' ? ['consulting', 'proposal'] : [family],
    version: 1,
    id,
    kind,
    recipe,
    emphasis,
    spacing,
    split,
    density: 'any',
    heading: spacing === 'compact' ? 24 : spacing === 'open' ? 28 : 26,
  })),
}));
export const starters = packs.flatMap((p) => p.layouts);
export const pilot = packs.flatMap((p) =>
  p.family === 'proposal'
    ? [1, 5, 9, 13].map((i) => p.layouts[i])
    : p.family === 'consulting'
      ? p.layouts.slice(1, 5)
      : p.layouts.slice(0, 4),
);
export function alternative(base: Design, raw: unknown, version: number): Design {
  const v = variation.parse(raw);
  if (!(recipes[base.kind] as readonly string[]).includes(v.recipe)) throw Error('Unsupported composition');
  return { ...base, ...v, version };
}
export function familyFor(story: Story): Family {
  const brief = [story.request, story.title, story.brief?.audience, story.brief?.purpose].join(' ');
  if (/\b(government|procurement|ministerial|ministry|public sector|tender|rfp|proposal|bid)\b/i.test(brief))
    return 'proposal';
  if (/\b(board|executive|leadership|strategy)\b/i.test(brief)) return 'executive';
  if (/\b(consult\w*|solution|architecture|transformation|discovery|workshop)\b/i.test(brief))
    return 'consulting';
  return 'executive';
}
export function choose(story: Story, layouts: Design[], family = familyFor(story)): Selection | undefined {
  if (
    story.legacyStyle ||
    /\b(?:use|follow|match|retain|preserve|keep|respect|supplied|provided|existing)\b[^.\n]{0,50}\b(?:template|brand guide|slide master|original layout)\b/i.test(
      story.request ?? '',
    )
  )
    return;
  const pack = packs.find((p) => p.family === family)!;
  // Other families may contribute structure, never conflicting brand tokens.
  if (!layouts.length) return;
  const coverInk =
    !story.theme &&
    !/\b(light theme|white background|plain white|light background)\b/i.test(story.request ?? '');
  return { pack: { family, version: pack.version, tokens: pack.tokens }, layouts, coverInk };
}
// Keep capability grids on their normal layout even in a proposal.
export function isDeliveryPhase(f: Frame) {
  const items = f.iconGridData?.items;
  const labels = [
    /^objectives?$/i,
    /^(key )?activit(y|ies)$/i,
    /^(deliver(y|ables?)|outputs?)$/i,
    /^(expected )?outcomes?$/i,
  ];
  return (
    items?.length === labels.length &&
    labels.every((label, i) => label.test(items[i].title.trim()) && !!items[i].desc?.trim())
  );
}
export function volume(f: Frame): Density {
  const count =
    f.iconGridData?.items.length ??
    f.stats?.length ??
    f.timelineData?.events.length ??
    f.tableData?.rows.length ??
    f.chartData?.categories.length ??
    f.processData?.steps.length ??
    f.swimlaneData?.steps.length;
  const length = [f.content, f.description, f.leftContent, f.rightContent].join('').length;
  return length > 240 || (count ?? 0) >= 5 ? 'dense' : (count ?? 0) <= 2 && length < 75 ? 'short' : 'normal';
}
export function resolve(pages: Frame[], selection?: Selection, intent?: Story['intent']) {
  if (!selection) {
    for (const f of pages) delete f.design;
    return;
  }
  const { pack, layouts, pinned, redesign } = selection;
  let previous = '';
  const parts = new Map<number, number>();
  for (const [i, f] of pages.entries()) {
    delete f.design;
    const source = f.sourceIndex ?? i;
    const part = parts.get(source) ?? 0;
    parts.set(source, part + 1);
    if (f.layout || f.revisionGuide || f.workflowFallback || f.capture || f.hero) continue;
    const frozen = pinned && !redesign?.includes(f.sourceIndex ?? i);
    const kind = f.comparisonMatrixData ? 'comparison-matrix' : f.type;
    const level = volume(f);
    let preferred = isDeliveryPhase(f)
      ? 'delivery-phase'
      : f.timelineData?.gantt
        ? f.timelineData.gantt.unit === 'month'
          ? 'implementation-waves'
          : 'project-timeline'
        : '';
    preferred ||= viewPreference(f) ?? '';
    if (!preferred && pack.family === 'proposal') {
      const topics: [RegExp, string][] = [
        [/\b(cv|résumé|resume|qualifications|curriculum vitae|profile)\b/i, 'key-personnel-cv'],
        [/organi[sz]ation|project team|reporting line/i, 'project-team'],
        [/solution design|registry|architecture/i, 'solution-design'],
        [/credential|past performance|experience|reference/i, 'relevant-credentials'],
        [/risk|mitigation|assumption/i, 'delivery-risks'],
        [/cost|financial|pric|budget|fee|tax/i, 'cost-proposal'],
      ];
      preferred = topics.find(([pattern]) => pattern.test(f.title))?.[1] ?? '';
    }
    const scene = intent?.[f.sourceIndex ?? i];
    const score = (l: Design) =>
      (l.id === scene?.templateId ? 100 : 0) +
      (l.tags.includes(scene?.familyTag ?? pack.family) ? 5 : 0) +
      (l.family === scene?.familyTag ? 18 : 0) +
      (l.id === preferred ? 40 : l.baseId === preferred && l.baseId ? 45 : 0) +
      (l.family === pack.family ? 12 : 0) +
      (l.density === level ? 4 : 0) +
      (l.id === previous ? -1 : 0) +
      (l.spacing === 'compact' && level === 'dense' ? 2 : 0) +
      (f.chartData &&
      l.recipe ===
        (
          { line: 'trend', area: 'trend', pie: 'breakdown', doughnut: 'breakdown', bar: 'plot' } as Record<
            string,
            string
          >
        )[f.chartData.chartType]
        ? 20
        : 0) +
      (l.recipe === 'variance' && /plan|variance|budget/i.test(f.title) ? 6 : 0) +
      (l.recipe === 'ledger' && /income|statement|ledger/i.test(f.title) ? 6 : 0);
    // Specialist fields have stricter content requirements than their underlying native type.
    const fits = (layout: Design) => {
      const d = layout.baseId ? { ...layout, id: layout.baseId } : layout;
      const selected = scene?.templateId === layout.id;
      if (layout.baseId && !selected && (scene?.templateId || selection.storyboard?.id !== layout.id || preferred !== layout.baseId)) return false;
      if (!compatibleView(d.id, f)) return false;
      if (specialist(d.id)) {
        const legacyLayers =
          (d.id === 'service-architecture' || d.id === 'solution-design') &&
          f.exhibit?.blocks.some((b) => b.kind === 'layers');
        return legacyLayers || selected || d.id === preferred || scene?.templateId === d.id;
      }
      if (d.id === 'launch-roadmap') return !f.timelineData?.gantt;
      if (d.id === 'delivery-phase') return isDeliveryPhase(f);
      if (d.id === 'key-personnel-cv') return selected || preferred === d.id || scene?.templateId === d.id;
      if (d.id === 'project-team')
        return f.exhibit?.blocks.some((b) => b.kind === 'graph' && b.direction === 'down');
      if (d.id === 'delivery-risks')
        return f.tableData?.headers.some((v) => /^(rag|risk rating|rag status)$/i.test(v.trim()));
      return true;
    };
    const prior = selection.bySource?.[source];
    const d = frozen
      ? prior
        ? prior[Math.min(part, prior.length - 1)]
        : pinned[i]
      : layouts
          .filter((l) => l.kind === kind && fits(l) && (l.density === 'any' || l.density === level))
          .sort((a, b) => score(b) - score(a) || b.version - a.version)[0];
    if (d && d.kind === kind) {
      f.design = d;
      previous = d.id;
    }
  }
}
export function gap(d: Design) {
  return { compact: 0.09, regular: 0.18, open: 0.28 }[d.spacing];
}
export function ratio(d: Design) {
  if (d.regions) return d.regions.primaryPercent / 100;
  return { equal: 0.5, primary: 0.57, secondary: 0.43 }[d.split];
}
