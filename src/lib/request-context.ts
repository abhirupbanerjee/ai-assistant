/**
 * Request Context using AsyncLocalStorage
 *
 * Provides context propagation through async call stacks without
 * explicitly passing parameters. Used to pass threadId, messageId,
 * and categoryId to autonomous tools during execution.
 */

import { ResearchTurn } from './tools/research-turn';
import { AsyncLocalStorage } from 'async_hooks';

/**
 * Context available during request processing
 */
export interface RequestContext {
  deckRun?: import('./db/compat/presentation-revisions').DeckRun;
  teamDelivery?: Pick<import('./agent-registry/workspace').TeamWorkspace,'requirements'|'issues'> & Partial<Pick<import('./agent-registry/workspace').TeamWorkspace,'presentationSections'>>;
  specialistExports?: { name: string; raw: string }[];
  specialist?: import('./agent-registry/output').SpecialistMeter;
  generation?: { signal: AbortSignal; check: () => Promise<void> };
  outputIntent?: import('./image-gen/intent').OutputIntent;
  onImageRetry?: (reason: string) => void;
  imageBrief?: import('./image-gen/delivery').ImageBrief;
  exportIndex?: number;
  htmlRecovery?: import('./docgen/html/recovery').HtmlRecovery;
  htmlWriter?: Omit<import('./docgen/html/long-form').WriterOptions, 'validateDiagram'>;
  artifactPending?: {file?:import('./artifact-review/turn').Peer};
  artifactBatch?: string[];
  artifactTurn?: import('./artifact-review/turn').Turn;
  effort?: import('./effort').EffortRequest;
  browserSessionId?: string;
  /** Only set on authenticated interactive chat requests. */
  projectOwner?: number;
  projectReads?: {id:string;digest:string;page:number;end?:number;sheet?:string;cells?:string}[];
  projectEvidence?: import('./projects/context').References;
  browserUserId?: number;
  browserModel?: string;
  browserMode?: import('@/types/browser').BrowserMode;
  desktopGrant?: string;
  webSearchEnabled?: boolean;
  researchTurn?: ResearchTurn;
  researchBatch?: ReturnType<ResearchTurn['batch']>;
  /** Only set inside a delegated public research invocation. */
  researchUrls?: Set<string>;
  browserEvidence?: Map<string, import('./browser/evidence').BrowserEvidence>;
  /** Thread ID for the current chat */
  threadId?: string;
  /** Message ID being processed */
  messageId?: string;
  /** Category IDs for branding/config resolution and tool access */
  categoryIds?: number[];
  /** User ID making the request */
  userId?: string;
  /** User message for context-aware tool decisions */
  userMessage?: string;
  /** Current instructions, including the prior brief for a presentation export retry. */
  presentationRequest?: string;
  /** Successful public web retrievals scoped to one presentation turn. */
  specialistSources?: ReturnType<typeof import('./pptxgen/research-check').specialistSources>;
  presentationSources?: Map<string,string>;
  presentationExtract?:(urls:string[])=>Promise<void>;
  agentTask?: string;
  /** Keep a local-only executor on its own author route. */
  privateExecutor?: boolean;
  /** Immutable ancestry. Parallel siblings have independent paths. */
  agentPath?: readonly string[];
  projectModel?: string;
  /**
   * Organization ID for tenancy-scoped credential resolution (AI & API Setup
   * Redesign). Absent → the DEFAULT organization (parity with legacy runtime).
   */
  organizationId?: number;
  /** Non-secret routing identity for scoping transient model health. */
  modelCredentialTags?: Map<string, string>;
  presentationReviewFailed?: boolean;
}

/**
 * AsyncLocalStorage instance for request context
 */
export const requestContextStorage = new AsyncLocalStorage<RequestContext>();

/**
 * Get the current request context
 * Returns empty object if no context is set
 */
export function getRequestContext(): RequestContext {
  return requestContextStorage.getStore() || {};
}

/**
 * Run a function with request context
 *
 * @param context - Context to make available during execution
 * @param fn - Function to run with context
 * @returns Result of the function
 *
 * @example
 * ```ts
 * const result = await runWithContext(
 *   { threadId: '123', categoryIds: [1, 2] },
 *   () => ragQuery(message, history)
 * );
 * ```
 */
export function runWithContext<T>(context: RequestContext, fn: () => T): T {
  // Merge with the parent context so nested `runWithContext`/`runWithContextAsync`
  // scopes (agent executor, tools) inherit fields set by the outer route — most
  // importantly `organizationId` — unless they explicitly override them.
  const parent = requestContextStorage.getStore();
  const scope = { ...parent, ...context };
  // Share only work belonging to this request, including concurrently dispatched tools.
  if (!parent || (['organizationId','threadId','userId','messageId'] as const).some(
    key => scope[key] !== parent[key])) { scope.teamDelivery = context.teamDelivery; scope.htmlRecovery = context.htmlRecovery; scope.exportIndex = context.exportIndex; scope.artifactTurn = undefined; scope.artifactPending = undefined; scope.artifactBatch = undefined; scope.onImageRetry = context.onImageRetry; scope.imageBrief = context.imageBrief; scope.outputIntent = context.outputIntent; }
  if (!parent || scope.agentTask || scope.agentPath?.length || scope.specialist ||
    (['organizationId','threadId','userId','messageId','browserUserId'] as const).some(key=>scope[key]!==parent[key])) {
    scope.specialistExports = undefined;
    scope.deckRun=context.deckRun;
  }
  scope.artifactTurn ??= { files: [], queue: Promise.resolve() };
  if (scope.userMessage) scope.researchTurn ??= new ResearchTurn(scope.userMessage);
  return requestContextStorage.run(scope, fn);
}

/**
 * Run an async function with request context
 *
 * @param context - Context to make available during execution
 * @param fn - Async function to run with context
 * @returns Promise with result of the function
 */
export async function runWithContextAsync<T>(
  context: RequestContext,
  fn: () => Promise<T>
): Promise<T> {
  return runWithContext(context,fn);
}
