import {families,starters} from '../design-library/catalog';
import { z } from 'zod/v4';
import type { SlideDefinition, PptxGenToolArgs } from '@/types/pptx-gen';
import { matches, type Topic } from '../agent-registry/requirements';

// IDs and relationships are bound by the host, never by model or browser.
const text = z.string().trim().min(1).max(220);
export const sceneSchema = z.object({
  templateId: z.enum(starters.map(d=>d.id) as [string,...string[]]).or(z.string().regex(/^lib-[a-f0-9]{16}$/)).optional().catch(undefined),
  familyTag: z.enum(families).optional().catch(undefined),
  question: text,
  takeaway: text,
  visual: text,
  narrative: text.optional(),
  detail: text.optional(),
  sourceLabel: text.optional(),
  transition: text.optional(),
  visible: z.array(text).max(16).optional(),
  links: z
    .array(z.object({ from: text, to: text, label: text.optional() }))
    .max(36)
    .optional(),
});
export type Scene = z.infer<typeof sceneSchema>;
export type Recovery = { reason: 'layout' | 'workflow' | 'evidence'; count: number; guideId?: string;
  substitution?: import('./alternatives').Substitution };
export type Intent = Scene & {
  /** Fact references before interpolation, retained only by the host. */
  figureIds?: string[];
  recovery?: Recovery;
  id: string;
  topic?: Topic;
  refs: string[];
  derived: boolean;
};
export const planGuide =
  'State the audience and decision in the presentation brief. Before writing slides, supply storyboard in order. Make each slide goal and its supporting visual specific enough for another author to rebuild the slide. For a substantive slide enable reconstruction using that slide alone. In narrative write the actual message, not a summary of the task. In visual give exact layout and labels. In detail give exact values, units or named decision paths including exceptions. In sourceLabel identify the supplied source, date and locator or explicitly mark an illustration or unknown. Never invent facts. Keep each field under 120 characters when possible. For each slide give question, takeaway, visual, optional transition, visible (short exact essential labels, qualifiers and figures), and links (from, to and optional label using visible node names). Use the same order for slides. Show comparisons with aligned native measures, architecture with connected systems, deployment with hosting boundaries, service onboarding with owner lanes and approval outcomes. For reconciliation show both records converging on the inspector, then distinct supported outcomes. Only use relationships supported by the brief. When space is tight, use a simple editable diagram or full-width text box. Keep essential evidence visible. Put supporting detail in notes. For long decks keep the plan short. For a targeted edit return just the requested slides in order.';
export function plan(
  args: PptxGenToolArgs,
  topics: Topic[],
  ids: string[] = [],
  previous?: Intent[],
): Intent[] {
  const entries =
    Array.isArray(args.storyboard) && args.storyboard.length <= 100
      ? args.storyboard.map((row) => sceneSchema.safeParse(row).data)
      : [];
  // Partial plans have no reliable offsets. Require a unique match in both directions.
  const key = (v?: string) => (typeof v === 'string' ? v.trim().replace(/\?$/, '').trim().toLowerCase() : '');
  const matchesBySlide =
    entries.length === args.slides.length
      ? undefined
      : args.slides.map((s) =>
          entries.filter((scene) => {
            if (!scene) return false;
            const question = key(scene.question),
              takeaway = key(scene.takeaway);
            return (
              (question && [s.title, s.exhibit?.question].map(key).includes(question)) ||
              (takeaway && [s.title, s.takeaway, s.exhibit?.callout].map(key).includes(takeaway))
            );
          }),
        );
  const supplied =
    matchesBySlide?.map((rows) =>
      rows.length === 1 && matchesBySlide.filter((other) => other.includes(rows[0])).length === 1
        ? rows[0]
        : undefined,
    ) ?? entries;
  return args.slides.map((s, i) => {
    const provided = supplied[i];
    const topic = topics.find((t) => matches(t, s.title));
    const blocks = Array.isArray(s.exhibit?.blocks) ? s.exhibit.blocks.filter(Boolean) : [];
    const visible = [
      ...new Set([
        ...(provided?.visible ?? []),
        ...(Array.isArray(s.exhibit?.required) ? s.exhibit.required : []),
      ]),
    ];
    return {
      figureIds: Array.from(JSON.stringify(s).matchAll(/\{\{fact:([\w-]+)\}\}/g), (m) => m[1]),
      question:
        provided?.question ??
        s.exhibit?.question ??
        (s.title.endsWith('?') ? s.title : 'What does the audience need to know about ' + s.title + '?'),
      takeaway: provided?.takeaway ?? s.takeaway ?? s.exhibit?.callout ?? s.title,
      templateId: provided?.templateId,
      familyTag: provided?.familyTag,
      narrative: provided?.narrative,
      detail: provided?.detail,
      sourceLabel: provided?.sourceLabel,
      visual: provided?.visual ?? (blocks.map((b) => b.kind).join(' + ') || s.type),
      transition: provided?.transition ?? args.slides[i + 1]?.title,
      visible,
      links: provided?.links,
      refs: blocks.flatMap((b) => b.refs ?? []),
      topic,
      derived: !provided,
      id: ids[i] ?? previous?.[i]?.id ?? 's' + (i + 1),
    };
  });
}
export function relationships(s: SlideDefinition) {
  const flow = s.swimlaneData ?? s.processData;
  const labels: string[] = [],
    links: { from: number; to: number; label?: string }[] = [],
    decisions: number[] = [];
  if (flow) {
    for (const step of flow.steps) {
      labels[step.number - 1] = step.title;
      if (step.kind === 'decision') decisions.push(step.number);
    }
    links.push(
      ...(flow.edges ??
        flow.steps.slice(1).map((step, i) => ({ from: flow.steps[i].number, to: step.number }))),
    );
  }
  for (const b of s.exhibit?.blocks ?? [])
    if (b.kind === 'graph') {
      const ids = new Map<string, number>();
      for (const node of b.nodes) {
        labels.push(node.label);
        ids.set(node.id, labels.length);
        if (node.role === 'decision') decisions.push(labels.length);
      }
      for (const e of b.edges) links.push({ from: ids.get(e.from)!, to: ids.get(e.to)!, label: e.label });
    }
  return { labels, links, decisions, owners: flow?.steps.map((v) => v.lane).filter(Boolean) ?? [] };
}
