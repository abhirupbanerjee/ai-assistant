import { z } from 'zod';
import { alternative, starters, variation, type Design } from './catalog';
import {
  bridges,
  needs,
  positiveCues,
  storyNeeds,
  storyTopics,
  type NeedId,
  type Bridge,
} from './story-guidance';
import { architectureViews, viewIds } from './views';

export const libraryId = /^lib-[a-f0-9]{16}$/;
export const starterId = z.enum(starters.map((d) => d.id) as [string, ...string[]]);
export const questions = {
  context: 'What problem or boundary matters?',
  evidence: 'What does the evidence establish?',
  choice: 'Which option fits the requirements?',
  transaction: 'How does one case move through the service?',
  exception: 'Who recovers a failed transaction?',
  controls: 'Which controls protect the service?',
  delivery: 'Who delivers what and when?',
  impact: 'How will the outcome be measured?',
  decision: 'What decision or commitment is needed?',
};
export const carries = ['caseId', 'measure', 'requirement', 'owner', 'milestone', 'decision'] as const;
export const topicBase: Record<NeedId, string> = {
  'evidence-action': 'priority-actions',
  'case-walkthrough': 'solution-design',
  'requirement-proof': 'relevant-credentials',
  'outcome-decision': 'decision-brief',
  'risk-response': 'delivery-risks',
  'phase-result': 'delivery-phase',
  'cost-decision': 'cost-proposal',
  'service-handoff': 'service-handoffs',
  'signal-action': 'operating-kpis',
  'inputs-meaning': 'measure-definition',
  'gap-explanation': 'explain-difference',
  'baseline-choice': 'option-comparison',
  'comparison-adaptation': 'current-future',
  'idea-pilot': 'launch-roadmap',
};
export const step = z
  .object({
    template: starterId,
    question: z.enum(Object.keys(questions) as [keyof typeof questions, ...(keyof typeof questions)[]]),
    transition: z.enum(Object.keys(bridges) as [Bridge, ...Bridge[]]),
    evidence: z.enum(['source', 'owner', 'unit-period', 'acceptance-test', 'decision-record']),
    missing: z.enum(['flag', 'omit']),
  })
  .strict();
// Native renderers own geometry. Only explicitly supported paired content slots
// may override the built-in split. The same contract is pinned with later edits.
const paired = z
  .object({
    names: z.enum([
      'headline-detail',
      'claim-evidence',
      'left-right',
      'lead-measures',
      'activities-deliverables',
    ]),
    primaryPercent: z.number().int().min(35).max(65),
  })
  .strict();
export function regionFor(id: string, recipe: string) {
  if (id === 'delivery-phase' && recipe === 'services') return 'activities-deliverables';
  if (id === 'key-personnel-cv') return;
  switch (recipe) {
    case 'brief':
      return 'claim-evidence';
    case 'split':
      return 'headline-detail';
    case 'contrast':
    case 'peers':
      return 'left-right';
    case 'leader':
      return 'lead-measures';
  }
}
export const draft = z
  .object({
    style: variation,
    regions: paired.optional(),
    carry: z.enum(carries),
    steps: z.array(step).min(2).max(5),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (
      d.style.density !== 'any' ||
      new Set(d.steps.map((s) => s.template)).size !== d.steps.length ||
      new Set(d.steps.map((s) => s.question)).size !== d.steps.length
    )
      ctx.addIssue({ code: 'custom', message: 'Require all densities, distinct templates and questions' });
  });
export const schema = z
  .object({
    schemaVersion: z.literal(1),
    baseId: starterId,
    topic: z.enum(['layout', ...storyTopics] as [NeedId | 'layout', ...(NeedId | 'layout')[]]),
    draft,
    versions: z.array(z.number().int().positive()).min(2).max(5),
  })
  .strict();
export type Definition = z.infer<typeof schema>;
export type Entry = { id: string; version: number; definition: Definition };
export type Candidate = Entry & {
  status: string;
  slot: string;
  cost: string;
  evidence: {
    sources: string[];
    author: string;
    reviewer: string;
    grades: { better: boolean; regression: boolean }[];
    reference: string;
    digest: string;
  };
};
export function bind(entry: Entry, pool: Design[]) {
  const { id, version } = entry;
  const {
    baseId,
    versions,
    draft: { style, steps, regions },
  } = schema.parse(entry.definition);
  const base = pool.find((d) => d.id === baseId && !d.baseId);
  if (
    !base ||
    !libraryId.test(id) ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    !steps.some((s) => s.template === baseId) ||
    versions.length !== steps.length ||
    (base.recipe === 'architecture' && style.recipe !== 'architecture')
  )
    throw Error('Invalid template binding');
  if (regions && regionFor(baseId, style.recipe) !== regions.names) throw Error('Unsupported region binding');
  const design = { ...alternative(base, style, version), id, baseId, ...(regions ? { regions } : {}) };
  const slides = steps.map(({ template }, i) => {
    const source = pool.find((d) => d.id === template && !d.baseId);
    if (!source || source.version !== versions[i]) throw Error('Reference changed');
    return template === baseId ? design : source;
  });
  return { design, slides };
}
export function matchBoard(entries: Entry[], brief: string) {
  const cues = positiveCues(brief);
  const topics = storyNeeds(cues);
  return (
    entries.find(({ id }) => cues.some((c) => c.includes(id))) ??
    entries.find(
      ({ definition: { baseId, topic } }) =>
        (topic !== 'layout' && topics.includes(topic)) ||
        viewIds.some((v) => v === baseId && cues.some((c) => architectureViews[v][1].test(c))) ||
        cues.some((c) => c.toLowerCase().includes(baseId.replaceAll('-', ' '))),
    )
  );
}
// Only fixed vocabulary and validated identifiers enter the planning prompt.
export function directions(entry: Entry) {
  const {
    baseId,
    topic,
    draft: { carry, steps },
  } = schema.parse(entry.definition);
  if (!libraryId.test(entry.id)) throw Error('Unknown ID');
  return [
    'Optional approved storyboard for ' +
      (topic === 'layout' ? baseId : needs[topic].name) +
      '. Respect the requested scope, format, exclusions, slide count and supplied template first. Never invent evidence. Keep the same ' +
      carry +
      ' throughout. Use scene.templateId when compatible.',
    ...steps.map(
      (s, i) =>
        i +
        1 +
        '. ' +
        questions[s.question] +
        ' ' +
        (s.template === baseId ? entry.id : s.template) +
        ' (' +
        s.template +
        ', ' +
        starters.find((d) => d.id === s.template)!.kind +
        '). Require ' +
        s.evidence +
        '. If missing, ' +
        s.missing +
        '. ' +
        bridges[s.transition],
    ),
  ].join('\n');
}
