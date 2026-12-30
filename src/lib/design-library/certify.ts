import { bridges } from './story-guidance';
import { questions, type Entry } from './definitions';
import { patternFor } from './architecture-patterns';
import { seedStories, renderStories } from './story-examples';
import { randomInt } from 'node:crypto';
import type { ProductionOptions } from '../pptxgen/produce';
import { produce } from '../pptxgen/produce';
import { reviewPageImages } from '../artifact-preview/validation';
import { packs, pilot, density, type Design, type Density } from './catalog';
import { specimen, referenceLayouts } from './examples';
import { Blocked } from './budget';
export type Sample = { key: string; file: Buffer; mime: string };
const pptx = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
export async function render(
  layouts: Design[],
  level: Density,
  baseline = false,
  blind = false,
  options: ProductionOptions = {},
  entry?: Entry,
) {
  const story = specimen(layouts, level, baseline, blind);
  if (entry) {
    const { carry, steps } = entry.definition.draft;
    story.slides.forEach((slide, i) => {
      const s = steps[i];
      slide.speakerNotes = [
        questions[s.question],
        'Carry the same ' + carry + '. Check ' + s.evidence + ' and ' + s.missing + ' if missing.',
        slide.speakerNotes,
        bridges[s.transition],
      ]
        .filter(Boolean)
        .join('\n');
    });
  }
  const deck = await produce(story, options);
  if (
    !deck.pdf ||
    !deck.review.passed ||
    deck.review.verified !== 'render' ||
    deck.plan.pages.length !== layouts.length ||
    (!baseline &&
      deck.plan.pages.some((f, i) => {
        const expected = patternFor(layouts[i].baseId ?? layouts[i].id);
        return (
          f.design?.id !== layouts[i].id ||
          f.design.version !== layouts[i].version ||
          (!!expected && f.placement?.layout !== 'architecture-' + expected)
        );
      }))
  )
    throw new Blocked('Render or editability check failed for ' + layouts[0].id + ' (' + level + ')');
  return { buffer: deck.buffer, pdf: deck.pdf, digest: deck.review.digest! };
}
export async function buildPilot(options: ProductionOptions = {}, galleryOnly = false) {
  const files: Sample[] = [];
  const answers: Record<string, boolean> = {};
  const digests: Record<string, string> = {};
  const signal = options.signal ?? new AbortController().signal;
  for (const pack of packs) {
    const layouts = referenceLayouts(pack.layouts);
    for (const level of density) {
      if (galleryOnly && level !== 'normal') continue;
      const { digest, buffer, pdf } = await render(layouts, level, false, false, options);
      digests[pack.family + '-' + level] = digest;
      if (level !== 'normal') continue;
      const original = galleryOnly ? undefined : await render(layouts, level, true, false, options);
      if (original) digests[pack.family + '-baseline'] = original.digest;
      files.push({ key: pack.family, file: buffer, mime: pptx });
      const images = await reviewPageImages(pdf, signal, true);
      const prior = original && (await reviewPageImages(original.pdf, signal, true));
      layouts.forEach((d, i) => {
        if (layouts.indexOf(d) !== i) return;
        files.push({ key: d.id, file: Buffer.from(images[i], 'base64'), mime: 'image/jpeg' });
        if (!prior || !pilot.some((p) => p.id === d.id)) return;
        answers[d.id] = randomInt(2) === 1;
        for (const left of [true, false]) {
          const data = answers[d.id] === left ? images[i] : prior[i];
          files.push({
            key: d.id + (left ? '-a' : '-b'),
            file: Buffer.from(data, 'base64'),
            mime: 'image/jpeg',
          });
        }
      });
    }
  }
  const examples = seedStories();
  const stories = await renderStories(examples, options);
  digests.storytelling = stories.digest;
  files.push({ key: 'storytelling', file: stories.buffer, mime: pptx });
  examples.forEach(({ structure }, i) =>
    files.push({
      key: 'story-' + structure.topic,
      file: Buffer.from(stories.images[i], 'base64'),
      mime: 'image/jpeg',
    }),
  );
  return { files, answers, digests };
}
export function score(answers: Record<string, boolean>, votes: Record<string, 'a' | 'b' | 'tie'>) {
  if (!pilot.every((p) => Object.hasOwn(answers, p.id) && ['a', 'b', 'tie'].includes(votes[p.id])))
    throw new Blocked('Rate all twelve comparisons');
  const groups = packs.map((p) => {
    const rows = pilot.filter((d) => d.family === p.family);
    const wins = rows.filter((d) => votes[d.id] === (answers[d.id] ? 'a' : 'b')).length;
    const losses = rows.filter((d) => votes[d.id] === (answers[d.id] ? 'b' : 'a')).length;
    return { family: p.family, wins, losses };
  });
  const wins = groups.reduce((n, p) => n + p.wins, 0);
  return { wins, groups, passed: wins >= 9 && groups.every((g) => g.losses <= 2) };
}
export function visualPass(reviews: { better: boolean; regression: boolean }[]) {
  return (
    reviews.length === 3 && reviews.every((v) => !v.regression) && reviews.filter((v) => v.better).length >= 2
  );
}
