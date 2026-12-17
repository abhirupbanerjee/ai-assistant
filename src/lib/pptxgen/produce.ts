import { createHash } from 'node:crypto';
import Pptx from 'pptxgenjs';
import { storyboard, type Story, type Frame } from './storyboard';
import { styled, renderFrame, type Asset } from './composition';
import { finishNative } from './native';
import { reviewExport } from './critic';

export interface ProductionOptions {
  signal?: AbortSignal;
  convert?: (b: Buffer) => Promise<Buffer>;
  specialist?: (deck: Pptx, slide: Frame) => Promise<void>;
}
export async function produce(story: Story, options: ProductionOptions = {}) {
  const signal = options.signal ?? new AbortController().signal;
  const repairs: string[] = [];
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
      if (styled.has(frame.type))
        await renderFrame(deck, story, frame, plan.font, i + 1, plan.pages.length, assets[i], compact);
      else if (options.specialist) await options.specialist(deck, frame);
      else throw Error('No renderer for ' + frame.type);
    }
    const buffer = finishNative(
      Buffer.from((await deck.write({ outputType: 'nodebuffer' })) as ArrayBuffer),
      assets,
      plan.pages,
    );
    const { review, pdf } = await reviewExport(buffer, plan.pages, signal, options.convert);
    review.digest = createHash('sha256').update(buffer).digest('hex');
    review.brief = plan.brief;
    review.outline = plan.pages.map((p) => ({
      title: p.title,
      type: p.type,
      sourceSlide: (p.sourceIndex ?? 0) + 1,
    }));
    review.warnings.push(...plan.warnings);
    review.repairs = [...new Set([...repairs, ...plan.repairs])];
    return { buffer, review, pdf, plan };
  }
  // Never retry a generative image operation or a write to the document store.
  const retryable = story.slides.every((s) => styled.has(s.type) || s.type === 'comparison-matrix');
  let first;
  try {
    first = await attempt(false);
  } catch (error) {
    if (!retryable || !(error instanceof Error && error.message.includes('needs more room'))) throw error;
    repairs.push('Reflowed crowded text.');
    return attempt(true);
  }
  if (!first.review.passed && retryable && first.review.issues.some((i) => i.startsWith('Slide '))) {
    repairs.push('Re-rendered with additional spacing after review.');
    const next = await attempt(true);
    if (next.review.passed || next.review.issues.length < first.review.issues.length) return next;
  }
  return first;
}
