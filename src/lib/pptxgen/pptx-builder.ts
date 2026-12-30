import type { WorkflowLayout } from '@/types/pptx-gen';
import { pageLayoutProblem } from './text-hint';
import { exportedLimits } from './workflow-pages';
import { produce } from './produce';
/**
 * PPTX Builder - Generate PowerPoint presentations using PptxGenJS
 *
 * Creates professional presentations with multiple slide types and themes.
 * Supports optional AI image generation for image slides.
 */

import type { SlideDefinition, PptxResult, ThemeName } from '@/types/pptx-gen';
import type { ImageGenToolArgs } from '@/types/image-gen';
import { getTheme, hex, mapLegacyTheme, paletteColors } from './themes';
import { generateImageBuffer, isImageGenEnabled } from '../image-gen/provider-factory';
import { type DisclaimerConfig } from '../disclaimer';

// ============ Builder Options ============

export interface PptxOptions {
  designLibrary?: import('./storyboard').Story['designLibrary'];
  intent?: (import('./intent').Intent | undefined)[];
  protectHintNotes?:boolean;
  fallbackSources?: ReadonlyMap<number, readonly string[]>;
  fallbackReferences?: ReadonlyMap<number, string>;
  heldPageCounts?: ReadonlyMap<number, number>;
  /** Whole-deck revisions may reflow within the original brief's bounds. */
  revisionRange?: { min: number; max: number };
  /** Fixed export size for page-scoped revisions. */
  revisionPageCount?: number;
  /** Trusted physical page allocation, indexed by authored slide. */
  revisionPartCounts?: readonly number[];
  preferredPartCounts?: readonly number[];
  legacyContinuations?: ReadonlySet<number>;
  legacyFlows?: ReadonlySet<number>;
  /** Reproduce existing exports before measured table packing was introduced. */
  legacyPagination?: boolean;
  /** Authored slide number and node limit from the last successful export. */
  workflowLimits?: [number, number][];
  workflowLayouts?: WorkflowLayout[];
  visualRecovery?: boolean;
  diagramImages?: ReadonlyMap<number, Buffer>;
  retainedMermaid?: ReadonlyMap<number, {png: Buffer; svg: string}>;
  signal?:AbortSignal;
  allowTextHints?: boolean;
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
  /** Ordered deck colors. The first is primary unless accentColor is supplied. */
  palette?: string[];
  /** Reproduce unaffected pages on scoped edits of older files. */
  legacyStyle?: boolean;
  /** Reproduce the original artwork on scoped edits of saved presentations. */
  styleVersion?: import('./storyboard').Story['styleVersion'];
  organizationName?: string;
  disclaimerConfig?: DisclaimerConfig | null;
}

export class PptxBuilder {
  constructor(private options: PptxOptions) {}
  async generate(): Promise<PptxResult> {
    const options = this.options,
      legacy = mapLegacyTheme(options.theme as string);
    const palette = paletteColors(options.palette);
    const style = options.legacyStyle && (!options.theme || ['light', 'dark'].includes(options.theme))
      ? { theme: 'light' as const, accentColor: '3B82F6' } : legacy;
    const theme = getTheme(style.theme, hex(options.accentColor) ?? palette[0] ?? style.accentColor);
    const enabled =
      !options.slides.some(s=>s.type==='exhibit') && options.slides.some((s) => s.type === 'image' && s.imagePrompt) && (await isImageGenEnabled());
    let imageSlides = 0,
      failedImages = 0;
    const { buffer, review, plan, revisedSlides, pdf } = await produce(
      {
        ...options,
        theme: options.designLibrary && !options.theme ? undefined : style.theme,
        palette,
        accentColor: options.accentColor || palette.length || options.theme && !['light','dark'].includes(options.theme)
          ? theme.accentColor : options.designLibrary?.pack.tokens.accent ?? theme.accentColor,
        footer: options.disclaimerConfig?.enabled ? options.disclaimerConfig.fullText : undefined,
      },
      {
        signal:options.signal,
        allowTextHints: options.allowTextHints,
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
              /* The renderer will preserve the slide with a content brief. */
            }
          }
          failedImages++;
          return undefined;
        },
      },
    );
    if (pdf) await (await import('./rendered-evidence')).restoreRender(buffer, pdf, review);
    const problem = pageLayoutProblem(review.issues, plan.pages, true);
    if (problem) throw problem;
    if (review.issues.some((issue) => issue.startsWith('Slide ') || issue.includes('count changed')))
      throw Error(review.issues.join(' '));
    return {
      buffer,
      review,
      revisedSlides,
      workflowLimits: exportedLimits(plan.pages),
      workflowLayouts: plan.pages.flatMap((p): WorkflowLayout[] =>
        p.workflowFallback || p.workflowPart?.firstDetail
          ? [[p.sourceIndex!+1,p.workflowFallback ?? 'compact']] : !p.workflowPart && !p.revisionGuide && options.slides[p.sourceIndex!]?.diagramPreference === 'mermaid'
            ? [[p.sourceIndex!+1,'original']] : []),
      guides: plan.pages.filter(page => page.revisionGuide),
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
