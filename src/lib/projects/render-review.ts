import type { Solution } from './model';
import { readSlides } from './office';
import { projectStory, type Purpose } from './deck';
import Pptx from 'pptxgenjs';
import { canvas, compose, mastersFor } from '../pptxgen/exhibits';
import { storyboard } from '../pptxgen/storyboard';
import { critique } from '../pptxgen/critic';
import type { Frame } from '../pptxgen/storyboard';

export async function evaluateRender(
  s: Solution,
  pptx: Buffer,
  pdf: Buffer,
  source: string,
  revision: string,
  purpose: Purpose = 'pitch',
  plan?: Frame[],
) {
  // Independently reconstruct the evidence from the solution for imported test files.
  const story = projectStory(s, source, revision, Buffer.alloc(0), purpose);
  const outline = plan ? undefined : storyboard(story);
  const pages = plan ?? outline!.pages;
  if (outline && pages.some((p) => p.exhibit)) {
    const deck = new Pptx();
    deck.layout = canvas(story).layout;
    mastersFor(deck, story, outline.font);
    for (const [index, p] of pages.entries())
      if (p.exhibit)
        await compose(
          deck,
          story,
          p,
          outline.font,
          index + 1,
          pages.length,
          false,
          new AbortController().signal,
        );
  }
  const review = await critique(pptx, pages, pdf);
  const slides = readSlides(pptx);
  slides.forEach((slide, i) => {
    const notes = slide.text.split('\nNotes\n')[1] ?? '';
    if (!notes.includes('Workbook ' + source) || !notes.includes('Site revision ' + revision))
      review.issues.push('Slide ' + (i + 1) + ' · Source revision mismatch.');
  });
  review.passed = review.issues.length === 0;
  if (!review.passed) review.verified = 'draft';
  return review;
}
