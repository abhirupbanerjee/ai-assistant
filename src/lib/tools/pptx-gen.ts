import {operation,prepareRecord} from '../db/compat/presentation-revisions';
import {requestedDiagrams} from '../agent-registry/requirements';
import {DeckWorkspace,recoveryIntents} from '../pptxgen/workspace';
import {semanticReview} from '../pptxgen/semantic-review';
import {plan,sceneSchema} from '../pptxgen/intent';
import {merge,pageMap,pageBudget,correctionPositions,revisionLayout,snapshot as revisionSnapshot,verifyUntouched,RevisionProblem,needs} from '../pptxgen/revisions';
import { reviewContinuity, retainChecks } from '../pptxgen/review-continuity';
import { sealReview,fingerprint } from '../pptxgen/disposition';
import { runState } from '../pptxgen/run-state';
import { urls,publicKey,reviewerEvidence,bindCountryNotes } from '../pptxgen/research-check';
import { checkExcerpts, physicalReferences } from '../pptxgen/review-excerpts';
import {
  DEFAULT_REVIEWER_OUTPUT_TOKENS, MAX_REVIEWER_OUTPUT_TOKENS, reviewerOutputTokens, validReviewerOutputTokens,
  MAX_SLIDES, MIN_SLIDE_LIMIT, presentationBudget, validSlideLimit,
} from '../pptxgen/budget';
import { inReviewTurn } from '../artifact-review/turn';
import Ajv, { type ValidateFunction } from 'ajv';
import { SlideProblem } from '../pptxgen/problem';
import { failureInfo,saveReplay } from '../pptxgen/diagnostics';
import { diagramChoice, mixedPreference, restoredDiagrams, restoredMermaid } from '../pptxgen/diagram-choice';
import { prepareExport, checkResearch, textOnlyFallback } from '../pptxgen/research-check';
import { chartLinkSchema, figureSchema } from '../pptxgen/figures';
import { exhibitSchema, evidenceSchema, toolSchema } from '../pptxgen/planning';
import {randomUUID} from 'node:crypto';
import { existingDeck, messageOperation, registerDeck, exportFailure, type Stage } from '../pptxgen/delivery';
import { flowRoles } from '../pptxgen/flow-shapes';
import { presentationWorkflow } from '../pptxgen/reviewer-model';
import { citationConcerns, diagramConcerns, editorialReview, numericalConcerns, storyInstructions, teamSlideGuide } from '../pptxgen/editorial';
/**
 * PPTX Generation Tool
 *
 * Generates PowerPoint presentations (.pptx) with professional themes and layouts.
 * Supports optional AI image generation for image slides via image_gen integration.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ToolDefinition, ValidationResult } from '../tools';
import { numInRange } from '../tool-number';
import type {
  PptxGenToolArgs,
  PptxGenConfig,
  PptxGenResponse,
  SlideDefinition,
  SlideType,
} from '@/types/pptx-gen';
import { deckChecks } from '../agent-registry/requirements';
import { getRequestContext } from '../request-context';
import { getToolConfig } from '../db/compat/tool-config';
import { generatePptx } from '../pptxgen/pptx-builder';
import { getOutputDirectory, generateDocumentFilename } from '../docgen/branding';
import { getThreadContext } from '../db/compat/threads';
import { slideInput } from '../pptxgen/slide-input';
import { checkPayloadSize, checkMemoryForPptx } from '../memory-utils';
import { isImageGenEnabled } from '../image-gen/provider-factory';

// ============ Constants ============

/** Absolute maximum image slides an admin can configure */
const ABSOLUTE_MAX_IMAGE_SLIDES = 50;

/** Maximum payload size in MB */
const MAX_PAYLOAD_MB = 5;

// ============ Default Configuration ============

export const PPTX_GEN_DEFAULTS: PptxGenConfig = {
  reviewEnabled: true,
  reviewerModel: '',
  reviewerOutputTokens: DEFAULT_REVIEWER_OUTPUT_TOKENS,
  reviewerFallback: false,
  captureFailedDecks: false,
  autoCorrect: true,
  defaultTheme: 'light',
  maxSlides: MAX_SLIDES,
  maxImageSlides: 3,
  enableImageGeneration: true,
  maxCharsPerSlide: 500,
  maxDescriptionLength: 300,
  branding: {
    enabled: false,
    logoUrl: '',
    organizationName: '',
  },
};

// ============ Config Schema ============

// Persisted configurations include legacy themes supported by mapLegacyTheme.
const presentationThemes = ['light', 'dark', 'corporate', 'modern', 'minimal', 'bold'];
const pptxGenConfigSchema = {
  type: 'object',
  properties: {
    reviewEnabled: {
      type: 'boolean', title: 'Review rendered presentations', default: true,
      description: 'Send the slide images and presentation data to the reviewer before saving. Unresolved or unavailable reviews produce drafts.',
    },
    reviewerModel: {
      type: 'string', title: 'Presentation reviewer', default: '',
      description: 'Follow the global fallback or choose an eligible vision model for presentations only.',
    },
    reviewerOutputTokens: {
      type: 'number', title: 'Maximum reviewer output tokens per call',
      default: DEFAULT_REVIEWER_OUTPUT_TOKENS, minimum: 1, maximum: MAX_REVIEWER_OUTPUT_TOKENS,
      description: 'Applies to visual review of PowerPoint slides. Defaults to 64,000 and allows up to 128,000. The model and space needed for slide images and text can lower this limit.',
    },
    reviewerFallback: {
      type: 'boolean', title: 'Allow backup for a selected reviewer', default: false,
      description: 'Automatic review can use one eligible backup. Enable this to allow a backup for a named reviewer too. Findings never trigger a model switch.',
    },
    captureFailedDecks: {
      type:'boolean',title:'Capture failed presentations for debugging',default:false,
      description:'Keep encrypted failed or draft presentation inputs and the request in Redis for one hour. Requires configured encryption. Maximum 1 MB. Leave off for sensitive work.',
    },
    autoCorrect: {
      type: 'boolean', title: 'Automatically correct and recheck slides', default: true,
      description: 'Allow one round of validated edits. Keep the original if the revision fails review.',
    },
    defaultTheme: {
      type: 'string',
      title: 'Default Theme',
      enum: presentationThemes,
      default: 'light',
    },
    maxSlides: {
      type: 'number',
      title: 'Max Slides',
      description: 'Maximum rendered slides per presentation, including cover and closing. Also available in Settings → Artifacts.',
      minimum: MIN_SLIDE_LIMIT,
      maximum: MAX_SLIDES,
      default: MAX_SLIDES,
    },
    maxImageSlides: {
      type: 'number',
      title: 'Max Image Slides',
      description: 'Maximum AI-generated image slides per presentation',
      minimum: 0,
      maximum: 50,
      default: 3,
    },
    enableImageGeneration: {
      type: 'boolean',
      title: 'Enable AI Image Slides',
      description: 'Allow AI-generated full-bleed image slides (requires image_gen tool)',
      default: true,
    },
    maxCharsPerSlide: {
      type: 'number',
      title: 'Max Characters Per Slide',
      description: 'Maximum characters allowed per slide content before overflow warning',
      minimum: 100,
      maximum: 2000,
      default: 500,
    },
    maxDescriptionLength: {
      type: 'number',
      title: 'Max Description Length',
      description: 'Maximum characters for slide description paragraphs',
      minimum: 50,
      maximum: 1000,
      default: 300,
    },
    branding: {
      type: 'object',
      title: 'Branding',
      properties: {
        enabled: { type: 'boolean', default: false },
        logoUrl: { type: 'string', default: '' },
        organizationName: { type: 'string', default: '' },
      },
    },
  },
};

// ============ Validation ============

function validatePptxGenConfig(config: Record<string, unknown>): ValidationResult {
  const errors: string[] = [];

  for (const key of ['reviewEnabled', 'autoCorrect','reviewerFallback','captureFailedDecks','enableImageGeneration']) {
    if (config[key] !== undefined && typeof config[key] !== 'boolean') errors.push(key + ' must be a boolean.');
  }
  if (config.reviewerModel !== undefined && (typeof config.reviewerModel !== 'string' ||
      config.reviewerModel.length > 256 || config.reviewerModel.trim() !== config.reviewerModel))
    errors.push('Select an eligible presentation reviewer or use the global fallback.');

  if (config.reviewerOutputTokens !== undefined && !validReviewerOutputTokens(config.reviewerOutputTokens))
    errors.push('Reviewer output tokens per call must be a whole number between 1 and 128,000.');

  if (config.maxSlides !== undefined) {
    if (!validSlideLimit(config.maxSlides)) {
      errors.push(`maxSlides must be a whole number between ${MIN_SLIDE_LIMIT} and ${MAX_SLIDES}`);
    }
  }

  if (config.maxImageSlides !== undefined) {
    if (!numInRange(config.maxImageSlides, 0, ABSOLUTE_MAX_IMAGE_SLIDES)) {
      errors.push(`maxImageSlides must be between 0 and ${ABSOLUTE_MAX_IMAGE_SLIDES}`);
    }
  }

  if (config.maxCharsPerSlide !== undefined) {
    if (!numInRange(config.maxCharsPerSlide, 100, 2000)) {
      errors.push('maxCharsPerSlide must be between 100 and 2000');
    }
  }

  if (config.maxDescriptionLength !== undefined) {
    if (!numInRange(config.maxDescriptionLength, 50, 1000)) {
      errors.push('maxDescriptionLength must be between 50 and 1000');
    }
  }

  const validThemes = presentationThemes;
  if (config.defaultTheme && !validThemes.includes(config.defaultTheme as string)) {
    errors.push(`defaultTheme must be one of: ${validThemes.join(', ')}`);
  }

  return { valid: errors.length === 0, errors };
}

// ============ Slide-Type Priority Tiers ============

/**
 * Plain text fallback types — Tier 3. These are only acceptable when no
 * Tier 1 visual type or Tier 2 image slide fits the content.
 */
const TEXT_FALLBACK_TYPES = new Set<SlideType>(['content', 'closing', 'title']);

function autoIcon(title:string, content:string) {
  const text=title+' '+content;
  if(/transport|shuttle|vehicle/i.test(text)) return 'transport';
  if(/location|route/i.test(text)) return 'location';
  if(/survey|intent/i.test(text)) return 'survey';
  if(/cost|budget/i.test(text)) return 'cost';
  if(/risk|overdue|issue|alert/i.test(text))return 'alert';
  if(/team|owner|people/i.test(text))return 'owner';
  if(/growth|trend|data|metric/i.test(text))return 'measure';
  if(/action|objective|goal/i.test(text))return 'action';
  if(/time|date|schedule/i.test(text))return 'deadline';
  return undefined;
}

// ============ Tool Definition ============

const workflowSchema = {
  type: 'object',
  description: 'Use numbered steps in reading order. Supply every directed edge when the workflow branches or loops.',
  properties: {
    lanes: {type:'array',items:{type:'string'},description:'Owner names in display order. Every step needs a lane when supplied.'},
    edges: {type:'array',items:{type:'object',properties:{
      from:{type:'integer'},to:{type:'integer'},label:{type:'string'}
    },required:['from','to']},description:'Complete directed edges by step number. Label all decision outcomes.'},
    steps: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          lane:{type:'string',description:'Exact owner name from lanes'},
          icon:{type:'string'},
          kind:{type:'string',enum:[...flowRoles],description:'Choose the step role from the source. Use start and end only for actual terminals, database for stored data, and decision for labeled choices.'},
          number: { type: 'integer', description: 'Step number (1-based)' },
          title: { type: 'string', description: 'Step title' },
          description: { type: 'string', description: 'Step detail' },
        },
        required: ['number', 'title'],
      },
      description: 'Process steps in order',
    },
    orientation: { type: 'string', enum: ['horizontal', 'vertical'], description: 'Layout orientation (default: horizontal)' },
    showNumbers: { type: 'boolean', description: 'Show step numbers (default: true)' },
    showArrows: { type: 'boolean', description: 'Show connector arrows (default: true)' },
  },
  required: ['steps'],
};

let validateArguments: ValidateFunction | undefined;

// Check the same schema we advertise. Leave discriminated exhibit validation
// to Zod so a missing steps label is not reported as a missing chart property.
export function validatePresentationArguments(args: unknown) {
  if (!validateArguments) {
    const schema = structuredClone(pptxGenTool.definition!.function.parameters!);
    const properties = schema.properties as { slides: { items: { properties: Record<string, unknown> } } };
    delete properties.slides.items.properties.exhibit;
    validateArguments = new Ajv({ strict: false, ownProperties: true }).compile(schema);
  }
  if (validateArguments(args)) return;
  const issue = validateArguments.errors![0];
  const path = issue.instancePath.split('/').slice(1);
  const slide = path[0] === 'slides' && path.length > 1 ? Number(path[1]) + 1 : undefined;
  if (slide) path.splice(0, 2);
  if (issue.keyword === 'required') path.push(issue.params.missingProperty);
  const field = path.map(v => /^\d+$/.test(v) ? '[' + v + ']' : '.' + v).join('').replace(/^\./, '');
  throw new SlideProblem('INVALID_INPUT', slide, field || 'presentation',
    field === 'theme' ? 'Use light or dark, or omit theme to retain the current style.' :
    field === 'brief.mode' ? 'Use live, reading or workshop for mode. Set the audience and purpose separately.' :
    'Check the ' + issue.keyword + ' constraint in the PowerPoint tool schema.');
}

export const pptxGenTool: ToolDefinition = {
  name: 'pptx_gen',
  displayName: 'Presentation Generator',
  description:
    'Generate PowerPoint presentations (.pptx) with editable diagrams, Mermaid, charts and AI-generated images. ' + teamSlideGuide,
  category: 'autonomous',

  definition: {
    type: 'function' as const,
    function: {
      name: 'pptx_gen',
      description: `Generate a PowerPoint presentation (.pptx) with professional styling. ${storyInstructions}

Slide and image limits are configured by the administrator. If the request exceeds limits, you will receive an error with the current configured limits.

Choose one palette for the deck before composing slides. Follow the user's requested colors and supplied brand or template first. Consider the audience, company and country context when relevant and supported. Never infer official branding from a name alone. Default to light neutral fills on white with fine, subtle borders. Use distinct muted shades for multiple data series. Omit palette and accentColor without a design cue. Choose dark only on explicit request. Keep review warnings red.

Choose an exhibit for combined evidence and editable diagrams. Keep a single native slide type where it fits the purpose.
Choose editable PowerPoint charts, timelines, boards and labeled processes when they preserve the content. Use Mermaid for sequence diagrams, specialized notation or connections that need complex routing. Follow explicit format requests. Give the complete dataset once per authored slide. The exporter can paginate long tables, category charts, roadmaps, linear processes, team profiles, KPI cards and boards. Keep pie and doughnut charts whole.
- chart: Data visualization (bar, line, pie, doughnut, area). Provide chartData with categories, series, chartType. Use the full width for readable labels.
- table: Structured data with headers and rows. Provide tableData. Long tables continue with repeated headers.
- timeline: Roadmap or milestone events. Provide timelineData with events array (date, title, description). Use timelineData.gantt for project schedules with known periods. Choose weeks for 3–6 months or months for a year. Group rows by phase in chronological order. Show important activities followed by their deliverables, meetings and milestones. Omit phase for project-wide reviews. Do not invent dates.
- metric-cards: KPI dashboard cards with trend indicators. Provide metricCardsData with cards array (label, value, trend, trendValue). Auto-colored trend arrows.
- swot: Strategic SWOT analysis in a 2x2 grid. Provide swotData with strengths, weaknesses, opportunities, threats arrays.
- funnel: Sales pipeline or conversion funnel. Provide funnelData with stages array (label, value, color). Optional showPercentages.
- before-after: Transformation comparison with side-by-side panels. Provide beforeAfterData with left/right panels (label, content, color).
- swimlane: Cross-team workflow. Use swimlaneData with lanes, numbered steps, lane on each step and edges for all branches.
- process: Workflow or step-by-step guide. Provide processData with steps array (number, title, description). Horizontal or vertical orientation.
- kanban: Sprint board or project status. Provide kanbanData with columns array (header, color, cards). Trello-style layout.
- pyramid: Hierarchy or framework diagram. Provide pyramidData with levels array (label, color, description). Top-down or bottom-up.
- radial-progress: Goal tracking with donut rings. Provide radialProgressData with items array (label, value 0-100, color).
- icon-grid: Feature highlights or capabilities grid (4-6 discrete points). Provide iconGridData with items array (icon name, title, desc). 2x2 or 3x2 layout.
- comparison-matrix: Vendor/option evaluation table. Provide comparisonMatrixData with headers and rows. Optional winner highlighting.
- stats: Large numbers with labels and optional per-stat captions. Use the full width for readable labels.
- comparison: Two boxes for pros/cons or before/after with description
- two-column: Side-by-side text columns with description
- quote: Testimonial or key statement. Provide quoteData with quote text, attribution, and optional role.
- agenda: Meeting outline or table of contents. Provide agendaData with items array (number, title, description, slide for the linked destination). Numbered or plain.
- team: Leadership profiles or contact cards. Provide teamData with members array (name, role, bio). Card grid layout.
- geo: Regional or location data. Provide geoData with markers array (label, lat, lng, size). Simplified map visualization.

Tier 2 — AI-generated image slide (use when no Tier 1 type fits but a generated visual strengthens the slide):
- image: Visual slide with AI-generated imagery. Use imagePrompt. The image is rendered full-bleed 16:9; do NOT provide a description or content for image slides because text overlays are intentionally omitted to keep the visual unobstructed.

Tier 3 — Last-resort text fallback (use ONLY when no Tier 1 or Tier 2 type fits; narrative/transition slides with no visualisable data):
- content: Title + description + bullet points + optional "icon" name. Supports layout: "split-left", "split-right", "split-top"

Special:
- title: Opening slide with title and optional description/subtitle (first slide only)
- closing: Decision and next actions in content, one action per line (final slide only)

All slide types support an optional "description" field — a 1-2 sentence explanatory paragraph below the title.
All slide types support optional "speakerNotes" for presenter notes.

For image slides, provide an imagePrompt describing the visual.`,
      parameters: {
        type: 'object',
        properties: {
          storyboard:{type:'array',items:toolSchema(sceneSchema),maxItems:100,description:'Plan one record per slide. Choose only the sections the brief needs, in narrative order. Optionally tag each with familyTag and select a compatible templateId across the shared library. For a public tender consider summary, credentials, CVs, delivery, architecture, analysis and cost only where requested or supported. Never fabricate staff or fees. Use project-team with an exhibit graph directed down, delivery-approach with process steps and icons, solution-design with a connected exhibit graph, delivery-risks with a native table and a RAG column containing Red, Amber or Green only when supplied. For detailed delivery approaches, follow the process overview with one delivery-phase slide per supported phase when the requested length allows. Use icon-grid and iconGridData.items in this order: Objective, Activities, Deliverables, Outcomes. Give specific actions, handover artifacts and a verifiable result or acceptance test. Put timing, lead and effort in description only when supported. Respect the requested slide count and never invent sign-offs. For key-personnel-cv use content with separate lines for name, role, qualification, availability and two assignment and responsibility pairs when supported.'},
          revisionOrder:{type:'array',items:{type:'string'},maxItems:100,description:'Structural edits only. Existing IDs in final order. Use new for an insertion.'},
          decisionData:{type:'object',properties:{
            owner:{type:'string'},approver:{type:'string'},action:{type:'string'},fundingRequested:{type:'boolean'},spendingCap:{type:'string'},
            capacity:{type:'object',properties:{unit:{type:'string'},unitsPerRun:{type:'number'},targetPerDay:{type:'number'},loadPercent:{type:'number'},runsPerDay:{type:'integer'},minutesPerRun:{type:'number'},minutesPerDay:{type:'number'}},required:['unit','unitsPerRun','targetPerDay','loadPercent']},
          }},
          figures:{type:'array',items:toolSchema(figureSchema),maxItems:500,
            description:'Use the same unit spelling for each measure. Put labels such as sold and returned in IDs, never units. Give literals a value without operation or inputs. For calculations reference input IDs. sum takes 2+ like units. difference takes [total,part] of the same unit. ratio takes [part,total] of the same unit and outputs % or ratio. percentOf takes [base,rate] with rate in % and returns the base unit. Use decimals 0 for whole counts.'},
          evidenceMap:{type:'array',items:toolSchema(evidenceSchema)},
          brief:{type:'object',properties:{mode:{type:'string',enum:['live','reading','workshop']},language:{type:'string'},canvas:{type:'string',enum:['wide','standard','compact']},reviewRequired:{type:'boolean'},audience:{type:'string'},purpose:{type:'string',enum:['pitch','review','walkthrough','training','solution','performance']},decision:{type:'string'}},required:['audience','purpose','decision']},
          font:{type:'string',description:'Requested brand font. Use only when supplied.'},
          title: {
            type: 'string',
            description: 'Presentation title',
          },
          slides: {
            type: 'array',
            description: 'Array of slide definitions',
            items: {
              type: 'object',
              properties: {
                type: {
                  type: 'string',
                  enum: ['mermaid', 'exhibit', 'title', 'content', 'two-column', 'comparison', 'stats', 'image', 'closing', 'chart', 'table', 'timeline', 'metric-cards', 'swot', 'funnel', 'before-after', 'process', 'swimlane', 'kanban', 'pyramid', 'radial-progress', 'icon-grid', 'comparison-matrix', 'quote', 'agenda', 'team', 'geo'],
                  description: 'Choose exhibit for editable compositions. Other visual types include (chart, table, timeline, metric-cards, swot, funnel, before-after, process, swimlane, kanban, pyramid, radial-progress, icon-grid, comparison-matrix, stats, comparison, two-column, quote, agenda, team, geo). Use "image" (Tier 2) only when no visual type fits. Use "content" (Tier 3) only as a last-resort narrative fallback.',
                },
                mermaid: {type:'string',maxLength:20000,description:'Plain Mermaid source for a mermaid slide. Use real line breaks. No fences, directives or links.'},
                diagramPreference: {type:'string',enum:['native','mermaid'],description:'Choose first layout for a single exhibit graph or structured process/swimlane with edges. Supply the complete structured diagram. Use native for editable shapes, mermaid for complex routing.'},
                mermaidMode: {type:'string',enum:['auto','native','vector'],description:'Auto prefers native objects where supported. Native requires editable objects. Vector preserves Mermaid layout as a graphic.'},
                chartLinks:{type:'array',description:'Only for native charts. Omit block for chartData. For exhibits set block to the zero-based index in exhibit.blocks including non-chart blocks. Use zero-based series and point indices. One link per numeric point. Never use a figure placeholder in numeric arrays, IDs, sources or claims.',items:toolSchema(chartLinkSchema),maxItems:500},
                claims:{type:'array',items:{type:'object',properties:{
                  label:{type:'string'},period:{type:'string'},unit:{type:'string'},source:{type:'string'},status:{type:'string',enum:['observed','calculated','assumption','unknown']},value:{type:'number'},
                  operation:{type:'string',enum:['sum','difference','percentChange','ratio'],description:'For differences and changes supply [old,new]. For ratios supply [numerator,denominator]. With unit % use 0–100 values and set decimals to the displayed precision. Otherwise use a fraction.'},
                  inputs:{type:'array',items:{type:'number'}},decimals:{type:'integer'}
                },required:['label','period','unit','status']}},
                takeaway:{type:'string',description:'One supported finding.'},
                evidence:{type:'string',description:'Source and scope for notes.'},
                jump:{type:'object',properties:{label:{type:'string'},slide:{type:'integer',minimum:1}},required:['label','slide']},
                title: {
                  type: 'string',
                  description: 'Slide title',
                },
                description: {
                  type: 'string',
                  description: 'Optional explanatory paragraph (1-2 sentences) describing the slide content, key insight, or context',
                },
                layout: {
                  type: 'string',
                  enum: ['full', 'split-left', 'split-right', 'split-top'],
                  description: 'Layout mode for visual slides: "full" (default, visual only), "split-left" (visual left, text right), "split-right" (text left, visual right), "split-top" (text top, visual bottom)',
                  default: 'full',
                },
                content: {
                  type: 'string',
                  description: 'Main content for content/closing slides (use newlines for bullet points). Only use for Tier 3 fallback slides — prefer a visual slide type instead.',
                },
                icon: {
                  type: 'string',
                  description: 'Approved semantic icon name such as source, action, alert, owner or verify.',
                },
                leftContent: {
                  type: 'string',
                  description: 'Left column content (for two-column/comparison)',
                },
                rightContent: {
                  type: 'string',
                  description: 'Right column content (for two-column/comparison)',
                },
                stats: {
                  type: 'array',
                  description: 'Stats for stats slide',
                  items: {
                    type: 'object',
                    properties: {
                      value: { type: 'string', description: 'Large number or value' },
                      label: { type: 'string', description: 'Description label' },
                      caption: { type: 'string', description: 'Optional small caption below label (e.g., "+12% vs last month")' },
                    },
                    required: ['value', 'label'],
                  },
                },
                imagePrompt: {
                  type: 'string',
                  description: 'For image slides: detailed prompt for AI image generation. The image will be rendered full-bleed 16:9 with NO text overlays. Do NOT ask the image to include headers, footers, slide numbers, titles, logos, watermarks, captions, or UI frames.',
                },
                imageStyle: {
                  type: 'string',
                  enum: ['auto', 'infographic', 'poster', 'illustration', 'photo', 'product-mockup', 'icon', 'social-media'],
                  description: 'Style hint for image generation: auto (model decides), infographic, poster, illustration, photo, product-mockup, icon, social-media. Default: infographic for presentation slides.',
                },
                imageResolution: {
                  type: 'string',
                  enum: ['512', '1K', '2K', '4K'],
                  description: 'Image resolution: 512 (preview/thumbnail), 1K (standard quality), 2K (high-fidelity display), 4K (print-ready). Default: 1K.',
                },
                chartData: {
                  type: 'object',
                  description: 'Chart data (required for chart slides)',
                  properties: {
                    chartType: { type: 'string', enum: ['bar', 'line', 'pie', 'doughnut', 'area'], description: 'Chart type' },
                    categories: { type: 'array', items: { type: 'string' }, description: 'X-axis category labels' },
                    series: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          name: { type: 'string', description: 'Series name (legend)' },
                          values: { type: 'array', items: { type: 'number' }, description: 'Data values' },
                        },
                        required: ['name', 'values'],
                      },
                      description: 'Data series',
                    },
                    showLegend: { type: 'boolean', description: 'Show legend (default: true for multi-series)' },
                    showValues: { type: 'boolean', description: 'Show data labels on chart' },
                    yAxisLabel: { type: 'string', description: 'Optional Y-axis label' },
                  },
                  required: ['chartType', 'categories', 'series'],
                },
                tableData: {
                  type: 'object',
                  description: 'Table data (required for table slides)',
                  properties: {
                    headers: { type: 'array', items: { type: 'string' }, description: 'Column headers' },
                    rows: { type: 'array', items: { type: 'array', items: { type: 'string' } }, description: 'Data rows' },
                    columnWidths: { type: 'array', items: { type: 'number' }, description: 'Optional relative column width weights (e.g. [1,2,1]). Normalized to fit the table width. Omit for equal columns.' },
                    headerColor: { type: 'string', description: 'Header row background color hex' },
                    striped: { type: 'boolean', description: 'Alternate row shading (default: true)' },
                  },
                  required: ['headers', 'rows'],
                },
                timelineData: {
                  type: 'object',
                  description: 'Timeline data (required for timeline slides)',
                  properties: {
                    gantt: {
                      type: 'object',
                      description: 'Editable horizontal Gantt chart. Up to 26 weeks or 12 months. Each event becomes one row.',
                      properties: {
                        unit: { type: 'string', enum: ['week','month'] },
                        periods: { type: 'integer', minimum: 1, maximum: 26 },
                        startMonth: { type: 'integer', minimum: 1, maximum: 12, description: 'Only for a known first calendar month, January = 1.' },
                      },
                      required: ['unit', 'periods'],
                    },
                    events: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          date: { type: 'string', description: 'Date label. For Gantt use 1-based numbers only, e.g. 1-6 for work, 1-12 for weekly meetings, 2,6,10 for milestones.' },
                          phase: { type: 'string', description: 'For a Gantt, repeat a short numbered phase label on each activity and its deliverables or approval. Use short activity labels.' },
                          kind: { type: 'string', enum: ['work','meeting','delivery','milestone'], description: 'Required for Gantt. A non-work range repeats the marker in each period.' },
                          title: { type: 'string', description: 'Event title' },
                          description: { type: 'string', description: 'Optional event detail' },
                        },
                        required: ['date', 'title'],
                      },
                      description: 'Timeline events in chronological order',
                    },
                    orientation: { type: 'string', enum: ['horizontal', 'vertical'], description: 'Layout orientation (default: horizontal)' },
                  },
                  required: ['events'],
                },
                metricCardsData: {
                  type: 'object',
                  description: 'Metric cards data (required for metric-cards slides)',
                  properties: {
                    cards: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          label: { type: 'string', description: 'Metric name' },
                          value: { type: 'string', description: 'Display value (e.g., "99.97%", "$12.4M")' },
                          trend: { type: 'string', enum: ['up', 'down', 'flat'], description: 'Trend direction' },
                          trendValue: { type: 'string', description: 'Trend delta (e.g., "+0.02%")' },
                          color: { type: 'string', description: 'Card accent color hex (default: auto from trend)' },
                        },
                        required: ['label', 'value'],
                      },
                      description: 'Metric cards',
                    },
                    columns: { type: 'number', description: 'Number of cards per row (default: auto)' },
                  },
                  required: ['cards'],
                },
                swotData: {
                  type: 'object',
                  description: 'SWOT analysis data (required for swot slides)',
                  properties: {
                    strengths: { type: 'array', items: { type: 'string' }, description: 'Internal positive factors' },
                    weaknesses: { type: 'array', items: { type: 'string' }, description: 'Internal negative factors' },
                    opportunities: { type: 'array', items: { type: 'string' }, description: 'External positive factors' },
                    threats: { type: 'array', items: { type: 'string' }, description: 'External negative factors' },
                  },
                  required: ['strengths', 'weaknesses', 'opportunities', 'threats'],
                },
                funnelData: {
                  type: 'object',
                  description: 'Funnel data (required for funnel slides)',
                  properties: {
                    stages: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          label: { type: 'string', description: 'Stage name' },
                          value: { type: 'number', description: 'Count or value at this stage' },
                          color: { type: 'string', description: 'Stage color hex' },
                        },
                        required: ['label', 'value'],
                      },
                      description: 'Funnel stages from top to bottom',
                    },
                    showPercentages: { type: 'boolean', description: 'Show conversion percentages between stages' },
                    valuePrefix: { type: 'string', description: 'Prefix for value display (e.g., "$")' },
                    valueSuffix: { type: 'string', description: 'Suffix for value display (e.g., "%")' },
                  },
                  required: ['stages'],
                },
                beforeAfterData: {
                  type: 'object',
                  description: 'Before/after data (required for before-after slides)',
                  properties: {
                    left: {
                      type: 'object',
                      properties: {
                        label: { type: 'string', description: 'Panel label (e.g., "Before")' },
                        content: { type: 'string', description: 'Bullet points (newline separated)' },
                        color: { type: 'string', description: 'Optional panel accent color hex. Defaults to neutral.' },
                      },
                      required: ['label', 'content'],
                    },
                    right: {
                      type: 'object',
                      properties: {
                        label: { type: 'string', description: 'Panel label (e.g., "After")' },
                        content: { type: 'string', description: 'Bullet points (newline separated)' },
                        color: { type: 'string', description: 'Optional panel accent color hex. Defaults to neutral.' },
                      },
                      required: ['label', 'content'],
                    },
                  },
                  required: ['left', 'right'],
                },
                exhibit: toolSchema(exhibitSchema),
                processData: workflowSchema,
                swimlaneData: {...workflowSchema,description:'Native owner lanes and attached connectors. Use directly for cross-team handoffs without Mermaid. Assign each numbered step a listed lane and label every decision outcome.',required:['lanes','steps']},
                kanbanData: {
                  type: 'object', description: 'Native status board. Supply one column per state and include owners and priorities in the card strings. Omit Mermaid.',
                  properties: {
                    columns: { type: 'array', items: { type: 'object', properties: { header: { type: 'string' }, color: { type: 'string' }, cards: { type: 'array', items: { type: 'string' } } }, required: ['header', 'cards'] } },
                  }, required: ['columns'],
                },
                pyramidData: {
                  type: 'object', description: 'Pyramid data (required for pyramid slides)',
                  properties: {
                    levels: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, color: { type: 'string' }, description: { type: 'string' } }, required: ['label'] } },
                    orientation: { type: 'string', enum: ['top-down', 'bottom-up'] },
                  }, required: ['levels'],
                },
                radialProgressData: {
                  type: 'object', description: 'Radial progress data (required for radial-progress slides)',
                  properties: {
                    items: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, value: { type: 'number' }, color: { type: 'string' } }, required: ['label', 'value'] } },
                  }, required: ['items'],
                },
                iconGridData: {
                  type: 'object', description: 'Icon grid data (required for icon-grid slides)',
                  properties: {
                    items: { type: 'array', items: { type: 'object', properties: { icon: { type: 'string' }, title: { type: 'string' }, desc: { type: 'string' } }, required: ['icon', 'title', 'desc'] } },
                    layout: { type: 'string', enum: ['2x2', '3x2', '4x2'] },
                  }, required: ['items'],
                },
                comparisonMatrixData: {
                  type: 'object', description: 'Comparison matrix data (required for comparison-matrix slides)',
                  properties: {
                    headers: { type: 'array', items: { type: 'string' } },
                    rows: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          criteria: { type: 'string', description: 'Row label / criterion name (first column)' },
                          winner: { type: 'string', description: 'Name of the column header that wins this row (enables highlighting when showWinner is true). Must match one of the headers exactly.' },
                        },
                        required: ['criteria'],
                        // Allow dynamic option columns (each header name maps to a string value)
                      },
                      description: 'Data rows. Each row must include "criteria" plus a string value for each option column header.',
                    },
                    showWinner: { type: 'boolean' },
                  }, required: ['headers', 'rows'],
                },
                quoteData: {
                  type: 'object', description: 'Quote data (required for quote slides)',
                  properties: { quote: { type: 'string' }, attribution: { type: 'string' }, role: { type: 'string' } },
                  required: ['quote'],
                },
                agendaData: {
                  type: 'object', description: 'Agenda data (required for agenda slides)',
                  properties: {
                    items: { type: 'array', items: { type: 'object', properties: { slide:{type:'integer',minimum:1},number: { type: 'number' }, title: { type: 'string' }, description: { type: 'string' } }, required: ['title'] } },
                    numbered: { type: 'boolean' },
                  }, required: ['items'],
                },
                teamData: {
                  type: 'object', description: 'Team data (required for team slides)',
                  properties: {
                    members: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, role: { type: 'string' }, bio: { type: 'string' } }, required: ['name', 'role'] } },
                    columns: { type: 'number' },
                  }, required: ['members'],
                },
                geoData: {
                  type: 'object', description: 'Geo data (required for geo slides)',
                  properties: {
                    region: { type: 'string', enum: ['world', 'us', 'europe', 'asia'] },
                    markers: { type: 'array', items: { type: 'object', properties: { label: { type: 'string' }, lat: { type: 'number' }, lng: { type: 'number' }, size: { type: 'string', enum: ['small', 'medium', 'large'] } }, required: ['label', 'lat', 'lng'] } },
                  }, required: ['markers'],
                },
                speakerNotes: {
                  type: 'string',
                  description: 'Speaker notes (optional)',
                },
              },
              required: ['type', 'title'],
            },
          },
          theme: {
            type: 'string',
            enum: ['light', 'dark'],
            description: 'Visual theme: "light" (white background) or "dark" (charcoal background). Default: light.',
          },
          accentColor: {
            type: 'string',
            description: 'Optional primary hex color overriding the first palette entry. Omit for light neutrals on white.',
          },
          palette: {
            type: 'array', maxItems: 12, items: { type: 'string' },
            description: 'Choose ordered, distinct hex colors (#RRGGBB) for the deck, primary first. Follow the request and supplied branding. Use relevant, supported company or country context. Prefer soft neutral colors on white, with distinct muted shades for multiple lines. Avoid dark fills and heavy borders. Do not guess official colors.',
          },
        },
        required: ['title', 'slides'],
      },
    },
  },

  validateConfig: validatePptxGenConfig,
  defaultConfig: PPTX_GEN_DEFAULTS as unknown as Record<string, unknown>,
  configSchema: pptxGenConfigSchema,

  execute: async (args: PptxGenToolArgs): Promise<string> => inReviewTurn(async () => {
    let requestId:string=randomUUID();
    let release:(()=>Promise<void>)|undefined;
    let submittedCount = 0;
    let stage:Stage="plan";
    let hasImages=false;
    let workspace: DeckWorkspace|undefined;
    const started=Date.now();
    const context = getRequestContext();
    let snapshot:Parameters<typeof saveReplay>[0]|undefined;
    const record=async(failure:Parameters<typeof failureInfo>[1],location?:string)=>{
      try {
        const replay=snapshot?await saveReplay(snapshot):'off';
        console.warn('[PptxGen] failed',{...failureInfo(args,failure,requestId),
          author:context.browserModel,location,replay,elapsedMs:Date.now()-started});
      }catch{console.warn('[PptxGen] diagnostics unavailable',{requestId})}
    };
    const reject=async(failure:PptxGenResponse)=>{
      await record(failure);
      return JSON.stringify(failure);
    };
    try {
      // Get context from AsyncLocalStorage
      const { threadId } = context;

      // Validate we have required context
      if (!threadId) {
        console.warn('[PptxGen] No thread context available');
        return JSON.stringify({
          success: false,stage,requestId,
          error: 'Presentation generation requires an active chat thread',
          errorCode: 'NO_CONTEXT',
        } as PptxGenResponse);
      }

      const decoded = slideInput(args);
      if (!decoded.slides) return JSON.stringify({success:false,stage,requestId,
        retryable:!decoded.oversized,errorCode:decoded.oversized?'PAYLOAD_TOO_LARGE':'INVALID_INPUT',
        slide:decoded.slide,error:decoded.error});
      args = {...args, slides:decoded.slides};
      submittedCount = args.slides.length;
      const threadContext = await getThreadContext(threadId);
      const run=threadContext.isWorkspace?undefined:context.deckRun;
      if(run&&(run.thread!==threadId||run.closed||run.owner!==context.browserUserId||run.org!==(context.organizationId??null))) needs('The selected presentation is no longer available.');
      const base=run?.base;
      const merged=base?merge(base,args):undefined;
      if(merged)args=merged.deck;
      // Planning metadata is advisory. Never reject an otherwise usable native deck
      // solely for a malformed optional outline.
      const supplied=args?.storyboard;
      if(args&&typeof args==='object'){args={...args};delete args.storyboard;delete args.revisionOrder;}
      if (!threadContext.exists) return JSON.stringify({success:false,errorCode:'NO_CONTEXT',error:'An active thread is required.',requestId,stage});

      // Step 0: Payload size check (first!)
      const payloadCheck = checkPayloadSize(args, MAX_PAYLOAD_MB);
      if (!payloadCheck.pass) {
        return JSON.stringify({
          success: false,stage,requestId,
          error: payloadCheck.reason,
          errorCode: 'PAYLOAD_TOO_LARGE',
        } as PptxGenResponse);
      }

      // Step 1: Get tool configuration (needed for limit checks)
      const toolConfig = await getToolConfig('pptx_gen');
      const {getPolicy,deckSettings,recordSummary}=await import('../artifact-review/config');
      const {peer,peers,conflicts,remember}=await import('../artifact-review/turn');
      const policy=await getPolicy();
      const related=peers(policy.crossFile);
      const config = deckSettings((toolConfig?.config as Partial<PptxGenConfig>) || {},policy);
      const slot=context.exportIndex??(context.artifactBatch?.length?args.title:0);
      requestId=messageOperation(context, threadId, slot) ?? requestId;
      const organizationName = config.branding?.organizationName || '';

      // Check if tool is enabled
      if (toolConfig && !toolConfig.isEnabled) {
        return JSON.stringify({
          success: false,stage,requestId,
          error: 'Presentation generation is currently disabled',
          errorCode: 'TOOL_DISABLED',
        } as PptxGenResponse);
      }

      if(run)requestId=operation(run,slot);
      if(context.messageId&&(context.userId||context.browserUserId)){
        if(process.env.REDIS_URL){
          const {getRedisClient}=await import('../redis');
          const redis=await getRedisClient(),owner=randomUUID(),key='pptx:run:'+requestId;
          if(!await redis.set(key,owner,{NX:true,EX:900})){
            const previous=await existingDeck(threadContext,threadId,requestId);
            if(previous)return previous;
            return JSON.stringify({success:false,requestId,retryable:false,errorCode:'EXPORT_PENDING',error:'Presentation already in progress.'});
          }
          release=async()=>{await redis.eval("if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0",
            {keys:[key],arguments:[owner]});};
        }
        const saved=await existingDeck(threadContext,threadId,requestId);
        if(saved)return saved;
      }

      // Use admin-configured limits, falling back to defaults
      const request = context.presentationRequest ?? context.userMessage ?? context.effort?.task ?? '';
      const adminMax = presentationBudget(config.maxSlides);
      const priorStyle = base && !base.structural && base.indices.length ? base.data : undefined;
      const legacyStyle = !!priorStyle && !priorStyle.styleVersion;
      const legacyPagination = !!base && !base.structural && base.data.layoutVersion !== 3;
      const {max:maxSlides,min:minSlides,pageBounds,revisionPageCount,revisionRange} = pageBudget(base,request,adminMax);
      if(minSlides>adminMax)return reject({success:false,stage,requestId,retryable:false,errorCode:'INVALID_INPUT',
        error:'The request exceeds the slide limit of '+adminMax+' including pagination.'});
      const maxImageSlides = config.maxImageSlides ?? PPTX_GEN_DEFAULTS.maxImageSlides;

      if(!base&&config.captureFailedDecks===true) snapshot={args,request,maxSlides,requestId,threadId,
        organizationId:context.organizationId,author:context.browserModel};

      // Step 2: Validate inputs
      validatePresentationArguments(args);
      if (typeof args?.title !== 'string' || !args.title.trim() || !args.slides || args.slides.length === 0) {
        return reject({
          success: false,stage,requestId,
          error: 'A deck title and at least one slide are required.',retryable:true,
          errorCode: 'INVALID_INPUT',
        } as PptxGenResponse);
      }

      // Reject partial tool calls. Dropping a page invalidates both the narrative and slide links.
      if (!Array.isArray(args.slides) || args.slides.some(s=>typeof s?.title!=='string' || !s.title.trim() || typeof s.type !== 'string' || !s.type || (s.diagramPreference !== undefined && !['native','mermaid'].includes(s.diagramPreference)) ||
          'legacyFlow' in s || 'unverifiedData' in s || 'workflowPart' in s || 'workflowFallback' in s || 'guideId' in s || 'substitution' in s || 'revisionGuide' in s || 'reviewStyle' in s || 'replaceableIcons' in s || 'placement' in s || 'capture' in s || 'hero' in s || 'rowHeights' in s || 'diagram' in s || 'sourceIndex' in s)) {
        return reject({success:false,stage,requestId,retryable:true,error:'Incomplete slide. Re-emit the entire presentation with titles and types.',errorCode:'INVALID_INPUT'});
      }

      const {revisionPartCounts,preferredPartCounts,legacyContinuations,legacyFlows,workflowLimits} = revisionLayout(base,args.slides);
      // Match retained artwork to its scene, even after insertions. Never
      // restore old pixels over a rewritten graph in a full-deck revision.
      const workflowLayouts = base && merged
        ? base.data.workflowLayouts?.flatMap(([n,mode]): import('@/types/pptx-gen').WorkflowLayout[] => {
            const id = base.data.scenes[n-1]?.id;
            const target = merged.ids.indexOf(id)+1;
            if (!target || (base.structural && mode === 'compact')) return [];
            return !merged.changed.includes(id) || workflowLimits?.some(([source]) => source === n)
              ? [[target,mode]] : [];
          }) : undefined;
      // Validate slide limit
      if (args.slides.length > maxSlides) {
        return reject({
          success: false,stage,requestId,
          error: `Slide limit exceeded: ${args.slides.length} slides, maximum is ${maxSlides}`,
          errorCode: 'INVALID_INPUT',retryable:true,
          suggestion: `Reduce the number of slides to ${maxSlides} or fewer`,
        } as PptxGenResponse);
      }

      // Validate image slide limit
      if(args.slides.some(s=>s.type==='exhibit')&&args.slides.some(s=>s.type==='image')){
        return reject({success:false,stage,requestId,retryable:true,errorCode:'INVALID_INPUT',error:'Exhibit decks use local objects. Replace generated images with editable blocks.'})
      }
      const imageSlides = args.slides.filter((s) => s.type === 'image');
      if (imageSlides.length > maxImageSlides) {
        return reject({
          success: false,stage,requestId,
          error: `Image slide limit exceeded: ${imageSlides.length} image slides, maximum is ${maxImageSlides}`,
          errorCode: 'LIMIT_EXCEEDED',
          suggestion: `Reduce image slides to ${maxImageSlides} or fewer, or use content slides instead`,
        } as PptxGenResponse);
      }

      const topics=[...new Set([...(base?.data.topics??[]),...(context.teamDelivery?.requirements()??run?.topics??requestedDiagrams(request))])];
      workspace=new DeckWorkspace(request,topics,context.teamDelivery?.presentationSections?
        {presentationSections:context.teamDelivery.presentationSections.bind(context.teamDelivery)}:undefined);
      workspace.bind(merged?.scenes??plan({...args,storyboard:supplied},topics));
      const intents=workspace.intents();
      // Step 3: Check memory
      const memCheck = checkMemoryForPptx(args.slides);
      if (!memCheck.canProceed) {
        console.warn('[PptxGen] Memory check failed:', memCheck.reason);
        return reject({
          success: false,stage,requestId,
          error: memCheck.reason,
          errorCode: 'MEMORY_LIMIT',
        } as PptxGenResponse);
      }

      // Step 3: Check image_gen availability and prepare slides (tier cascade)
      const imageGenAvailable = await isImageGenEnabled();
      let slidesToProcess = args.slides;
      let imagesFallbackToText = 0;
      let contentSlidesAutoIconed = 0;

      // Keep the requested visual type until rendering. The builder checks
      // availability without billing and emits a slide brief if no image exists.
      if (!imageGenAvailable) imagesFallbackToText=imageSlides.length;

      const omitIcons = textOnlyFallback(request);
      // Tier 3 enhancement: ensure plain "content" fallback slides carry an
      // icon so they are not bare text walls. If the LLM omitted an icon we
      // auto-assign one via the keyword-to-icon heuristic.
      slidesToProcess = slidesToProcess.map((slide,i) => {
        if (base?.indices.length && !base.indices.includes(i) && !base.structural) return slide;
        if (merged && !merged.changed.includes(merged.ids[i])) return slide;
        if (!base || base.structural) slide = diagramChoice(slide,base?.task ?? request);
        if (omitIcons && TEXT_FALLBACK_TYPES.has(slide.type)) return { ...slide, icon: undefined };
        if (TEXT_FALLBACK_TYPES.has(slide.type) && !slide.icon) {
          const inferred = autoIcon(slide.title, slide.content || slide.description || '');
          if (slide.type === 'content' && inferred) contentSlidesAutoIconed++;
          return { ...slide, icon: inferred };
        }
        return slide;
      });

      if (contentSlidesAutoIconed > 0) {
        console.log(
          `[PptxGen] auto-assigned icons to ${contentSlidesAutoIconed} content fallback slide(s) missing icons`
        );
      }

      // Audit log: warn when the LLM chose a Tier 3 fallback for content that
      // looks visualisable (contains numbers, "vs", or is verbose). We do not
      // auto-convert (the LLM's choice is respected) but surface it for review.
      const visualishPattern = /\d+%|\bvs\b|\bcompared?\b|\$[\d,]+|\d{2,}\s/gi;
      for (const slide of slidesToProcess) {
        if (
          TEXT_FALLBACK_TYPES.has(slide.type) &&
          visualishPattern.test(`${slide.title} ${slide.content || ''}`)
        ) {
          console.warn(
            `[PptxGen] content slide looks data-heavy — consider a Tier 1 visual type instead`
          );
        }
      }

      // Step 4: Generate presentation
      console.log(
        `[PptxGen] Generating presentation with ${slidesToProcess.length} slide(s)`
      );

      // Check pagination and exhibit data before any paid model review.
      const state=runState(context,[policy,config.reviewerModel,reviewerOutputTokens(config.reviewerOutputTokens),maxSlides,context.browserModel,requestId]);
      const bindings = context.specialistSources?.bindings();
      const sources = context.presentationSources ?? new Map<string,string>();
      if (bindings?.length && sources.size)
        slidesToProcess = slidesToProcess.map(slide => bindCountryNotes(slide, sources, bindings));
      const origin=await state.diagram(request,slidesToProcess);
      // Restore trusted rendering metadata only after validating the model's
      // replacement slides. A replacement never inherits a hold.
      const heldPageCounts = new Map<number, number>();
      slidesToProcess = slidesToProcess.map((slide,i) => {
        if (merged && !merged.changed.includes(merged.ids[i]) && base?.data.unverifiedScenes?.includes(merged.ids[i]))
          return {...slide, unverifiedData:true};
        const saved = intents[i]?.recovery;
        if (!saved) return slide;
        if (saved.count > 1) heldPageCounts.set(i+1,saved.count);
        return {...slide, revisionGuide:true, guideId:saved.guideId, substitution:saved.substitution};
      });
      const diagramImages = restoredDiagrams(base, workflowLayouts, merged?.ids);
      const guard = prepareExport({ ...args, visualRecovery:true, assessAlternatives:false, fallbackSources:undefined, fallbackReferences:undefined, summaryOnly:undefined, diagramTrials:undefined, diagramImages, intent:intents, heldPageCounts, revisionPageCount, revisionRange, revisionPartCounts, preferredPartCounts, legacyContinuations, legacyFlows, legacyPagination, workflowLayouts, workflowLimits, slides: slidesToProcess, request, maxSlides,
        protectHintNotes:!!context.presentationSources||!!base?.data.protected },
        config.reviewEnabled !== false && config.autoCorrect !== false);
      let prepared = guard.build();
      // Preflight already tried native repairs. A renderable plan with a layout
      // hint or isolated workflow hold is a deliverable draft. Do not discard
      // it for a model rewrite. Evidence checks and final review still apply.
      const candidates=[...new Set(prepared.plan.pages.flatMap(urls).map(publicKey).filter((k):k is string=>!!k&&sources.has(k)&&sources.get(k)!.length<500))];
      if(candidates.length&&context.presentationExtract&&config.autoCorrect&&config.reviewEnabled){
        try{await context.presentationExtract(candidates);}catch{context.generation?.signal.throwIfAborted();}
      }
      // A preflight layout failure has already hidden the page's original references.
      // Check the original only for fresh layout retries. Never revive a verification hold.
      const researchPages = prepared.plan.pages.map((page, i) => {
        const n = page.sourceIndex ?? i;
        return prepared.hints.has(n + 1) && !guard.held.has(n)
          ? { ...prepared.story.slides[n], sourceIndex: n } : page;
      });
      const sourceChecks = context.presentationSources && await checkResearch(researchPages, context.presentationSources);
      const sourceIssues = new Map<number,string>();
      for (const [page,advice] of sourceChecks?.problems ?? []) {
        const index = prepared.plan.pages[page].sourceIndex ?? page;
        if (!guard.held.has(index) && !guard.flagData(index) && !guard.hold(index,advice))
          sourceIssues.set(index,advice);
      }
      if(sourceIssues.size)throw new SlideProblem('INVALID_INPUT',[...sourceIssues.keys()][0]+1,'evidence',
        'Cannot isolate unsupported evidence without removing required content. Supply verified evidence.');
      if (guard.held.size || guard.warned.size) prepared = guard.build();
      slidesToProcess = prepared.story.slides;
      const initialDiagrams = diagramConcerns(prepared.plan.pages, request);
      const author = context.browserModel ?? context.projectModel;
      const eligibleSources = new Map([...sources].filter(([url]) => !sourceChecks?.stale.has(url)));
      let attemptedDiagrams = 0;
      const reviewer = await presentationWorkflow(
        {
          ...config,
          ...(context.privateExecutor ? {authorModel:''} : {}),
          ...(base?.indices.length ? {autoCorrect:false} : {}),
        }, author, eligibleSources,
      );
      const protectedDraft = !!context.presentationSources || !!base?.data.protected;
      // Only eligible evidence already matched to this physical page may
      // support a layout replacement. Never reuse a held or revised slide's text.
      const fallbackSources = new Map<number, string[]>();
      const fallbackReferences = new Map<number, string>();
      if (protectedDraft && sourceChecks) {
        for (const [i, page] of researchPages.entries()) {
          const n = page.sourceIndex ?? i;
          if ((page.revisionGuide && !page.substitution?.sourceDigest) ||
              guard.held.has(n) || sourceChecks.problems.has(i)) continue;
          const matches = sourceChecks.matches[i];
          if (!matches?.length || matches.length !== urls(page).length) continue;
          const excerpts = matches.map(key => eligibleSources.get(key)).filter((v): v is string => !!v);
          if (excerpts.length === matches.length) {
            fallbackSources.set(n, excerpts);
            // Only a single fully matched public reference can be carried
            // through a protected layout change. Never copy raw author notes.
            if (matches.length === 1) fallbackReferences.set(n, matches[0]);
          }
        }
      }
      const withheld = new Map(prepared.plan.pages.flatMap(p =>
        p.revisionGuide && (protectedDraft || guard.held.has(p.sourceIndex!)) ? [[p.sourceIndex!,p] as const] : []));
      const safeIntent = intents.map((row,i) => withheld.has(i) ? undefined :
        withheld.size ? {...row, transition:undefined} : row);
      const editorial = await editorialReview({
        ...args, decisionData: withheld.size ? undefined : args.decisionData,
        storyboard:safeIntent.map(row=>row??{question:'Verification required',visual:'hold',takeaway:'Review evidence'}),
        slides:slidesToProcess.map((s,i)=>withheld.get(i) ?? s),
      },context,request,reviewer?.editorId);
      const logo=config.branding?.enabled && config.branding.logoUrl;
      const localLogo=logo && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(logo) && logo.length<1400000
        ? Buffer.from(logo.split(',')[1],'base64') : undefined;
      if(logo && !localLogo) editorial.warnings.push('Use a local PNG or JPEG data URL for the brand logo.');
      stage='render';
      hasImages=slidesToProcess.some(slide=>slide.type==='image');
      const preliminary = 'dataIssues' in editorial ? editorial.dataIssues : [];
      if (reviewer) {
        if (run) reviewer.continuity = reviewContinuity(base);
        const remaining = maxImageSlides - imageSlides.length - diagramImages.size;
        if (reviewer.autoCorrect && remaining > 0 && imageGenAvailable && config.enableImageGeneration !== false &&
            !protectedDraft && !context.privateExecutor && !context.desktopGrant && context.browserMode !== 'desktop') {
          reviewer.diagramImageBudget = remaining;
          reviewer.diagramImage = async (prompt, signal) => {
            const { isToolEnabledForCategory } = await import('../db/compat/category-tool-config');
            for (const id of context.categoryIds ?? [])
              if (!(await isToolEnabledForCategory('image_gen',id))) return;
            const { generateImageBuffer } = await import('../image-gen/provider-factory');
            signal.throwIfAborted();
            attemptedDiagrams++;
            const imageArgs = {prompt, style:'illustration', aspectRatio:'16:9'} as const;
            const raw = await generateImageBuffer(imageArgs);
            if (!raw.success || raw.error || raw.provider === 'ascii') return;
            signal.throwIfAborted();
            const { reviewImage } = await import('../artifact-review/media');
            // This is already a paid diagram repair. Do not spend another slide slot.
            const { candidate, review } = await reviewImage(raw, imageArgs, generateImageBuffer, true, false);
            signal.throwIfAborted();
            if (review.passed) return candidate.buffer;
          };
        }
        reviewer.requestId=requestId;
        if (!threadContext.isWorkspace && context.messageId && (context.userId || context.browserUserId)) {
          const {privateDraft} = await import('../pptxgen/private-draft');
          reviewer.privateDraft = privateDraft([context.organizationId,context.userId ?? context.browserUserId,
            threadId,requestId,policy,config.reviewerModel,maxSlides,context.browserModel]);
        }
        reviewer.checkpoint=state.checkpoint;
        reviewer.publicEvidence=sourceChecks?.excerpts;
        if(sources.size) reviewer.evidenceFor = pages => reviewerEvidence(pages,eligibleSources);
        reviewer.advisories = editorial.warnings;
        reviewer.dataIssues = [...preliminary,...initialDiagrams,...numericalConcerns(slidesToProcess,editorial.warnings),
          ...citationConcerns(editorial.warnings,slidesToProcess)];
      }
      if(reviewer&&related.length)reviewer.related=related;
      if(reviewer&&policy.crossFile)reviewer.batch=context.artifactBatch;
      await context.generation?.check();
      const library=await import('../design-library/store');
      const designLibrary=await library.selection('chat',{title:args.title,slides:slidesToProcess,brief:args.brief,theme:args.theme,request},base,merged?.ids);
      const result = await generatePptx({
        designLibrary,
        visualRecovery:true, diagramImages, retainedMermaid:restoredMermaid(base), fallbackSources, fallbackReferences,
        intent:safeIntent, heldPageCounts, revisionPageCount, revisionRange, revisionPartCounts, preferredPartCounts, legacyContinuations, legacyFlows, legacyPagination, workflowLayouts, workflowLimits,
        signal:context.generation?.signal,
        allowTextHints: true,
        protectHintNotes:!!context.presentationSources||!!base?.data.protected,
        reviewer,
        figures:prepared.story.figures,
        logo:localLogo,evidenceMap:args.evidenceMap,decisionData:args.decisionData,brief:args.brief,font:args.font,maxSlides,request,
        title: args.title,
        slides: slidesToProcess as SlideDefinition[],
        theme: args.theme??config.defaultTheme,
        accentColor: args.accentColor,
        palette: args.palette,
        legacyStyle,
        styleVersion: priorStyle?.styleVersion,
        organizationName,
      });

      const sections = new Set<string>();
      let changedPages:number[]|undefined;
      let revision:ReturnType<typeof prepareRecord>|undefined;
      if(result.review){
        if('critic' in editorial) result.review.critic=editorial.critic;
        const authored = result.revisedSlides ?? slidesToProcess;
        const diagramIssues = diagramConcerns(authored,request);
        if(origin)result.review.repairs.push('Reused a previously verified native architecture with unchanged connections and evidence.');
        const physical=result.review.manifest??[];
        result.review.evidence=physical.map(p=>{
          const page=authored[p.source-1], links=page?urls(page):[];
          const refs=links.map(publicKey).filter((k):k is string=>!!k&&sources.has(k));
          const claims=(page?.claims??[]).map(c=>fingerprint([c.label,c.unit,c.period,c.status]));
          // Keep the evidence identifiers on unchanged pages even if this
          // turn did not retrieve their URLs. Old identifiers never confer approval.
          const inherited=base?.indices.length&&!base.structural&&!base.indices.includes(p.source-1)
            ? base.data.evidence?.find(e=>e.page===p.page) : undefined;
          const sourceIds=[...new Set([...(inherited?.sourceIds??[]),...refs.map(u=>fingerprint([u,sources.get(u)]))])];
          return {page:p.page,sourceIds,claimIds:claims,
            status:result.review?.dataWarnings?.includes(p.page) || (links.length&&refs.length!==links.length)
              ?'unverified':links.length?'cited':'no_external_claims'};
        });
        const pages = result.review.manifest?.map(p => ({ sourceIndex: p.source - 1 })) ?? authored.map((_, sourceIndex) => ({ sourceIndex }));
        editorial.warnings = checkExcerpts(result.buffer, pages, editorial.warnings);
        const heldIssues = pages.flatMap((p,i)=>{
          const n = p.sourceIndex;
          const prior = intents[n]?.recovery;
          if (result.review?.issues.some(issue => issue.startsWith('Page ' + (i+1) + ' uses a fallback.'))) return [];
          if (prior?.substitution && result.review?.alternatives?.some(a => a.guide && a.page === i+1)) return [];
          if (prior) return ['Page ' + (i+1) + ' uses a fallback. Review the ' + prior.reason + ' before publication.'];
          if (guard.held.has(n)) return ['Page ' + (i+1) + ' uses a fallback. ' + guard.held.get(n)];
          return sourceIssues.has(n) ? ['Page ' + (i+1) + ' · ' + sourceIssues.get(n)] : [];
        });
        const contentIssues = citationConcerns([],authored);
        if(!result.review.finalReview?.model)contentIssues.push(...checkExcerpts(result.buffer,pages,preliminary),
          ...numericalConcerns(authored,editorial.warnings),...citationConcerns(editorial.warnings,authored));
        result.review.warnings.push(...editorial.warnings.filter(w=>!contentIssues.includes(w)&&
          !(result.review?.correctedIssues??[]).some(i=>i.includes(w))).map(w=>physicalReferences(w,pages)));
        const extra=[...diagramIssues,...contentIssues.map(i=>physicalReferences(i,pages))];
        if(sources.size)for(const binding of result.review.evidence??[])if(binding.status==='unverified' &&
            !result.review.dataWarnings?.includes(binding.page))
          extra.push('Page '+binding.page+' · Verify the unmatched public citation against its original source.');
        result.review.repairs.push(...prepared.repairs, ...editorial.repairs);
        const r=result.review,final=r.finalReview;
        if(!r.digest||r.pages!==result.slideCount||r.pages>maxSlides||r.pages<minSlides)throw Error('Slide count changed.');
        const {readSlides}=await import('../projects/office');
        const exported=readSlides(result.buffer);
        if(exported.length!==r.pages)throw Error('Export page mapping failed.');
        try {
          const visible=readSlides(result.buffer,true);
          const checks=deckChecks(topics,visible,r,authored);
          r.teamCoverage=checks.coverage;
          extra.push(...checks.issues,...(context.teamDelivery?.issues()??[]));
          const findings=semanticReview(result.buffer,visible,r,authored,intents,request);
          extra.push(...findings);
          if(base?.data.protected){
            for(const evidence of r.evidence??[]){
              if(evidence.status==='unverified')
                extra.push('Page '+evidence.page+' · Recheck the original sources before approving this revision.');
            }
          }
          workspace.review(findings);
        }catch{
          extra.push('Diagram and visible evidence review incomplete. Check the exported slides.');
        }
        if(base&&merged){
          const map=pageMap(r,intents);
          verifyUntouched(base,result.buffer,map);
          changedPages=map.flatMap((id,i)=>merged.changed.includes(id)||id!==base.data.pages[i]?[i+1]:[]);
        }
        // Only name sections that survived review and are visible in the actual file.
        for (const page of physical) {
          if (page.page === 1 || guard.held.has(page.source - 1)) continue;
          const title = authored[page.source - 1]?.title?.split(/\s+[|·—]\s+/)[0].trim();
          if (title && title.length <= 42 && !/verification required|^(?:contents|agenda|overview|appendix|references|sources)$/i.test(title)
            && exported[page.page - 1]?.text.includes(title)) sections.add(title);
        }
        const mismatch:string[]=[];
        const entry=peer('pptx',r.digest,exported.map(p=>p.text).join('\n'),[],mismatch);
        if(policy.crossFile)mismatch.push(...conflicts(entry.facts,related));
        extra.push(...mismatch);
        for(const p of physical){
          if(!guard.held.has(p.source-1))continue;
          const exportedText=exported[p.page-1].text;
          if(!exportedText.includes('Verification required'))throw Error('Missing evidence hold.');
        }
        r.correctedIssues=[...new Set([...prepared.correctedIssues,...(r.correctedIssues??[])])];
        if(final)final.correctedIssues=r.correctedIssues;
        const scenes = result.guides?.length ? recoveryIntents(intents,result.guides,guard.held,protectedDraft) : intents;
        const reasons = new Map<number,'layout'|'workflow'|'evidence'>();
        for (const page of physical) {
          const reason = scenes[page.source-1]?.recovery?.reason;
          if (reason) reasons.set(page.page,reason);
        }
        sealReview(r,result.buffer,heldIssues,extra,reasons);
        if(result.guides?.length) workspace.bind(scenes);
        if(r.passed&&policy.crossFile)remember(entry);
        r.models = {
          author,
          requestedAuthor: config.authorModel || undefined,
          editor: r.events?.find(v => v.actor === 'author' && v.state === 'attempted')?.model,
          requestedReviewer: final?.fallback?.from || config.reviewerModel || undefined,
          reviewer: final?.model,
        };
        recordSummary({at:new Date().toISOString(),format:'pptx',disposition:r.receipt?.disposition,
          renderer:r.production?.renderer,verificationFailure:final?.verificationFailure,
          reviewedPages:final?.reviewedPages,pages:r.pages,hints:r.receipt?.exceptions.length,
          rejected:r.events?.filter(v=>v.state==='rejected'||v.state==='rolled-back').length,
          ...r.models,passed:r.passed,calls:final?.calls??0,tokens:final?.tokens??0,durationMs:Date.now()-started,
          correctedCount: r.correctedIssues.length, unresolvedCount: r.issues.length,
          minorCount: final?.minorNotes?.length ?? 0,
          edits:final?.corrections.length??0,checks:r.attempts?.length??1,peers:related.length,backup:final?.fallback?.reason,costCeiling:final?.costCeiling});
      }
      await context.generation?.check();
      stage='write';
      if(run&&result.review){
        let saved;
        let failure:import('../pptxgen/revisions').SnapshotFailure|undefined;
        try{
          saved=revisionSnapshot({...args,theme:args.theme??config.defaultTheme},result.revisedSlides??slidesToProcess,
            intents,result.review,topics,result.buffer,!!context.presentationSources||!!base?.data.protected,changedPages??[],
            result.guides,guard.held,reason=>{ failure=reason; });
          if(saved) saved.reviewRecord = retainChecks(reviewer?.continuity?.current,result.review);
          if(saved) {
            saved.pageBounds = pageBounds;
            saved.mixedDiagrams = mixedPreference(base?.task ?? request,base?.data.mixedDiagrams);
          }
          if(saved){
            saved.designRoot=base?.data.designRoot??requestId;
            if(designLibrary) saved.designLibrary=library.freeze(designLibrary,result.review);
          }
          if(saved && legacyContinuations) saved.legacyContinuations = [...legacyContinuations];
          if(saved && legacyFlows) saved.legacyFlows = [...legacyFlows];
          if(saved && result.workflowLayouts?.length) saved.workflowLayouts = result.workflowLayouts;
          if(saved && result.workflowLimits?.length) saved.workflowLimits = result.workflowLimits;
          if(saved && legacyPagination) delete saved.layoutVersion;
          if (saved && priorStyle) saved.styleVersion = priorStyle.styleVersion;
        }catch{ failure='snapshot_failed'; }
        revision=prepareRecord(run,requestId,result.review,saved,failure);
      }
      if(base&&!revision)needs('The edit could not be verified. Your original is unchanged.');
      const prefix=result.review?.passed?'':(result.review?.receipt?.disposition??'Draft')+' - ';
      const filename = generateDocumentFilename(prefix+args.title, 'pptx', threadId)
        .replace(/\.pptx$/, '_'+requestId.slice(0,8)+'.pptx');
      const filepath = path.join(getOutputDirectory(),filename);
      fs.writeFileSync(filepath,result.buffer,{flag:'wx'});
      stage='register';
      let docId:number;
      try {
        docId=await registerDeck(threadContext,threadId,requestId,filename,filepath,result.buffer,result.review?.finalReview,result.review,revision);
      }catch(error){
        // Registration may have committed even when there is no revision history.
        const winner=await existingDeck(threadContext,threadId,requestId);
        // Reconcile a lost acknowledgement or unique operation race before cleanup.
        const db=await (await import('../db/kysely')).getDb();
        const owner=await db.selectFrom(threadContext.isWorkspace?'workspace_outputs':'thread_outputs')
          .select('id').where('filepath','=',filepath).executeTakeFirst();
        if(!owner)await fs.promises.unlink(filepath).catch(()=>{});
        if(winner) {
          await reviewer?.privateDraft?.clear();
          return winner;
        }
        throw error;
      }
      await reviewer?.privateDraft?.clear();
      if(revision?.reason) console.warn('[PptxGen] Revision history unavailable',requestId,revision.reason);
      const downloadUrlPrefix=threadContext.isWorkspace?'/api/workspace-documents':'/api/documents';
      const review=result.review;
      if(!threadContext.isWorkspace && context.organizationId && review && !context.projectEvidence && !context.projectReads?.length){
        try{
          const db=await (await import('../db/kysely')).getReadyDb();
          await library.collect(db,context.organizationId,threadId,docId,base?.data.designRoot??requestId,slidesToProcess,
            review,!!base && /\b(redesign|reformat|restyle|new layout)\b/i.test(base.task),request);
        }catch{ /* Optional counters must never prevent delivery. */ }
      }
      if(review?.receipt){
        const verified=new Set<number>();
        const blocked=new Set(review.receipt.findings.filter(f=>f.state!=='resolved').flatMap(f=>f.pages));
        const global=review.receipt.findings.some(f=>f.state==='open'&&!f.pages.length);
        if(!global&&review.checks?.editability==='passed'&&review.checks.render==='passed'&&review.checks.layout==='passed'){
          const map=review.physicalMap??[];
          for(const p of map)if(map.every((part,i)=>part.source!==p.source||
            (!blocked.has(i+1)&&!review!.receipt!.unchecked.includes(i+1))))verified.add(p.source-1);
        }
        if(verified.size)await state.diagram(request,result.revisedSlides??slidesToProcess,{digest:review.receipt.digest,verified});
      }
      if(review&&!review.passed) await record({stage:'review',errorCode:'DRAFT',retryable:false});
      console.info('[PptxGen] verified', { requestId, bytes:result.buffer.length, status:review?.verified,
        author:context.browserModel,reviewer:review?.finalReview?.model,reviewStatus:review?.finalReview?.status,
        renders:review?.attempts?.length,repairs:review?.repairs.length,corrections:review?.finalReview?.corrections.length,
        elapsedMs:Date.now()-started });

      // Build response
      const response: PptxGenResponse = {
        success: true, requestId,
        review: result.review?{...result.review,manifest:undefined}:undefined,
        document: {
          id: docId,
          digest:result.review?.digest,
          fileType:'pptx',
          filename,
          fileSize: result.fileSize,
          slideCount: result.slideCount, changedPages, revisionAvailable:revision?.editable??(run?false:undefined),
          revisionReason:revision?.reason,
          title: args.title,
          sections: [...sections].slice(0, 3),
          downloadUrl: `${downloadUrlPrefix}/${docId}/download`,
        },
      };

      // Add image generation stats if applicable
      if (imageGenAvailable && (result.imageSlides > 0 || result.failedImages > 0 || attemptedDiagrams > 0)) {
        const used = (review?.manifest ?? []).filter(p => p.workflowFallback === 'image' && !diagramImages.has(p.source)).length;
        response.imageGeneration = {
          attempted: result.imageSlides + result.failedImages + attemptedDiagrams,
          successful: result.imageSlides + used,
          failed: result.failedImages + attemptedDiagrams - used,
        };
      }

      // Add fallback info if image_gen was disabled
      if (imagesFallbackToText > 0) {
        response.imageGenDisabled = true;
        response.imagesFallbackToText = imagesFallbackToText;
      }

      return JSON.stringify(response);
    } catch (error) {
      if(error instanceof RevisionProblem)return JSON.stringify({success:false,retryable:false,errorCode:'REVISION_CONFLICT',error:error.message});
      const failure=exportFailure(error,stage,requestId,hasImages);
      // Retain a code location for unexpected renderer failures without
      // logging the exception message, author text, sources or tool arguments.
      const location = error instanceof Error && ['RENDER_FAILED','PLAN_FAILED'].includes(failure.errorCode ?? '')
        ? error.stack?.split('\n').find(line => /^\s+at /.test(line))
          ?.match(/[\w.-]+\.[jt]s:\d+:\d+/)?.[0] : undefined;
      await record(failure,location);
      if (error instanceof SlideProblem && failure.retryable && error.affected.length) {
        const positions = correctionPositions(context.deckRun?.base,submittedCount,error.affected);
        if (positions.includes(0)) return JSON.stringify({...failure,retryable:false});
        if (positions !== error.affected) return JSON.stringify({...failure,slide:positions[0],affected:positions,
          error:failure.error+' Correct positions '+positions.join(', ')+' in the submitted replacement list.'});
      }
      return JSON.stringify(failure);
    } finally {
      workspace?.close();
      if(release)await release().catch(()=>console.warn('[PptxGen] lease expiry pending',{requestId}));
    }
  }),
};
