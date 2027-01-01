import * as fs from 'fs';
import * as path from 'path';
import { getOutputDirectory } from '../output-directory';
import { v4 as uuidv4 } from 'uuid';
import { getToolConfigAsync, getThreadContext, addThreadOutput, addWorkspaceOutput } from '@/lib/db/compat';
import { getRequestContext } from '@/lib/request-context';
import { generateWithGoogle } from './providers/gemini-imagen';
import { generateWithOpenAI } from './providers/openai';
import { imageSettings } from './settings';
import { processSvg, SvgValidationError, svgTextRequirements, svgInstructions } from './svg';
import { recordTokenUsage } from '../token-logger';
import { imageMime, openAIDefaults } from './catalog';
import { processImage, getFileExtension } from './image-processor';
import { getDisclaimerConfigIfEnabled } from '../disclaimer';
import type {
  ImageGenConfig,
  ImageGenToolArgs,
  ImageProvider,
  ImageStyle,
  GeneratedImage,
  ImageGenResponse,
  ImageHint,
  OutputFormat,
  GeminiProviderConfig,
} from '@/types/image-gen';

// ===== Configuration =====

export const IMAGE_GEN_DEFAULTS: ImageGenConfig = {
  activeProvider: 'gemini',
  providers: {
    openai: openAIDefaults,
    gemini: {
      enabled: true,
      defaultModel: 'gemini-3.1-flash-image',
      proModel: 'gemini-3-pro-image',
      aspectRatio: '16:9',
    },
    // Imagen 4 is deprecated (shutdown: August 17, 2026). Disabled by default.
    // Retain historical fields for existing stored configurations.
    imagen: {
      enabled: false,
      fastModel: 'gemini-3.1-flash-image',
      standardModel: 'gemini-3-pro-image',
      ultraModel: 'gemini-3-pro-image',
      aspectRatio: '16:9',
    },
  },
  defaultStyle: 'infographic',
  defaultResolution: '1K',
  enhancePrompts: true,
  addSafetyPrefixes: true,
  imageProcessing: {
    maxDimension: 2048,
    format: 'webp',
    quality: 85,
    generateThumbnail: true,
    thumbnailSize: 400,
  },
};

export async function getImageGenConfig(): Promise<ImageGenConfig> {
  const config = await getToolConfigAsync('image_gen');

  const scoped = await imageSettings(getRequestContext().organizationId, config?.config ?? {});
  if (scoped) {
    const stored = scoped as Partial<ImageGenConfig>;
    return {
      ...IMAGE_GEN_DEFAULTS,
      ...stored,
      providers: {
        openai: stored.providers?.openai,
        gemini: { ...IMAGE_GEN_DEFAULTS.providers.gemini, ...stored.providers?.gemini },
        imagen: { ...IMAGE_GEN_DEFAULTS.providers.imagen, ...stored.providers?.imagen },
      },
      imageProcessing: {
        ...IMAGE_GEN_DEFAULTS.imageProcessing,
        ...stored.imageProcessing,
      },
    };
  }

  return IMAGE_GEN_DEFAULTS;
}

export async function isImageGenEnabled(): Promise<boolean> {
  const config = await getToolConfigAsync('image_gen');
  return config?.isEnabled ?? false;
}

// ===== Smart Provider Selection =====

interface ProviderSelection {
  provider: 'gemini' | 'openai';
  model: string;
}

/**
 * Categories where Gemini Nano Banana Pro is the PRIMARY choice.
 * These styles benefit from the Pro model's superior quality:
 * - Text-heavy styles (infographic, poster)
 * - Photorealism styles (photo, product-mockup) — previously handled by Imagen 4
 */
const GEMINI_PRO_CATEGORIES: ImageStyle[] = ['infographic', 'poster', 'photo', 'product-mockup'];

/**
 * Classify a prompt into the best image style when LLM selects "auto".
 * Uses keyword matching and prompt content analysis.
 */
export function classifyPromptToStyle(prompt: string, defaultStyle: ImageStyle): ImageStyle {
  const p = prompt.toLowerCase();

  // Infographic: data, statistics, comparison, timeline, facts
  if (
    /(infographic|data visualization|stats|statistics|compare|comparison|timeline|facts|metrics|kpi|dashboard)/.test(
      p,
    )
  ) {
    return 'infographic';
  }

  // Chart / data visualization: specific chart types, data points, axes
  // Note: chart_gen is the preferred tool for real data charts.
  // When image_gen is used, we fall back to infographic which commonly includes chart elements.
  if (/(chart|graph|bar chart|pie chart|line graph|scatter plot|histogram|data points)/.test(p)) {
    return 'infographic';
  }

  // Diagram / technical drawing: architectural, structural, scientific
  // Note: diagram_gen is the preferred tool for editable technical diagrams.
  // When image_gen is used, we fall back to illustration.
  if (
    /(diagram|schematic|architecture|system design|wiring|circuit|anatomy|cross-section|blueprint|entity relationship|er diagram|uml)/.test(
      p,
    )
  ) {
    return 'illustration';
  }

  // Process flow: steps, workflow, sequence, flowchart
  // Note: diagram_gen is the preferred tool for editable flowcharts.
  // When image_gen is used, we fall back to infographic which commonly shows step-by-step processes.
  if (
    /(process flow|workflow|step by step|sequence|flowchart|decision tree|user journey|pipeline|stages)/.test(
      p,
    )
  ) {
    return 'infographic';
  }

  // Poster: promotional, event, campaign, headline
  if (/(poster|flyer|event poster|promotional|campaign|billboard|announcement|invitation)/.test(p)) {
    return 'poster';
  }

  // Photo: photorealistic, portrait, landscape, editorial
  if (
    /(photo|photorealistic|photography|portrait|landscape|editorial|realistic image|picture of|snapshot)/.test(
      p,
    )
  ) {
    return 'photo';
  }

  // Product mockup: product, packaging, e-commerce, catalog
  if (/(product mockup|packaging|e-commerce|catalog|product shot|merchandise|3d render.*product)/.test(p)) {
    return 'product-mockup';
  }

  // Icon: icon, favicon, app icon, small logo, glyph
  if (/(icon|favicon|app icon|glyph|pictogram|symbol|small logo|ui icon)/.test(p)) {
    return 'icon';
  }

  // Social media: social, instagram, linkedin, twitter, post
  if (
    /(social media|instagram|linkedin|twitter|facebook|tiktok|post|story|reel|thumbnail|cover image)/.test(p)
  ) {
    return 'social-media';
  }

  // Illustration: artistic, drawing, sketch, painting, concept art
  if (
    /(illustration|drawing|sketch|painting|concept art|watercolor|digital art|cartoon|comic|manga)/.test(p)
  ) {
    return 'illustration';
  }

  // Default fallback
  return defaultStyle;
}

function selectPrimaryProvider(style: ImageStyle, config: ImageGenConfig): ProviderSelection | null {
  if (config.activeProvider === 'openai' && config.providers.openai)
    return { provider: 'openai', model: config.providers.openai.model };
  if (config.activeProvider === 'gemini' && config.providers.gemini.enabled) {
    return { provider: 'gemini', model: getGeminiModelForCategory(style, config.providers.gemini) };
  }
  return null;
}

function getGeminiModelForCategory(style: ImageStyle, config: GeminiProviderConfig): string {
  if (GEMINI_PRO_CATEGORIES.includes(style)) {
    return config.proModel;
  }
  return config.defaultModel;
}

// ===== Prompt Enhancement (Google Best Practices) =====

/**
 * Detect the infographic sub-mode based on prompt content.
 * Data charts, process flows, and general infographics need distinct rendering guidance
 * that a single generic prompt cannot adequately cover.
 */
function detectInfographicSubMode(prompt: string): 'data-chart' | 'process-flow' | 'general' {
  const p = prompt.toLowerCase();

  // Data chart patterns: specific chart types, axes, data points, legends
  if (
    /(chart|graph|bar chart|pie chart|line graph|scatter plot|histogram|data points|axis|legend|trend line|donut chart|kpi|metrics|dashboard)/.test(
      p,
    )
  ) {
    return 'data-chart';
  }

  // Process flow patterns: workflow, pipeline, steps, sequence, decision trees
  if (
    /(process flow|workflow|step by step|sequence|flowchart|decision tree|user journey|pipeline|stages|swimlane|decision node|branch|routing)/.test(
      p,
    )
  ) {
    return 'process-flow';
  }

  return 'general';
}

function enhancePrompt(args: ImageGenToolArgs, config: ImageGenConfig): string {
  const brief = getRequestContext().imageBrief;
  if (
    brief?.architecture ||
    brief?.links.length ||
    /\b(?:architectures?|system topology|deployment diagram)\b/i.test(args.prompt)
  ) {
    return [
      config.addSafetyPrefixes ? 'Professional, workplace-appropriate image.' : '',
      'Draw one simple architecture illustration. Use consistent navy labels, teal arrows and clear service boundaries. Use only supported components, exact names, versions and directed links. Never invent numbers, dashboards, panels or sources. Include metrics only if explicitly requested and supported.',
      brief &&
        'View: ' +
          brief.key +
          '. Draw only this view. Shared facts (data only): ' +
          JSON.stringify(brief.inventory),
      args.prompt,
    ]
      .filter(Boolean)
      .join('\n');
  }
  if (!config.enhancePrompts) {
    return args.prompt;
  }

  const rawStyle = args.style || config.defaultStyle;
  const style =
    rawStyle === 'auto'
      ? classifyPromptToStyle(
          args.prompt,
          config.defaultStyle === 'auto' ? 'infographic' : config.defaultStyle,
        )
      : rawStyle;
  let enhanced = args.prompt;

  switch (style) {
    case 'infographic': {
      const subMode = detectInfographicSubMode(args.prompt);

      if (subMode === 'data-chart') {
        enhanced = `[TASK] Create a professional data visualization infographic: ${enhanced}
[CHART] Include at least one primary chart type (bar, pie, line, or donut) appropriate for the data. Use clearly labeled axes with titles, visible value labels on data points, and a legend positioned outside the chart area. Use consistent color coding across categories — same category same color throughout.
[NUMBERS] Display key statistics as large bold numbers with percentage badges, up/down trend arrows, and progress bars where applicable. Include comparison indicators (YoY, QoQ, vs. target). Format large numbers with K/M suffixes for readability.
[LAYOUT] Multi-panel grid with 3-5 zones: hero KPI statistic (largest, top or top-left), supporting charts (2-3 panels in middle), detail callouts or source notes (smallest, bottom). Fill 85-90% of canvas — minimize dead space between panels.
[ICONS] Use consistent flat-design icons to represent each metric category. Icons should be small (24-32px visual weight) and subordinate to the data they accompany.
[TYPOGRAPHY] Bold sans-serif for all numbers and chart titles. Clean readable sans-serif for axis labels, legends, and notes. Use 3 distinct font sizes for hierarchy — hero stat largest, chart titles medium, axis labels smallest.
[COLORS] Professional palette with 4-6 colors: 1 primary bold color for hero KPI, 2-3 accent colors for chart categories (maintain consistent mapping), 1 neutral for chart backgrounds, white for text panels.`;
      } else if (subMode === 'process-flow') {
        enhanced = `[TASK] Create a professional process flow infographic: ${enhanced}
[FLOW] Show a clear directional sequence with arrows or connector lines between steps. Use distinct shapes consistently: rounded rectangles for process steps, diamonds for decision points, circles/ovals for start/end terminals. Number each step prominently.
[STRUCTURE] If showing a pipeline or multi-stage process, use horizontal lanes or vertical columns with clear separation lines. Each stage should have a title bar, representative icon, and brief description (1-2 lines).
[DECISIONS] For decision trees or branching logic, show yes/no or conditional paths clearly diverging from decision diamonds. Use different colors for different branches. Label each branch with the condition.
[LAYOUT] Left-to-right progression for sequential processes, top-to-bottom for hierarchical flows. Fill 85-90% of canvas. Include a title banner at the top with the process name and a one-line description.
[ICONS] Use a distinct flat-design icon for each process stage, lane, or decision type. Icons should be consistent in size (~32px visual weight) and style throughout.
[TYPOGRAPHY] Bold sans-serif for step titles and numbers, regular sans-serif for descriptions. Step numbers should be large and visually prominent (contained in circles or badges).
[COLORS] Use 4-6 colors: 1 primary for the main flow path, 2-3 accent colors for branches/swimlanes, 1 neutral background, 1 distinct color for decision nodes. Gray out optional or secondary paths slightly.`;
      } else {
        enhanced = `[TASK] Create a comprehensive, information-dense professional infographic: ${enhanced}
[LAYOUT] Multi-section panel grid layout. Fill the entire canvas — target 85-90% utilization with minimal dead space. Use modular card zones with clear visual separation (thin borders, subtle shadows, or color blocks). Include 4-8 distinct information zones arranged in a balanced grid.
[HIERARCHY] Three-tier visual structure:
- TIER 1: Hero statistic or headline (largest, most prominent, bold sans-serif)
- TIER 2: Supporting data panels with charts, comparisons, or explanatory content
- TIER 3: Detail callouts, source notes, or contextual footnotes (smallest)
[DATA DISPLAY] For any data points use: large bold numbers, percentage badges, up/down trend arrows, progress bars, or comparison indicators. Include at least one visual data element (bar chart, donut chart, timeline, or comparison table).
[ICONS] Use professional flat-design icons and pictograms to represent each concept or category. Each data panel should have a distinct icon. Icons should be consistent in style and size throughout the infographic.
[TYPOGRAPHY] Bold sans-serif for all titles and statistics. Clean, highly-readable sans-serif for body text. Use 3 distinct font sizes to establish hierarchy — large for hero stats, medium for section headers, small for details and notes.
[COLORS] Professional color scheme with 4-6 colors: 1 primary bold color for hero elements and key data, 2-3 supporting accent colors for category differentiation, 1 neutral background color, white or near-white for text panels. Use color consistently — same category = same color throughout the infographic.`;
      }
      break;
    }

    case 'poster':
      enhanced = `[TASK] Create a professional promotional poster: ${enhanced}
[CONTENT ZONES] Structure into 3-4 distinct vertical zones:
- ZONE 1 (top 30%): Hero headline in bold display sans-serif, supporting tagline below
- ZONE 2 (middle 40%): Key details (date, time, venue, speakers) with icons beside each
- ZONE 3 (bottom 20%): Call-to-action element (button-style text, QR code, or URL), sponsor/organizer logo area
- Optional ZONE 4 (bottom 10%): Footer with fine print, social handles, or disclaimers
[TYPOGRAPHY SYSTEM] Three-tier font sizing:
- TIER 1: Hero headline — largest, bold condensed sans-serif, readable from 3m distance
- TIER 2: Key details — medium weight, clear sans-serif, high contrast against background
- TIER 3: Fine print — smallest, regular weight, legible at close range only
[VISUAL ANCHOR] Include one dominant graphic element — illustration, abstract shape, or symbolic icon — positioned to draw the eye to the headline zone. Do not let it compete with the headline.
[COLOR] Professional palette with one dominant brand color as background/base, one high-contrast accent for CTA and key details, white or near-white for headline text. Add 1-2 supporting neutrals.
[BACKGROUND] Solid color, subtle gradient, or geometric pattern. Avoid photographic backgrounds that compete with text legibility.
[DISTANCE] Design for viewing from 1-3 meters distance. Print-ready quality with bleed margin awareness.`;
      break;

    case 'illustration':
      enhanced = `[TASK] Create a professional illustration: ${enhanced}
[SUBJECT] Clearly depicted central subject with appropriate detail. If the concept is abstract, use a recognizable visual metaphor or scene to convey the idea concretely.
[STYLE] Clean, modern vector illustration with flat or subtly shaded color blocks (no photo-textures). Consistent stroke weights throughout (2-3px implied). Rounded corners on interface elements, organic curves on characters/objects. Isometric or front-facing perspective as appropriate for the subject.
[COLOR PALETTE] 5-7 colors maximum: 1-2 dominant subject colors, 1-2 supporting accent colors, 1 background color (light neutral or transparent), 1-2 neutral/shading colors for depth.
[COMPOSITION] Subject-centered with balanced framing. Include subtle contextual elements (background shapes, environment hints) to ground the illustration without overwhelming the main subject. Suitable for use as a hero image in presentations and documents.
[QUALITY] Clean lines, consistent style, no artifacts or blurring. Professional presentation-grade output suitable for corporate use.`;
      break;

    case 'photo':
      enhanced = `[TASK] Create a photorealistic image: ${enhanced}
[COMPOSITION] Professional photography principles: rule of thirds or center-weighted composition as appropriate for the subject. Appropriate depth of field — shallow (f/2.8 equivalent) for portraits and isolated subjects, deep (f/8+ equivalent) for landscapes and environmental scenes. Subject clearly dominant in frame with intentional negative space.
[LIGHTING] Match lighting to subject mood:
- Corporate/professional: bright, even studio lighting, soft shadows
- Editorial: directional window light, moderate contrast
- Environmental: natural golden hour or overcast diffusion
- Product: three-point studio lighting with subtle rim light
[QUALITY] 35mm full-frame DSLR aesthetic equivalent. Clean, noise-free, tack-sharp on subject. Professional color grading with natural skin tones and accurate whites. Authentic micro-details (texture, fabric weave, surface imperfections) that signal photorealism.
[STYLE] Editorial/commercial photography crossover. No CGI or 3D-rendered appearance — the result should look like a real photograph taken with a physical camera. No artificial glow, HDR halo, or over-processed look.`;
      break;

    case 'product-mockup':
      enhanced = `[TASK] Create a professional product mockup photograph: ${enhanced}
[PRODUCT] Product as the undisputed hero — centered and occupying 60-70% of frame. Tack-sharp focus edge-to-edge on product surface. Accurate color representation with no color cast on the product itself.
[ANGLE] Front-facing hero angle (slightly elevated, approximately 15° above center) unless an alternative angle is specified. For packaging, show 2 visible faces where possible.
[BACKGROUND] Pure white infinity sweep (#FFFFFF) with seamless floor-to-wall transition for e-commerce style. Or contextual lifestyle scene if specified in the prompt. Zero distractions in frame.
[LIGHTING] Professional product studio setup:
- Key light: soft diffused from above-front, revealing product contours
- Fill light: subtle from opposite side to reduce harsh shadows
- Rim/edge light: optional, for glass/metal products to define edges
- Result: gentle contact shadow beneath product, no harsh drop shadows
[MATERIAL HANDLING] Lighting adapts to material:
- Matte surfaces: soft even illumination, no hotspots
- Glossy/glass: controlled specular highlights, no blown reflections
- Metallic: gradient reflections to communicate material, not mirror-like
[STYLE] E-commerce marketplace ready. Clean, commercial, brand-safe. No props, hands, or contextual elements unless explicitly requested in the prompt.`;
      break;

    case 'icon':
      enhanced = `[TASK] Create a simple, recognizable icon: ${enhanced}
[STYLE] Minimal flat design icon: filled silhouette style (not outlined) unless an outline better communicates the concept. Clean geometric construction with consistent 2px stroke width for any internal lines. Slightly rounded corners (2-3px radius) — not fully circular, not razor-sharp. Single primary color on transparent background.
[CONSTRUCTION] Design on a 24x24px base grid with 2px internal padding. All elements should align to the pixel grid. Simplicity priority: if a detail is invisible at 16px, remove it entirely.
[RECOGNIZABILITY] Distinctive silhouette that communicates the concept without relying on fine detail. Test mental model: should be recognizable in 200ms at 24px display size.
[FORMAT] Square 1:1 canvas. Subject optically centered (not mathematically — adjust for visual weight of shapes). 15-20% padding on all sides. No text whatsoever.
[FAMILY] If part of an icon set, maintain consistent: stroke width, corner radius, fill density, and optical size across all icons in the set.`;
      break;

    case 'social-media':
      enhanced = `[TASK] Create a professional social media graphic: ${enhanced}
[PLATFORM AWARE] Optimize layout for the intended platform:
- Feed post (1:1 or 4:5): bold headline top-third, visual center, CTA bottom
- Story (9:16): vertical flow with CTA at thumb-reach zone (bottom 25%)
- LinkedIn/Professional: clean, data-forward, minimal decorative elements
- Banner/Header: left-weighted content with right-side negative space for profile picture overlay
[SAFE ZONES] Leave 10% margin on all edges. For Stories, leave top 15% clear (overlapped by platform UI). For feed posts, keep critical content away from bottom 8% (overlapped by engagement bar on some platforms).
[CONTENT STRUCTURE]
- Headline: large, bold, maximum 6-8 words
- Supporting text: 1-2 lines maximum, medium weight
- Visual: icon, illustration, or data visualization supporting the message
- Brand element: small logo or handle in consistent position
[ENGAGEMENT HOOK] Include one visual attention-grabber: a bold statistic, striking contrast, unexpected color accent, or compelling (but workplace-appropriate) visual element.
[STYLE] Vibrant digital-native design. Slightly bolder colors than print designs — compensate for screen brightness variation across devices. Optimized for mobile-first viewing at approximately 400px wide.`;
      break;
  }

  if (config.addSafetyPrefixes) {
    enhanced = `Professional, workplace-appropriate image. ${enhanced}`;
  }

  return enhanced;
}

// ===== Storage =====

async function saveImage(
  buffer: Buffer,
  thumbnailBuffer: Buffer | undefined,
  args: ImageGenToolArgs,
  provider: ImageProvider,
  model: string,
  metadata: {
    width: number;
    height: number;
    format: string;
    sizeBytes: number;
    enhancedPrompt?: string;
    revisedPrompt?: string;
    review?: import('../artifact-review/agent').Report;
    diagnostics?: Record<string, unknown>;
    generationTimeMs: number;
  },
): Promise<GeneratedImage> {
  const requestContext = getRequestContext();
  const threadId = requestContext.threadId;

  if (!threadId) {
    throw new Error('No thread context available for image generation');
  }

  const threadContext = await getThreadContext(threadId);

  if (!threadContext.exists) {
    throw new Error(`Thread ${threadId} not found - cannot save generated image`);
  }

  const imageId = uuidv4();
  const outputDir = getOutputDirectory();

  const extension = metadata.format === 'svg' ? 'svg' : getFileExtension(metadata.format as OutputFormat);
  if (
    imageMime(buffer) !== (metadata.format === 'svg' ? 'image/svg+xml' : 'image/' + metadata.format) ||
    (thumbnailBuffer && imageMime(thumbnailBuffer) !== 'image/webp')
  )
    throw Error('Invalid output image format.');
  const filename = `${imageId}.${extension}`;
  const filepath = path.join(/* turbopackIgnore: true */ outputDir, filename);
  fs.writeFileSync(filepath, buffer);

  let thumbnailFilename: string | undefined;
  if (thumbnailBuffer) {
    thumbnailFilename = `${imageId}_thumb.webp`;
    const thumbnailPath = path.join(/* turbopackIgnore: true */ outputDir, thumbnailFilename);
    fs.writeFileSync(thumbnailPath, thumbnailBuffer);
  }

  const generationConfig = JSON.stringify({
    provider,
    model,
    prompt: args.prompt,
    enhancedPrompt: metadata.enhancedPrompt,
    revisedPrompt: metadata.revisedPrompt,
    style: metadata.diagnostics?.style,
    aspectRatio: metadata.diagnostics?.aspectRatio,
    resolution: metadata.diagnostics?.resolution,
    width: metadata.width,
    height: metadata.height,
    format: metadata.format,
    review: metadata.review,
    view: requestContext.imageBrief?.key,
    diagnostics: metadata.diagnostics,
    generationTimeMs: metadata.generationTimeMs,
    thumbnailFilename,
  });

  if (
    !fs.readFileSync(filepath).equals(buffer) ||
    (thumbnailBuffer &&
      thumbnailFilename &&
      !fs.readFileSync(path.join(outputDir, thumbnailFilename)).equals(thumbnailBuffer))
  )
    throw Error('Image storage check failed.');
  await requestContext.generation?.check();
  let docId: number;
  let downloadUrlPrefix: string;

  if (threadContext.isWorkspace) {
    const result = await addWorkspaceOutput(
      threadContext.workspaceId!,
      threadContext.sessionId!,
      threadContext.actualThreadId || null,
      filename,
      filepath,
      'image',
      metadata.sizeBytes,
      generationConfig,
      null,
    );
    docId = result.id;
    downloadUrlPrefix = '/api/workspace-documents';
  } else {
    const result = await addThreadOutput(
      threadId,
      null,
      filename,
      filepath,
      'image',
      metadata.sizeBytes,
      generationConfig,
      null,
    );
    docId = result.id;
    downloadUrlPrefix = '/api/documents';
  }

  return {
    id: imageId,
    filename,
    filepath,
    url: `${downloadUrlPrefix}/${docId}/download`,
    thumbnailUrl: thumbnailFilename ? `${downloadUrlPrefix}/${docId}/download?thumbnail=true` : undefined,
    width: metadata.width,
    height: metadata.height,
    provider,
    model,
    prompt: args.prompt,
    enhancedPrompt: metadata.enhancedPrompt,
    revisedPrompt: metadata.revisedPrompt,
    cached: false,
    generatedAt: new Date().toISOString(),
  };
}

// ===== Raw Buffer Generation =====

export interface ImageBufferResult {
  success: boolean;
  buffer: Buffer;
  thumbnail?: Buffer;
  provider: ImageProvider;
  model: string;
  enhancedPrompt: string;
  diagnostics?: Record<string, unknown>;
  revisedPrompt?: string;
  metadata: {
    width: number;
    height: number;
    format: string;
    sizeBytes: number;
  };
  svgFailure?: SvgValidationError;
  error?: { code: string; message: string };
}

export async function generateImageBuffer(
  args: ImageGenToolArgs,
  correction?: SvgValidationError,
  generationId = uuidv4(),
  attempt: 'initial' | 'validation' | 'review' = 'initial',
): Promise<ImageBufferResult> {
  const config = await getImageGenConfig();
  const brief = getRequestContext().imageBrief;
  const architecture =
    brief?.architecture ||
    brief?.links.length ||
    /\b(?:architectures?|system topology|deployment diagram)\b/i.test(args.prompt);
  const style =
    architecture && (!args.style || args.style === 'auto')
      ? 'illustration'
      : (args.style ?? config.defaultStyle);
  const resolvedStyle =
    style === 'auto'
      ? classifyPromptToStyle(
          args.prompt,
          config.defaultStyle === 'auto' ? 'infographic' : config.defaultStyle,
        )
      : style;
  const primary = selectPrimaryProvider(resolvedStyle, config);
  const failure = (message: string): ImageBufferResult => ({
    success: false,
    provider: primary?.provider ?? 'gemini',
    model: primary?.model ?? '',
    buffer: Buffer.alloc(0),
    enhancedPrompt: '',
    metadata: { width: 0, height: 0, sizeBytes: 0, format: '' },
    error: { code: 'GENERATION_ERROR', message },
  });
  if (!primary || config.activeProvider === 'none' || !(await isImageGenEnabled()))
    return failure('Image generation is disabled. Check Image Generation settings.');
  if (args.provider && args.provider !== primary.provider)
    return failure('Image provider changed. Retry explicitly to use the newly selected provider.');
  const svg = args.svg === true;
  const providerConfig = primary.provider === 'openai' ? config.providers.openai! : config.providers.gemini;
  const ctx = getRequestContext();
  const effective = {
    ...args,
    style: resolvedStyle,
    resolution: args.resolution ?? config.defaultResolution,
    aspectRatio: args.aspectRatio ?? providerConfig.aspectRatio,
  };
  const requirements = svg ? svgTextRequirements(ctx.userMessage?.trim() || args.prompt) : undefined;
  const enhancedPrompt =
    enhancePrompt(effective, config) + (requirements ? svgInstructions(requirements, correction) : '');
  const started = Date.now();
  let diagnostics: Record<string, unknown> | undefined;
  try {
    await ctx.generation?.check();
    const input = { ...effective, prompt: enhancedPrompt, svg };
    const result =
      primary.provider === 'openai'
        ? await generateWithOpenAI(input, config.providers.openai!)
        : await generateWithGoogle(
            input,
            svg ? 'gemini-nano-banana-3' : primary.model,
            config.providers.gemini,
          );
    diagnostics = {
      ...result.diagnostics,
      ...(correction ? { svgRetryFor: correction.rule } : {}),
    };
    await ctx.generation?.check();
    const options = { ...config.imageProcessing };
    if (ctx.imageBrief?.png) options.format = 'png';
    const disclaimer = await getDisclaimerConfigIfEnabled();
    const processed = svg
      ? await processSvg(result.buffer, options, disclaimer, requirements)
      : await processImage(result.buffer, options, disclaimer);
    const { originalWidth, originalHeight, width, height } = processed.metadata;
    diagnostics = {
      ...diagnostics,
      format: processed.metadata.format,
      originalWidth,
      originalHeight,
      width,
      height,
      ...(svg
        ? {
            textChecked: 'textChecked' in processed && processed.textChecked,
            includePng: !!brief?.includePng,
          }
        : {}),
    };
    console.info('[ImageGen] Output', diagnostics);
    return {
      success: true,
      buffer: processed.main,
      thumbnail: processed.thumbnail,
      provider: primary.provider,
      model: result.model,
      enhancedPrompt,
      metadata: processed.metadata,
      diagnostics,
    };
  } catch (e) {
    if (!diagnostics && e instanceof Error && 'diagnostics' in e)
      diagnostics = e.diagnostics as Record<string, unknown>;
    ctx.generation?.signal.throwIfAborted();
    if (svg && e instanceof SvgValidationError) {
      diagnostics = { ...diagnostics, svgValidation: { rule: e.rule, message: e.message } };
      return { ...failure(e.message), diagnostics, svgFailure: e };
    }
    const message =
      e instanceof Error &&
      /^(Google |OpenAI |Unsupported image |Invalid OpenAI |Invalid Google )/.test(e.message)
        ? e.message
        : 'Image generation or processing failed. Check provider status before retrying.';
    diagnostics ??= {
      model: svg && primary.provider === 'gemini' ? 'gemini-nano-banana-3' : primary.model,
      usage: {},
    };
    return { ...failure(message), diagnostics };
  } finally {
    if (diagnostics) {
      const timing = {
        generationId,
        attempt,
        durationMs: Date.now() - started,
        outcome: diagnostics.width ? 'validated' : diagnostics.svgValidation ? 'rejected' : 'failed',
      };
      Object.assign(diagnostics, timing);
      const usage = (diagnostics.usage ?? {}) as {
        totalTokenCount?: number;
        promptTokenCount?: number;
        candidatesTokenCount?: number;
      };
      const author = diagnostics.svgUsage as
        | {
            model: string;
            total?: number;
            inputTokens?: number;
            outputTokens?: number;
            estimateUsd?: number;
            reasoning?: number;
          }
        | undefined;
      // Record bounded facts even on failures with no billable usage row.
      console.info('[ImageGen] Attempt', {
        ...timing,
        provider: primary.provider,
        model: diagnostics.model,
        svg,
        rule: (diagnostics.svgValidation as { rule: string } | undefined)?.rule,
        tokens: usage.totalTokenCount,
        authorTokens: author?.total,
        inputEstimateUsd: diagnostics.inputEstimateUsd,
        outputEstimateUsd: diagnostics.outputEstimateUsd,
        authorEstimateUsd: author?.estimateUsd,
      });
      if (author?.total)
        recordTokenUsage({
          category: 'autonomous',
          model: author.model,
          totalTokens: author.total,
          inputTokens: author.inputTokens,
          outputTokens: author.outputTokens,
          metadata: {
            operation: 'svg_authoring',
            ...timing,
            estimateUsd: author.estimateUsd,
            reasoning: author.reasoning,
          },
        });
      if (diagnostics.usage && Object.keys(usage).length)
        recordTokenUsage({
          category: 'autonomous',
          model: String(diagnostics.model),
          totalTokens: usage.totalTokenCount,
          usage,
          metadata: { operation: 'image_generation', provider: primary.provider, svg, ...diagnostics },
        });
    }
  }
}

// ===== Main Generation Function (with DB save) =====

export async function generateImage(args: ImageGenToolArgs): Promise<ImageGenResponse> {
  const startTime = Date.now();
  const config = await getImageGenConfig();

  if (config.activeProvider === 'none') {
    return {
      success: false,
      error: {
        code: 'DISABLED',
        message: 'Image generation is disabled by administrator',
      },
    };
  }

  const brief = getRequestContext().imageBrief;
  const providerConfig =
    config.activeProvider === 'openai' ? config.providers.openai : config.providers.gemini;
  if (!providerConfig)
    return {
      success: false,
      error: { code: 'GENERATION_ERROR', message: 'Configure the selected image provider.' },
    };
  args = {
    ...args,
    provider: config.activeProvider,
    // A resolved chat brief owns the format. An unsolicited tool argument
    // must not override a workspace that has opted out of SVG by default.
    svg: brief?.png ? false : (brief ? brief.svg : args.svg) || config.defaultSvg || false,
  };
  const generationId = uuidv4();
  let rawResult = await generateImageBuffer(args, undefined, generationId);
  const attempts = [rawResult.diagnostics];
  const failure = rawResult.svgFailure;
  if (failure?.retryable) {
    // A validation retry and a reviewer regeneration share one per-file budget.
    // Never replay the whole tool, save, or an ambiguous provider failure.
    const policy = await import('../artifact-review/config')
      .then(({ getPolicy }) => getPolicy())
      .catch(() => undefined);
    if (policy?.enabled && policy.autoCorrect && policy.cycles > 0 && policy.imageRetries > 0) {
      const ctx = getRequestContext();
      ctx.generation?.signal.throwIfAborted();
      ctx.onImageRetry?.(failure.message);
      rawResult = await generateImageBuffer(args, failure, generationId, 'validation');
      attempts.push(rawResult.diagnostics);
    }
  }
  const retried = attempts.length > 1;

  if (!rawResult.success || rawResult.error) {
    console.info('[ImageGen] Result', {
      generationId,
      outcome: 'failed',
      attempts: attempts.length,
      durationMs: Date.now() - startTime,
    });
    if (args.svg && attempts[0]) {
      // Rejected output never reaches review. Retain only bounded attempt facts.
      try {
        const { recordSummary } = await import('../artifact-review/config');
        const { imageAttemptMetrics } = await import('../artifact-review/media');
        recordSummary({
          at: new Date().toISOString(),
          format: 'image',
          passed: false,
          calls: 0,
          tokens: 0,
          edits: 0,
          checks: 0,
          peers: 0,
          durationMs: Date.now() - startTime,
          author: String(attempts[0].model ?? rawResult.model),
          verificationFailure: rawResult.svgFailure?.rule ?? 'provider or processing failure',
          image: {
            ...imageAttemptMetrics(attempts),
            dimensions: 'Unavailable',
            provider: rawResult.provider,
            generationStatus: 'failed',
          },
        });
      } catch {
        console.warn('[ImageGen] Failed to record validation summary', generationId);
      }
    }
    return {
      success: false,
      error: retried
        ? {
            code: 'GENERATION_ERROR',
            message:
              'SVG retry failed. ' +
              (rawResult.error?.message ?? 'No valid image returned.') +
              ' No image saved. Request PNG if editability is optional.',
          }
        : rawResult.error || { code: 'GENERATION_ERROR', message: 'Unknown error' },
    };
  }

  try {
    const { reviewImage } = await import('../artifact-review/media');
    const reviewedArgs = {
      ...args,
      aspectRatio: args.aspectRatio ?? providerConfig.aspectRatio,
      resolution: args.resolution ?? config.defaultResolution,
    };
    const { candidate, review } = await reviewImage(
      rawResult,
      reviewedArgs,
      async (next) => {
        const result = await generateImageBuffer(next, undefined, generationId, 'review');
        attempts.push(result.diagnostics);
        return result;
      },
      false,
      !retried,
      attempts.slice(0, -1),
    );
    const diagnostics = {
      ...candidate.diagnostics,
      format: candidate.metadata.format,
      attempts,
      ...(retried ? { svgRecovered: true } : {}),
    };
    rawResult = candidate;
    const savedImage = await saveImage(
      rawResult.buffer,
      rawResult.thumbnail,
      args,
      rawResult.provider,
      rawResult.model,
      {
        diagnostics,
        review,
        width: rawResult.metadata.width,
        height: rawResult.metadata.height,
        format: rawResult.metadata.format,
        sizeBytes: rawResult.metadata.sizeBytes,
        enhancedPrompt: rawResult.enhancedPrompt,
        revisedPrompt: rawResult.revisedPrompt,
        generationTimeMs: Date.now() - startTime,
      },
    );

    console.info('[ImageGen] Result', {
      generationId,
      outcome: review.passed ? 'verified' : 'draft',
      svgRecovered: retried,
      attempts: attempts.length,
      durationMs: Date.now() - startTime,
    });
    const imageHint: ImageHint = {
      id: savedImage.id,
      url: savedImage.url,
      filepath: savedImage.filepath,
      thumbnailUrl: savedImage.thumbnailUrl,
      width: savedImage.width,
      height: savedImage.height,
      alt:
        (review.passed ? '' : 'Draft · ') +
        `Generated ${args.style || 'image'}: ${args.prompt.substring(0, 100)}`,
    };

    return {
      success: true,
      review,
      digest: review.digest,
      message: review.passed ? 'Image saved and reviewed.' : 'Draft image. Report remaining review issues.',
      imageHint,
      metadata: {
        provider: rawResult.provider,
        model: rawResult.model,
        prompt: args.prompt,
        enhancedPrompt: rawResult.enhancedPrompt,
        revisedPrompt: rawResult.revisedPrompt,
        diagnostics,
        view: getRequestContext().imageBrief?.key,
        processingTimeMs: Date.now() - startTime,
      },
    };
  } catch {
    getRequestContext().generation?.signal.throwIfAborted();
    console.info('[ImageGen] Result', {
      generationId,
      outcome: 'save_unconfirmed',
      attempts: attempts.length,
      durationMs: Date.now() - startTime,
    });
    return {
      success: false,
      error: {
        code: 'IMAGE_SAVE_UNCONFIRMED',
        message: 'Image storage could not be confirmed. Check attachments before retrying.',
      },
    };
  }
}
