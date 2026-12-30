import { z } from 'zod';
import { recipes, variation, type Design } from './catalog';
import { bind, carries, draft, libraryId, questions, regionFor, starterId, type Entry } from './definitions';
import { bridges, storyTopics } from './story-guidance';

// Never serialize a settings object, customer data, job history or gallery copy.
export const transfer = z
  .object({
    schemaVersion: z.literal(1),
    baseId: starterId,
    baseVersion: z.number().int().positive(),
    revise: z.string().regex(libraryId).optional(),
    revision: z.number().int().positive().optional(),
    topic: z.enum(['layout', ...storyTopics]),
    draft,
  })
  .strict();
export type Transfer = z.infer<typeof transfer>;

export function exchangePacket(base: Design, available: Design[], entry?: Entry) {
  const other =
    available.find((d) => d.id !== base.id && d.family === base.family && d.kind === 'closing') ??
    available.find((d) => d.id !== base.id);
  if (!other) throw Error('At least two templates must be enabled');
  const template: Transfer = transfer.parse({
    schemaVersion: 1,
    baseId: base.id,
    baseVersion: base.version,
    ...(entry ? { revise: entry.id, revision: entry.version } : {}),
    topic: entry?.definition.topic ?? 'layout',
    draft: entry?.definition.draft ?? {
      style: variation.strip().parse(base),
      carry: 'decision',
      steps: [
        {
          template: base.id,
          question: 'context',
          transition: 'decision',
          evidence: 'source',
          missing: 'flag',
        },
        {
          template: other.id,
          question: 'decision',
          transition: 'action',
          evidence: 'owner',
          missing: 'flag',
        },
      ],
    },
  });
  const permitted = base.recipe === 'architecture' ? ['architecture'] : recipes[base.kind];
  return {
    instructions: [
      'Develop a generic reusable presentation design based on my request. Return only the revised contents of template as JSON. Keep schemaVersion, baseId, baseVersion, revise and revision unchanged. Never include customer details, URLs, assets or extra keys.',
      'Edit draft.style for a visible improvement or leave it unchanged when I request a storyboard-only update. Select a topic and one carry key. Include baseId once in 2 to 5 steps. Each step uses a different template and a different question. Preserve logical continuity through transitions and require evidence.',
      'Only for a recipe listed under pairedRegions, draft.regions may have names equal to the mapped value and primaryPercent an integer from 35 to 65. Otherwise omit regions.',
    ],
    choices: {
      topics: ['layout', ...storyTopics],
      templates: available.map(({ id, kind }) => ({ id, kind })),
      questions,
      transitions: bridges,
      carry: carries,
      evidence: ['source', 'owner', 'unit-period', 'acceptance-test', 'decision-record'],
      missing: ['flag', 'omit'],
      style: {
        recipe: permitted,
        heading: 'integer 23 through 29',
        spacing: ['compact', 'regular', 'open'],
        emphasis: ['plain', 'rule', 'band'],
        split: ['primary', 'equal', 'secondary'],
        density: 'any',
      },
      pairedRegions: Object.fromEntries(permitted.map((r) => [r, regionFor(base.id, r)])),
    },
    template,
  };
}
export function validateTransfer(
  input: Transfer,
  baseId: string,
  revise: string | undefined,
  pool: Design[],
  current?: Entry,
) {
  const base = pool.find((d) => d.id === baseId);
  if (
    !base ||
    baseId !== input.baseId ||
    input.baseVersion !== base.version ||
    input.revise !== revise ||
    current?.id !== revise ||
    input.revision !== current?.version ||
    (current && current.definition.baseId !== baseId)
  )
    throw Error('Export the current template again and apply the change to that version.');
  const { schemaVersion, topic, draft } = input;
  bind(
    {
      id: revise ?? 'lib-0000000000000000',
      version: 1,
      definition: {
        schemaVersion,
        baseId,
        topic,
        draft,
        versions: draft.steps.map((s) => pool.find((d) => d.id === s.template)?.version ?? 0),
      },
    },
    pool,
  );
}
