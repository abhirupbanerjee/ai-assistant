import { z } from 'zod';
import { produce, type ProductionOptions } from '../pptxgen/produce';
import type { Frame } from '../pptxgen/storyboard';
import { reviewPageImages } from '../artifact-preview/validation';
import { Blocked } from './budget';
import { needs, seeds, validPattern, type Pattern } from './story-guidance';
import shipped from './story-seeds.json';

// No images, links, slide jumps, styling instructions or external data references.
const text = z
  .string()
  .trim()
  .min(1)
  .max(150)
  .refine((s) => !/[<>\x00-\x1f\u202a-\u202e\u2066-\u2069]|(?:https?:|www\.|__preview=|@)|^[=+\-]/i.test(s));
const short = text.pipe(z.string().max(55));
const chart = z
  .object({
    kind: z.literal('chart'),
    chartType: z.literal('bar'),
    categories: z.array(short).min(2).max(5),
    series: z
      .array(
        z
          .object({ name: short, values: z.array(z.number().finite().min(0).max(1e9)).min(2).max(5) })
          .strict(),
      )
      .length(1),
    showValues: z.literal(true),
  })
  .strict()
  .refine(
    (b) =>
      b.categories.length === b.series[0].values.length && new Set(b.categories).size === b.categories.length,
  );
const table = z
  .object({
    kind: z.literal('table'),
    headers: z.array(short).length(3),
    columnWidths: z.array(z.number().positive().max(100)).length(3).optional(),
    rows: z.array(z.array(text).length(3)).min(2).max(4),
  })
  .strict();
const items = z
  .object({
    kind: z.enum(['list', 'steps', 'phone', 'screen']),
    title: short,
    items: z
      .array(z.object({ label: short, detail: text }).strict())
      .min(2)
      .max(4),
  })
  .strict();
const schema = z
  .object({
    title: text.pipe(z.string().max(80)),
    question: text,
    transition: text,
    description: text.optional(),
    callout: text,
    blocks: z
      .array(z.union([chart, table, items]))
      .min(1)
      .max(2),
  })
  .strict();
export type StoryContent = z.infer<typeof schema>;
export function storyContent(pattern: Pattern, raw: unknown) {
  if (!validPattern(pattern)) throw new Blocked('Unsupported story combination');
  const content = schema.parse(raw);
  if (content.blocks.map((b) => b.kind).join('-') !== pattern.visual) throw new Blocked('Wrong story visual');
  return content;
}
export function seedStories() {
  return seeds.map((p, i) => ({ structure: p, example: storyContent(p, shipped[i]) }));
}
export function storyFrame(p: Pattern, example: StoryContent): Frame {
  const { title, description, question, transition, callout, blocks } = storyContent(p, example);
  return {
    type: 'exhibit',
    title,
    description,
    speakerNotes: [
      'Illustrative example. All data, names and outcomes are fictional.',
      question,
      transition,
    ].join('\n'),
    exhibit: {
      version: 1,
      question,
      callout,
      blocks,
      ...(p.topic === 'outcome-decision' ? { role: 'closing' as const } : {}),
      ...(blocks.length === 2
        ? {
            layout: 'columns' as const,
            weights:
              p.visual === 'phone-steps'
                ? [39, 61]
                : p.visual === 'table-list'
                  ? [64, 36]
                  : p.visual.startsWith('chart')
                    ? [54, 46]
                    : [52, 48],
          }
        : {}),
    },
  };
}
export const storyMime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
export async function renderStories(rows: ReturnType<typeof seedStories>, options: ProductionOptions = {}) {
  const slides = rows.map(({ structure, example }) => storyFrame(structure, example));
  const deck = await produce(
    {
      title: rows.length === 1 ? needs[rows[0].structure.topic].name : 'Storytelling and visualization examples',
      organizationName: 'Illustrative example',
      request: 'Fictional illustrative training examples.',
      slides,
      theme: 'light',
      accentColor: '714376',
    },
    options,
  );
  const { review, pdf } = deck;
  if (
    !pdf ||
    !review.passed ||
    review.verified !== 'render' ||
    deck.plan.pages.length !== rows.length ||
    review.manifest?.length !== rows.length
  )
    throw new Blocked('Story render failed');
  const images = await reviewPageImages(pdf, options.signal ?? new AbortController().signal, true);
  if (images.length !== rows.length) throw new Blocked('Missing story preview');
  for (const [i, { example }] of rows.entries()) {
    const page = review.manifest[i];
    if (
      page.source !== i + 1 ||
      page.workflowFallback ||
      !images[i] ||
      !page.objects.some((o) => o.kind === 'text') ||
      example.blocks.some(
        (b) => (b.kind === 'table' || b.kind === 'chart') && !page.objects.some((o) => o.kind === b.kind),
      )
    )
      throw new Blocked('Story lost editable content');
  }
  return { images, buffer: deck.buffer, digest: review.digest! };
}
