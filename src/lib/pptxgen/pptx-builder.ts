import { produce } from './produce';
/**
 * PPTX Builder - Generate PowerPoint presentations using PptxGenJS
 *
 * Creates professional presentations with multiple slide types and themes.
 * Supports optional AI image generation for image slides.
 */

import * as fs from 'fs';
import type { SlideDefinition, PptxResult, ThemeName } from '@/types/pptx-gen';
import type { ImageGenToolArgs } from '@/types/image-gen';
import { getTheme, mapLegacyTheme } from './themes';
import { generateImage, isImageGenEnabled } from '../image-gen/provider-factory';
import { type DisclaimerConfig } from '../disclaimer';

// ============ Builder Options ============

export interface PptxOptions {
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
    const { buffer, review, plan } = await produce(
      {
        ...options,
        theme: legacy.theme,
        accentColor: theme.accentColor,
        footer: options.disclaimerConfig?.enabled ? options.disclaimerConfig.fullText : undefined,
      },
      {
        convert: options.convert,
        image: async (slide) => {
          if (enabled && slide.imagePrompt) {
            try {
              const result = await generateImage({
                prompt:
                  slide.imagePrompt +
                  '\nRender only the standalone image. Omit page titles, logos, page numbers, overlays and borders.',
                style: (slide.imageStyle as ImageGenToolArgs['style']) || 'infographic',
                aspectRatio: '16:9',
                resolution: (slide.imageResolution as ImageGenToolArgs['resolution']) || '1K',
              });
              if (result.success && result.imageHint?.filepath) {
                const bytes = await fs.promises.readFile(result.imageHint.filepath);
                imageSlides++;
                return bytes;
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
    if (review.issues.some((issue) => issue.startsWith('Slide ') || issue.includes('count changed')))
      throw Error(review.issues.join(' '));
    return {
      buffer,
      review,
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
