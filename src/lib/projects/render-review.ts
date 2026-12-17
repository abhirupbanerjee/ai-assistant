import type { Solution } from './model';
import { readSlides } from './office';
import { projectStory, type Purpose } from './deck';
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
  const pages = plan ?? storyboard(projectStory(s, source, revision, Buffer.alloc(0), purpose)).pages;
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
