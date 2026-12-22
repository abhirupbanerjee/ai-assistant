import { SlideProblem } from './problem';
import { produce } from './produce';
/**
 * PPTX Builder - Generate PowerPoint presentations using PptxGenJS
 *
 * Creates professional presentations with multiple slide types and themes.
 * Supports optional AI image generation for image slides.
 */

import type { SlideDefinition, PptxResult, ThemeName } from '@/types/pptx-gen';
import type { ImageGenToolArgs } from '@/types/image-gen';
import { getTheme, mapLegacyTheme } from './themes';
import { generateImageBuffer, isImageGenEnabled } from '../image-gen/provider-factory';
import { type DisclaimerConfig } from '../disclaimer';

// ============ Builder Options ============

export interface PptxOptions {
  figures?: import('./figures').Figure[];
  reviewer?: import('./review-agent').ReviewOptions;
  evidenceMap?: import('./planning').Evidence[];
  decisionData?: import('./decision').Decision;
  brief?: import('@/types/pptx-gen').PresentationBrief;
  font?: string;
  maxSlides?: number;
  request?: string;
  logo?: Buffer;
  convert?: (b: Buffer) => Promise<Buffer>;
  title: string;
  slides: SlideDefinition[];
  theme?: ThemeName;
  /** Accent color for highlights, chart fills, stat numbers (hex, e.g. "#3B82F6") */
  accentColor?: string;
  organizationName?: string;
  disclaimerConfig?: DisclaimerConfig | null;
}

export class PptxBuilder {
  constructor(private options: PptxOptions) {}
  async generate(): Promise<PptxResult> {
    const options = this.options,
      legacy = mapLegacyTheme(options.theme as string);
    const theme = getTheme(legacy.theme, options.accentColor || legacy.accentColor);
    const enabled =
      !options.slides.some(s=>s.type==='exhibit') && options.slides.some((s) => s.type === 'image' && s.imagePrompt) && (await isImageGenEnabled());
    let imageSlides = 0,
      failedImages = 0;
    const { buffer, review, plan, revisedSlides } = await produce(
      {
        ...options,
        theme: legacy.theme,
        accentColor: theme.accentColor,
        footer: options.disclaimerConfig?.enabled ? options.disclaimerConfig.fullText : undefined,
      },
      {
        convert: options.convert,
        reviewer: options.reviewer,
        image: async (slide) => {
          if (enabled && slide.imagePrompt) {
            try {
              const args:ImageGenToolArgs={
                prompt:
                  slide.imagePrompt +
                  '\nRender only the standalone image. Omit page titles, logos, page numbers, overlays and borders.',
                style: (slide.imageStyle as ImageGenToolArgs['style']) || 'infographic',
                aspectRatio: '16:9',
                resolution: (slide.imageResolution as ImageGenToolArgs['resolution']) || '1K',
              };
              // Embedded media is private to the draft until the deck passes.
              const raw=await generateImageBuffer(args);
              if(raw.success && !raw.error && raw.provider!=='ascii'){
                const {reviewImage}=await import('../artifact-review/media');
                const {candidate,review:check}=await reviewImage(raw,args,generateImageBuffer,true);
                if(check.passed){
                  imageSlides++;
                  return candidate.buffer;
                }
              }
            } catch {
              /* Keep the authored slide copy as the fallback. */
            }
          }
          failedImages++;
          return undefined;
        },
      },
    );
    // The renderer reports physical pages. A model repair must address
    // every affected authored slide, including those after a continuation.
    const pageIssues = review.issues.filter(issue => /^Slide \d+ · /.test(issue));
    if (pageIssues.length && pageIssues.every(issue =>
      /^Slide \d+ · (?:Missing or clipped content|Overlapping text|Text extends beyond|Text crosses|Line or underline|Cannot verify text placement|Diagram spillover|Overlapping diagram groups)/i.test(issue))) {
      const affected = [...new Set(pageIssues.map(issue => {
        const index = Number(/^Slide (\d+)/.exec(issue)![1]) - 1;
        return (plan.pages[index]?.sourceIndex ?? index) + 1;
      }))];
      const missing = pageIssues.some(issue => issue.includes('Missing or clipped content'));
      throw new SlideProblem('SLIDE_LAYOUT', affected[0], missing ? 'visible content' : 'geometry',
        'Check authored slides ' + affected.join(', ') + '. ' +
        (missing ? 'Keep required phrases verbatim in editable visible objects. Check wrapped labels and clipping.'
          : 'Separate text and connectors. Use full-width tables or graphs and shorten labels.'),
        'render', affected);
    }
    if (review.issues.some((issue) => issue.startsWith('Slide ') || issue.includes('count changed')))
      throw Error(review.issues.join(' '));
    return {
      buffer,
      review,
      revisedSlides,
      slideCount: plan.pages.length,
      fileSize: buffer.length,
      imageSlides,
      failedImages,
    };
  }
}
// ============ Convenience Function ============

export async function generatePptx(options: PptxOptions): Promise<PptxResult> {
  const builder = new PptxBuilder(options);
  return builder.generate();
}
