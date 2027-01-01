import type { Solution } from './model';
import { readSlides } from './office';
import { projectStory, type Purpose } from './deck';
import Pptx from 'pptxgenjs';
import { canvas, compose, mastersFor } from '../pptxgen/exhibits';
import { storyboard } from '../pptxgen/storyboard';
import { renderFrame } from '../pptxgen/composition';
import { critique } from '../pptxgen/critic';
import type { Frame } from '../pptxgen/storyboard';

async function reconstructPages(story: ReturnType<typeof projectStory>) {
  const { pages, font } = storyboard(story);
  if (!pages.some(p => p.exhibit || p.diagram)) return pages;

  const deck = new Pptx();
  deck.layout = canvas(story).layout;
  if (pages.some(p => p.exhibit)) mastersFor(deck, story, font);
  const { signal } = new AbortController();
  for (const [index, page] of pages.entries()) {
    if (page.exhibit) {
      await compose(deck, story, page, font, index + 1, pages.length, false, signal);
    } else if (page.diagram) {
      // Composition reflows the graph below the measured title. Recreate that
      // geometry from the source before comparing the serialized slide.
      await renderFrame(deck, story, page, font, index + 1, pages.length, [], false);
    }
  }
  return pages;
}

export async function evaluateRender(
  s: Solution,
  pptx: Buffer,
  pdf: Buffer,
  source: string,
  revision: string,
  purpose: Purpose = 'pitch',
  plan?: Frame[],
) {
  const pages = plan ?? await reconstructPages(projectStory(s, source, revision, Buffer.alloc(0), purpose));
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
