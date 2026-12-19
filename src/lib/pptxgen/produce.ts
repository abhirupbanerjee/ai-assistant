import { createHash } from 'node:crypto';
import Pptx from 'pptxgenjs';
import { storyboard, type Story, type Frame } from './storyboard';
import { renderFrame, type Asset } from './composition';
import { finishNative } from './native';
import { reviewExport } from './critic';

export interface ProductionOptions {
  signal?: AbortSignal;
  convert?: (b: Buffer) => Promise<Buffer>;
  image?: (slide: Frame) => Promise<Buffer | undefined>;
}
export async function produce(story: Story, options: ProductionOptions = {}) {
  const signal = options.signal ?? new AbortController().signal;
  const repairs: string[] = [];
  const attempts:NonNullable<import('@/types/pptx-gen').PresentationReview['attempts']>=[];
  const images = new Map<number, Buffer | undefined>();
  async function attempt(compact: boolean) {
    signal.throwIfAborted();
    const plan = storyboard(story, compact);
    const deck = new Pptx();
    deck.layout = 'LAYOUT_16x9';
    deck.title = story.title;
    deck.author = story.organizationName || 'AI Assistant';
    deck.subject = story.brief?.decision || story.title;
    deck.theme = { headFontFace: plan.font, bodyFontFace: plan.font };
    const assets: Asset[][] = [];
    for (const [i, frame] of plan.pages.entries()) {
      signal.throwIfAborted();
      assets.push([]);
      const key = frame.sourceIndex ?? i;
      if (frame.type === 'image' && !images.has(key)) images.set(key, await options.image?.(frame));
      if (frame.type === 'image' && !images.get(key)) {
        frame.type = 'content';
        frame.content = frame.content || (!frame.description ? frame.title : '');
        plan.warnings.push('Slide ' + (i + 1) + ' used text because no image was available.');
      }
      try {
        await renderFrame(
          deck,
          story,
          frame,
          plan.font,
          i + 1,
          plan.pages.length,
          assets[i],
          compact,
          images.get(key),
        );
      } catch (e) {
        if (e instanceof Error && !e.message.startsWith('Slide '))
          throw Error('Slide ' + (i + 1) + ' · ' + e.message);
        throw e;
      }
    }
    const buffer = finishNative(
      Buffer.from((await deck.write({ outputType: 'nodebuffer' })) as ArrayBuffer),
      assets,
      plan.pages,
    );
    const { review, pdf } = await reviewExport(buffer, plan.pages, signal, options.convert);
    if (plan.issues.length) {
      review.passed = false;
      review.verified = 'draft';
      review.issues.push(...plan.issues);
    }
    review.digest = createHash('sha256').update(buffer).digest('hex');
    review.brief = plan.brief;
    review.outline = plan.pages.map((p) => ({
      title: p.title,
      type: p.type,
      sourceSlide: (p.sourceIndex ?? 0) + 1,
    }));
    review.warnings.push(...plan.warnings);
    review.repairs = [...new Set([...repairs, ...plan.repairs])];
    attempts.push({digest:review.digest,passed:review.passed,issues:[...review.issues],verified:review.verified});
    review.attempts=attempts;
    return { buffer, review, pdf, plan };
  }
  // Never retry a generative image operation or a write to the document store.

  let first;
  try {
    first = await attempt(false);
  } catch (error) {
    if (!(error instanceof Error && error.message.includes('needs more room'))) throw error;
    repairs.push('Reflowed crowded text.');
    try {
      return await attempt(true);
    } catch (retry) {
      signal.throwIfAborted();
      // Extra pages can exceed the cap. Preserve the original slide and object.
      if (retry instanceof Error && retry.message.includes('pagination exceeds')) throw error;
      throw retry;
    }
  }
  if (!first.review.passed && first.review.issues.some((i) => i.startsWith('Slide '))) {
    repairs.push('Re-rendered with additional spacing after review.');
    const next = await attempt(true).catch((err) => {
      signal.throwIfAborted();
      if (err instanceof Error && err.message.includes('pagination exceeds')) return first;
      throw err;
    });
    if (next.review.passed || next.review.issues.length < first.review.issues.length) return next;
  }
  return first;
}
