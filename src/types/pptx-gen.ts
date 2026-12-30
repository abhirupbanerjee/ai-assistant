/**
 * PPTX Generation Tool Types
 *
 * Type definitions for the PowerPoint presentation generation tool.
 */

// ============ Tool Arguments ============

export interface PresentationBrief {
  mode?: 'live'|'reading'|'workshop';
  language?: string;
  canvas?: 'wide'|'standard'|'compact';
  reviewRequired?: boolean;
  audience: string;
  purpose: 'pitch' | 'review' | 'walkthrough' | 'training' | 'solution' | 'performance';
  decision: string;
}
export type PresentationDisposition = 'Approved' | 'Approved with advisories' | 'Delivered with exceptions' | 'Verification incomplete' | 'Draft';
export interface ReviewEvent {
  digest: string; pages: number[]; actor: 'reviewer'|'author'|'renderer'|'research';
  state: 'checked'|'rejected'|'retained'|'rolled-back'|'proposed'|'pending'|'attempted';
  model?:string; reason?:string; elapsedMs?:number; tokens?:number; group?:string;
}
export type WorkflowFallback = 'native' | 'vector' | 'image' | 'table';
/** Server-only recovery mode keyed by the one-based authored slide number. */
export type WorkflowLayout = [number, WorkflowFallback | 'compact' | 'original'];

export interface PresentationAlternative {
  page: number;
  source: number;
  from: 'chart' | 'table' | 'workflow' | 'image';
  to: 'table' | 'text' | 'mermaid';
  /** Bound to the selected PowerPoint and checked independently of the reviewer. */
  digest: string;
  guide: boolean;
  blocked?: string;
}

export interface PresentationReview {
  /** Delivery fallback only. Never grants approval. */
  recovery?: 'withheld' | 'retained';
  dataWarnings?: number[];
  alternatives?: PresentationAlternative[];
  teamCoverage?: Partial<Record<import('../lib/agent-registry/requirements').Topic,number>>;
  receipt?: {
    version:2; digest:string; disposition:PresentationDisposition; unchecked:number[]; exceptions:number[];
    evidencePages?:number[];
    layoutPages?:number[];
    blockers:string[]; manifestDigest?:string; requirementGaps:string[];
    findings:{id:string;issue:string;pages:number[];state:'open'|'resolved'|'exception';proof?:string}[];
  };
  physicalMap?: {workflowFallback?:WorkflowFallback;id:string;source:number;part:number;objects:number[];fingerprint:string}[];
  /** Requested defaults and actual participants for this export. */
  models?: { author?: string; editor?: string; reviewer?: string; requestedAuthor?: string; requestedReviewer?: string };
  events?: ReviewEvent[];
  verifiedFindings?: {issue: string; proof: string}[];
  evidence?: {page:number;sourceIds:string[];claimIds:string[];status:'cited'|'unverified'|'no_external_claims'}[];

  correctedIssues?: string[];
  finalReview?: {
    minorNotes?: string[];
    correctedIssues?: string[];
    unresolvedIssues?: string[];
    costCeiling?:number;
    model?: string;
    status: 'passed' | 'failed' | 'unavailable';
    digest: string;
    /** Physical pages in the saved file. Coverage is recorded separately. */
    pages: number;
    reviewedPages?: number;
    checkedPages?:number[];
    acceptedAlternatives?:number[];
    reusedPages?:number[];
    verificationFailure?:string;
    calls: number;
    tokens: number;
    elapsedMs: number;
    corrections: string[];
    fallback?: {from?:string;to:string;reason:string};
  };
  checks?:Record<'content'|'editability'|'layout'|'render'|'design','passed'|'failed'|'not_requested'|'unavailable'>;
  manifest?:{designFamily?:string;designVersion?:number;design?:import("../lib/design-library/catalog").Design;workflowFallback?: WorkflowFallback; workflowSourceDigest?:string;page:number;id:string;source:number;layout:string;regions:import('../lib/pptxgen/regions').Placement['regions'];rejected:string[];objects:{id:number;name:string;kind:string;region?:string}[]}[];
  production?:{version:1;mode:string;pages:number;components:number;elapsedMs:number;renderer?:{queueMs:number;submissions:number;failure?:string};pdfDigest?:string};
  attempts?:{digest:string;passed:boolean;issues:string[];verified:string}[];
  digest?: string;
  brief?: PresentationBrief;
  outline?: {title:string;type:string;sourceSlide:number}[];
  critic?: {model:string;setting:string;tokens:number};
  passed: boolean;
  pages: number;
  issues: string[];
  warnings: string[];
  repairs: string[];
  verified: 'structure' | 'render' | 'draft';
}
export interface PptxGenToolArgs {
  storyboard?: import('../lib/pptxgen/intent').Scene[];
  revisionOrder?: string[];
  figures?: import('../lib/pptxgen/figures').Figure[];
  evidenceMap?: import('../lib/pptxgen/planning').Evidence[];
  decisionData?: import('../lib/pptxgen/decision').Decision;
  brief?: PresentationBrief;
  font?: string;
  /** Presentation title */
  title: string;
  /** Array of slide definitions */
  slides: SlideDefinition[];
  /** Visual theme */
  theme?: ThemeName;
  /** Accent color for highlights, chart fills, stat numbers (hex, e.g. "#3B82F6") */
  accentColor?: string;
  /** Ordered deck colors. The first is primary unless accentColor is supplied. */
  palette?: string[];
}

// ============ Slide Layout ============

export type SlideLayout = 'full' | 'split-left' | 'split-right' | 'split-top';

// ============ Slide Types ============

export type SlideType =
  | 'mermaid'
  | 'exhibit'
  | 'title'
  | 'content'
  | 'two-column'
  | 'comparison'
  | 'stats'
  | 'image'
  | 'closing'
  | 'chart'
  | 'table'
  | 'timeline'
  | 'metric-cards'
  | 'swot'
  | 'funnel'
  | 'before-after'
  | 'process'
  | 'swimlane'
  | 'kanban'
  | 'pyramid'
  | 'radial-progress'
  | 'icon-grid'
  | 'comparison-matrix'
  | 'quote'
  | 'agenda'
  | 'team'
  | 'geo';

export interface SlideDefinition {
  /** Retain the authoring source in slide notes, including native conversions. */
  mermaid?: string;
  /** First choice for a structured workflow. The original graph remains authoritative. */
  diagramPreference?: 'native' | 'mermaid';
  mermaidMode?: 'auto' | 'native' | 'vector';
  exhibit?: import('../lib/pptxgen/planning').Exhibit;
  chartLinks?: import('../lib/pptxgen/figures').ChartLink[];
  claims?: import('../lib/pptxgen/decision').Claim[];
  takeaway?: string;
  evidence?: string;
  jump?: {label:string; slide:number};
  /** Slide layout type */
  type: SlideType;
  /** Slide title */
  title: string;
  /** Optional explanatory paragraph displayed below the title (1-2 sentences) */
  description?: string;
  /** Layout mode for visual slides: full (default), split-left, split-right, split-top */
  layout?: SlideLayout;
  /** Main content (for content/closing slides) */
  content?: string;
  /** Left column content (for two-column/comparison) */
  leftContent?: string;
  /** Right column content (for two-column/comparison) */
  rightContent?: string;
  /** Stats for stats slide */
  stats?: StatItem[];
  /** Chart data (for chart slides) */
  chartData?: ChartSlideData;
  /** Table data (for table slides) */
  tableData?: TableSlideData;
  /** Timeline data (for timeline slides) */
  timelineData?: TimelineSlideData;
  /** Metric cards data (for metric-cards slides) */
  metricCardsData?: MetricCardsSlideData;
  /** SWOT data (for swot slides) */
  swotData?: SwotSlideData;
  /** Funnel data (for funnel slides) */
  funnelData?: FunnelSlideData;
  /** Before/after data (for before-after slides) */
  beforeAfterData?: BeforeAfterSlideData;
  /** Process data (for process slides) */
  processData?: ProcessSlideData;
  swimlaneData?: ProcessSlideData & { lanes: string[] };
  /** Kanban data (for kanban slides) */
  kanbanData?: KanbanSlideData;
  /** Pyramid data (for pyramid slides) */
  pyramidData?: PyramidSlideData;
  /** Radial progress data (for radial-progress slides) */
  radialProgressData?: RadialProgressSlideData;
  /** Icon grid data (for icon-grid slides) */
  iconGridData?: IconGridSlideData;
  /** Comparison matrix data (for comparison-matrix slides) */
  comparisonMatrixData?: ComparisonMatrixSlideData;
  /** Quote data (for quote slides) */
  quoteData?: QuoteSlideData;
  /** Agenda data (for agenda slides) */
  agendaData?: AgendaSlideData;
  /** Team data (for team slides) */
  teamData?: TeamSlideData;
  /** Geo data (for geo slides) */
  geoData?: GeoSlideData;
  /** Prompt for AI image generation (for image slides) */
  imagePrompt?: string;
  /** Style hint for image generation */
  imageStyle?: string;
  /** Resolution for image generation: 512 (preview), 1K (standard), 2K (high-fidelity), 4K (print). Default: 1K */
  imageResolution?: string;
  /** Speaker notes */
  speakerNotes?: string;
  /** Optional emoji/icon shown alongside the title for content/closing fallback slides (Tier 3) */
  icon?: string;
}

export interface StatItem {
  /** Large value/number display */
  value: string;
  /** Description label */
  label: string;
  /** Optional small caption below label (e.g., "+12% vs last month") */
  caption?: string;
}

// ============ Phase 1: New Slide Type Interfaces ============

/** Supported chart types */
export type ChartType = 'bar' | 'line' | 'pie' | 'doughnut' | 'area';

export interface ChartSeries {
  /** Series name (displayed in legend) */
  name: string;
  /** Data values for this series */
  values: number[];
}

export interface ChartSlideData {
  /** Chart type */
  chartType: ChartType;
  /** X-axis category labels */
  categories: string[];
  /** Data series (1 for pie/doughnut, 1+ for bar/line/area) */
  series: ChartSeries[];
  /** Show legend (default: true for multi-series) */
  showLegend?: boolean;
  /** Show data labels on chart */
  showValues?: boolean;
  /** Optional Y-axis label */
  yAxisLabel?: string;
}

export interface TableSlideData {
  /** Column headers */
  headers: string[];
  /** Data rows (each row is an array of cell values) */
  rows: string[][];
  /** Optional relative column width weights (e.g. [1,2,1]); normalized to fit the table width. Default: equal. */
  columnWidths?: number[];
  /** Header row background color hex (default: accentColor) */
  headerColor?: string;
  /** Alternate row shading (default: true) */
  striped?: boolean;
}

export type TimelineOrientation = 'horizontal' | 'vertical';

export interface TimelineEvent {
  /** Shared Gantt row label. Omit for meetings spanning the whole project. */
  phase?: string;
  /** On a Gantt chart, date contains one-based periods or inclusive ranges. */
  kind?: 'work' | 'meeting' | 'delivery' | 'milestone';
  /** Date or timeframe label (e.g., "Q1 2025", "Jan 2026") */
  date: string;
  /** Event title */
  title: string;
  /** Optional event detail */
  description?: string;
}

export interface TimelineSlideData {
  /** Horizontal project schedule. Optional first calendar month is one-based. */
  gantt?: { unit: 'week' | 'month'; periods: number; startMonth?: number };
  /** Timeline events in chronological order */
  events: TimelineEvent[];
  /** Layout orientation (default: horizontal) */
  orientation?: TimelineOrientation;
}

export type TrendDirection = 'up' | 'down' | 'flat';

export interface MetricCard {
  /** Metric name */
  label: string;
  /** Display value (e.g., "99.97%", "$12.4M") */
  value: string;
  /** Trend direction */
  trend?: TrendDirection;
  /** Trend delta text (e.g., "+0.02%", "-18ms") */
  trendValue?: string;
  /** Card accent color hex (default: auto from trend direction) */
  color?: string;
}

export interface MetricCardsSlideData {
  /** Metric cards */
  cards: MetricCard[];
  /** Number of cards per row (default: auto based on count, 2-4) */
  columns?: number;
}

// ============ Phase 2: Strategic Slide Type Interfaces ============

export interface SwotSlideData {
  /** Internal positive factors */
  strengths: string[];
  /** Internal negative factors */
  weaknesses: string[];
  /** External positive factors */
  opportunities: string[];
  /** External negative factors */
  threats: string[];
}

export interface FunnelStage {
  /** Stage name */
  label: string;
  /** Count or value at this stage */
  value: number;
  /** Stage color (default: gradient from top) */
  color?: string;
}

export interface FunnelSlideData {
  /** Stages from top (widest) to bottom (narrowest) */
  stages: FunnelStage[];
  /** Show conversion percentages between stages */
  showPercentages?: boolean;
  /** Prefix for value display (e.g., "$", "#") */
  valuePrefix?: string;
  /** Suffix for value display (e.g., "%", " users") */
  valueSuffix?: string;
}

export interface BeforeAfterPanel {
  /** Panel label ("Before", "After") */
  label: string;
  /** Bullet points (newline separated) */
  content: string;
  /** Panel accent color (default: red for before, green for after) */
  color?: string;
}

export interface BeforeAfterSlideData {
  /** Left ("Before") panel */
  left: BeforeAfterPanel;
  /** Right ("After") panel */
  right: BeforeAfterPanel;
}

export type ProcessOrientation = 'horizontal' | 'vertical';

export interface ProcessEdge {
  from: number;
  to: number;
  label?: string;
}
export interface ProcessStep {
  icon?: keyof typeof import('../lib/pptxgen/icons').icons;
  lane?: string;
  kind?: (typeof import('../lib/pptxgen/flow-shapes').flowRoles)[number];
  /** Step number (1-based) */
  number: number;
  /** Step title */
  title: string;
  /** Step detail */
  description?: string;
}

export interface ProcessSlideData {
  /** Ordered owners. When present every step must name its owner. */
  lanes?: string[];
  /** Complete directed graph keyed by step number. Omit only for a linear sequence. */
  edges?: ProcessEdge[];
  /** Process steps in order */
  steps: ProcessStep[];
  /** Layout orientation (default: horizontal) */
  orientation?: ProcessOrientation;
  /** Show step numbers (default: true) */
  showNumbers?: boolean;
  /** Show connector arrows (default: true) */
  showArrows?: boolean;
}

// ============ Phase 3: Specialized Slide Type Interfaces ============

export interface KanbanColumn {
  header: string;
  color?: string;
  cards: string[];
}

export interface KanbanSlideData {
  columns: KanbanColumn[];
}

export interface PyramidLevel {
  label: string;
  color?: string;
  description?: string;
}

export interface PyramidSlideData {
  levels: PyramidLevel[];
  orientation?: 'top-down' | 'bottom-up';
}

export interface RadialProgressItem {
  label: string;
  value: number;
  color?: string;
}

export interface RadialProgressSlideData {
  items: RadialProgressItem[];
}

export interface IconGridItem {
  icon: string;
  title: string;
  desc: string;
}

export interface IconGridSlideData {
  items: IconGridItem[];
  layout?: '2x2' | '3x2' | '4x2';
}

export interface MatrixRow {
  criteria: string;
  /** Name of the column header that is the winner for this row (enables winner highlighting when showWinner is true) */
  winner?: string;
  [option: string]: string | undefined;
}

export interface ComparisonMatrixSlideData {
  headers: string[];
  rows: MatrixRow[];
  showWinner?: boolean;
}

export interface QuoteSlideData {
  quote: string;
  attribution?: string;
  role?: string;
}

export interface AgendaItem {
  /** One-based source slide number. */
  slide?: number;
  number?: number;
  title: string;
  description?: string;
}

export interface AgendaSlideData {
  items: AgendaItem[];
  numbered?: boolean;
}

export interface TeamMember {
  name: string;
  role: string;
  bio?: string;
}

export interface TeamSlideData {
  members: TeamMember[];
  columns?: number;
}

export interface GeoMarker {
  label: string;
  lat: number;
  lng: number;
  size?: 'small' | 'medium' | 'large';
}

export interface GeoSlideData {
  region?: 'world' | 'us' | 'europe' | 'asia';
  markers: GeoMarker[];
}

// ============ Themes & Colors ============

export type ThemeName = 'light' | 'dark';

export interface ThemeConfig {
  /** Slide background color (without #) */
  background: string;
  /** Primary/header text color (without #) */
  textColor: string;
  /** Body/secondary text color (without #) */
  bodyTextColor: string;
  /** Border/divider color (without #) */
  borderColor: string;
  /** Configurable accent color for highlights, chart fills, stat numbers (without #) */
  accentColor: string;
  /** Header font family */
  headerFont: string;
  /** Body font family */
  bodyFont: string;
}

// ============ Tool Configuration ============

export interface PptxGenConfig {
  reviewEnabled?: boolean;
  reviewerModel?: string;
  /** Per-call output ceiling for the rendered PowerPoint review. */
  reviewerOutputTokens?: number;
  autoCorrect?: boolean;
  reviewerFallback?: boolean;
  captureFailedDecks?: boolean;
  /** Default theme */
  defaultTheme: ThemeName;
  /** Maximum slides per presentation */
  maxSlides: number;
  /** Maximum image slides per presentation */
  maxImageSlides: number;
  /** Enable AI image generation for image slides */
  enableImageGeneration: boolean;
  /** Maximum characters per slide content (triggers overflow warning) */
  maxCharsPerSlide: number;
  /** Maximum characters for description field */
  maxDescriptionLength: number;
  /** Branding settings */
  branding: {
    enabled: boolean;
    logoUrl?: string;
    organizationName?: string;
  };
}

// ============ Generation Result ============

export interface PptxResult {
  /** Authored slide number and node limit from the last successful export. */
  workflowLimits?: [number, number][];
  workflowLayouts?: WorkflowLayout[];
  /** Internal only. Re-evaluate author warnings against accepted changes. */
  revisedSlides?: SlideDefinition[];
  /** Server-only final guide frames. Never accept these in tool arguments. */
  guides?: import('../lib/pptxgen/storyboard').Frame[];
  review?: PresentationReview;
  /** Generated file buffer */
  buffer: Buffer;
  /** Number of slides */
  slideCount: number;
  /** File size in bytes */
  fileSize: number;
  /** Number of successfully generated image slides */
  imageSlides: number;
  /** Number of failed image generations (fell back to text) */
  failedImages: number;
}

// ============ Tool Response ============

export interface PptxGenResponse {
  requestId?: string;
  stage?: string;
  retryable?: boolean;
  slide?: number;
  object?: string;
  review?: PresentationReview;
  success: boolean;
  document?: {
    digest?: string;
    /** thread_outputs/workspace_outputs row id (needed for private preview identity) */
    id?: number;
    fileType?: 'pptx';
    filename: string;
    fileSize: number;
    slideCount: number;
    title?: string;
    sections?: string[];
    changedPages?:number[];
    revisionAvailable?:boolean;
    revisionReason?:string;
    downloadUrl: string;
  };
  imageGeneration?: {
    attempted: number;
    successful: number;
    failed: number;
  };
  imageGenDisabled?: boolean;
  imagesFallbackToText?: number;
  error?: string;
  errorCode?: string;
  suggestion?: string;
}
