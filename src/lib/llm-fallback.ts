/**
 * LLM Fallback System
 *
 * Provides resilient model selection with automatic fallback:
 * 1. Capability fallback: Auto-switch to capable model for vision/tools
 * 2. Availability fallback: When selected model fails, try fallback
 */

import { resolveProviderCredentialForRequest } from './provider-credential';
import { getRequestContext } from './request-context';
import { getActiveModels } from './db/compat/enabled-models';
import { getLlmFallbackSettings, getRoutesSettings } from './db/compat/config';
import { classifyFallbackError, fallbackErrorMessage } from './llm-fallback-policy';

// ============ Types ============

export type FallbackReason =
  | 'rate_limit'
  | 'quota_exceeded'
  | 'model_unavailable'
  | 'unavailable_for_this_account'
  | 'api_error'
  | 'auth_error'
  | 'vision_required'
  | 'tools_required'
  | 'auto_selected';

export interface ModelSwitchEvent {
  originalModel: string;
  newModel: string;
  reason: FallbackReason;
  timestamp: Date;
}

export interface ModelResolution {
  models: string[];
  capabilitySwitch?: ModelSwitchEvent;
}

/**
 * Custom error class for LLM fallback failures
 */
export class LlmFallbackError extends Error {
  code: 'NO_MODELS_AVAILABLE' | 'ALL_MODELS_FAILED' | 'CAPABILITY_UNAVAILABLE';
  recoverable: boolean;
  attemptedModels?: string[];
  originalError?: unknown;

  constructor(options: {
    code: 'NO_MODELS_AVAILABLE' | 'ALL_MODELS_FAILED' | 'CAPABILITY_UNAVAILABLE';
    message: string;
    recoverable: boolean;
    attemptedModels?: string[];
    originalError?: unknown;
  }) {
    super(options.message, { cause: options.originalError });
    this.name = 'LlmFallbackError';
    this.code = options.code;
    this.recoverable = options.recoverable;
    this.attemptedModels = options.attemptedModels;
    this.originalError = options.originalError;
  }
}

// ============ Health Cache (in-memory) ============

const unhealthyModels = new Map<string, { until: number; credential?: string; reason?: FallbackReason }>();
function healthScope() {
  return String(getRequestContext().organizationId ?? 'default') + '/';
}

/**
 * Mark a model as unhealthy for the configured duration
 */
export async function markModelUnhealthy(modelId: string, reason?: FallbackReason): Promise<void> {
  const settings = await getLlmFallbackSettings();
  const duration =
    settings.healthCacheDuration === 'hourly' ? 3600000 :
    settings.healthCacheDuration === 'daily' ? 86400000 : 0;

  if (duration > 0) {
    unhealthyModels.set(healthScope() + modelId, {
      until: Date.now() + duration, reason, credential: getRequestContext().modelCredentialTags?.get(modelId),
    });
    console.log(`[LLM-Fallback] Marked ${modelId} as unhealthy until ${new Date(Date.now() + duration).toISOString()}`);
  }
}

/**
 * Check if a model is currently healthy (not in unhealthy cache)
 */
export function isModelHealthy(modelId: string): boolean {
  const key = healthScope() + modelId;
  const entry = unhealthyModels.get(key);
  if (!entry) return true;
  const tag = getRequestContext().modelCredentialTags?.get(modelId);
  if (Date.now() >= entry.until || (tag && entry.credential && tag !== entry.credential)) {
    unhealthyModels.delete(key);
    return true;
  }

  return false;
}

/**
 * Clear all unhealthy model entries (for admin reset)
 */
export function clearHealthCache(): void {
  unhealthyModels.clear();
  console.log('[LLM-Fallback] Health cache cleared');
}

/**
 * Get list of currently unhealthy models (for admin UI)
 */
export function getUnhealthyModels(): Array<{ modelId: string; expiresAt: Date }> {
  const now = Date.now();
  const result: Array<{ modelId: string; expiresAt: Date }> = [];

  const scope = healthScope();
  for (const [key, entry] of unhealthyModels) {
    if (entry.until <= now) unhealthyModels.delete(key);
    else if (key.startsWith(scope)) {
      result.push({ modelId: key.slice(scope.length), expiresAt: new Date(entry.until) });
    }
  }

  return result;
}

// ============ Error Categorization ============

/**
 * Categorize an API error to determine if fallback should be attempted
 * Returns null for non-recoverable errors
 */
export function isRecoverableApiError(error: unknown): FallbackReason | null {
  const reason = classifyFallbackError(error);
  // Never activate a replacement suggested by a provider. Resolve from
  // the same eligible, credential-scoped catalog as other availability errors.
  return reason === 'model_unavailable' && /no longer available to new users/i.test(fallbackErrorMessage(error))
    ? 'unavailable_for_this_account' : reason;
}

/**
 * Check if a model belongs to Route 2 (direct cloud providers)
 */
export function isRoute2Model(model: string): boolean {
  return model.startsWith('anthropic/')
    || model.startsWith('claude-')
    || model.startsWith('moonshot/')
    || model.startsWith('deepseek-')
    || model.startsWith('deepseek/')
    || model.startsWith('mistral/')
    || model.startsWith('mistral-')
    || model.startsWith('codestral/')
    || model.startsWith('codestral-')
    || model.startsWith('pixtral/')
    || model.startsWith('pixtral-')
    || model.startsWith('gemini/')
    || model.startsWith('gemini-')
    || model.startsWith('openai/')
    || model.startsWith('gpt-')
    || model.startsWith('o1')
    || model.startsWith('o3')
    || model.startsWith('o4');
}

/**
 * Check if a model belongs to Route 3 (local / Ollama direct, air-gapped capable)
 */
export function isRoute3Model(model: string): boolean {
  return model.startsWith('ollama-') || model.startsWith('ollama/');
}

/**
 * Check if a model belongs to Route 5 (aggregator gateways: Fireworks AI, Ollama Cloud)
 */
export function isRoute5Model(model: string): boolean {
  return model.startsWith('accounts/fireworks/models/')
    || model.startsWith('fireworks/')
    || model.startsWith('ollama-cloud/')
    || model.endsWith('-cloud')
    || model.includes(':cloud');
}

// ============ Model Resolution ============

type Candidate = Awaited<ReturnType<typeof getActiveModels>>[number];

export function routeEnabled(id: string, routes: Awaited<ReturnType<typeof getRoutesSettings>>) {
  return isRoute5Model(id) ? routes.route5Enabled :
    isRoute3Model(id) ? routes.route3Enabled : routes.route2Enabled;
}

// Equal volumes of input and output. Unknown prices must never win as zero.
export function fallbackCost(model: Candidate): number | null {
  const { inputCostPer1M: input, outputCostPer1M: output } = model;
  return input != null && output != null && input >= 0 && output >= 0 && Number.isFinite(input + output)
    ? input + output : null;
}

function rankUniversal(models: Candidate[]) {
  return models.filter(m => m.toolCapable && m.visionCapable && m.providerId !== 'ollama-cloud')
    .sort((a, b) => (fallbackCost(a) ?? Infinity) - (fallbackCost(b) ?? Infinity)
      || (b.capabilityScores?.function_calling ?? 0) - (a.capabilityScores?.function_calling ?? 0)
      || a.id.localeCompare(b.id));
}

// getEnabledModel also returns historical IDs. Only the active deployment
// join enforces catalog, deployment and provider status together.
async function availableModels() {
  const [models, routes] = await Promise.all([getActiveModels(), getRoutesSettings()]);
  const routed = models.filter(m => routeEnabled(m.id, routes));
  return filterAvailableCredentials(routed);
}

export async function filterAvailableCredentials(routed: Candidate[]) {
  const credentials = new Map<string, string>();
  // Resolve once per provider, using the same organization as actual dispatch.
  // Never cache keys or credential contents on a request.
  await Promise.all([...new Set(routed.map(m => m.providerId))].map(async provider => {
    try {
      const ref = await resolveProviderCredentialForRequest(provider);
      if (ref.available) credentials.set(provider, JSON.stringify([provider, ref.credentialId, ref.credentialVersion]));
    } catch {
      console.warn('[LLM-Fallback] Cannot resolve credentials for provider', provider);
    }
  }));
  const context = getRequestContext();
  const tags = context.modelCredentialTags ??= new Map();
  return routed.filter(model => {
    const tag = credentials.get(model.providerId);
    if (!tag) return false;
    tags.set(model.id, tag);
    return isModelHealthy(model.id);
  });
}

async function resolveCandidates(selectedId: string | null) {
  const [settings, available] = await Promise.all([getLlmFallbackSettings(), availableModels()]);
  const selected = available.find(m => m.id === selectedId);
  const ranked = rankUniversal(available.filter(m => m.id !== selectedId));
  const pinned = ranked.find(m => m.id === settings.universalFallback);
  const automatic = ranked.filter(m => m !== pinned && fallbackCost(m) !== null);
  const backups = (pinned ? [pinned, ...automatic] : automatic).map(m => m.id);
  const cap = Number.isInteger(settings.maxRetryAttempts)
    ? Math.min(3, Math.max(1, settings.maxRetryAttempts)) : 2;
  return { selected, backups: [...new Set(backups)], cap };
}

// Delegated callers already spent one attempt, even when health caching is off.
export async function backupsAfterFailure(failedId: string) {
  const { backups, cap } = await resolveCandidates(failedId);
  return backups.slice(0, cap - 1);
}

export async function buildModelsToTry(
  selectedModel: string | null,
  requiresVision: boolean,
  requiresTools: boolean
): Promise<ModelResolution> {
  const { selected, backups, cap } = await resolveCandidates(selectedModel);
  const restricted = selectedModel && unhealthyModels.get(healthScope() + selectedModel)?.reason === 'unavailable_for_this_account';
  const reason = !selected ? (restricted ? 'unavailable_for_this_account' : 'model_unavailable') :
    requiresVision && !selected.visionCapable ? 'vision_required' :
    requiresTools && !selected.toolCapable ? 'tools_required' : undefined;

  if (selected && !reason) return { models: [selected.id, ...backups].slice(0, cap) };
  // A preflight skip did not consume a provider request.
  const models = backups.slice(0, cap);
  const capabilitySwitch = selectedModel && reason && models.length ? {
    originalModel: selectedModel, newModel: models[0], reason, timestamp: new Date(),
  } satisfies ModelSwitchEvent : undefined;
  return { models, capabilitySwitch };
}

// ============ Circuit Breaker Logging ============

/**
 * Log a fallback event with structured output
 */
export function logFallbackEvent(event: {
  originalModel: string;
  newModel: string;
  reason: FallbackReason;
  error?: unknown;
  threadId?: string;
  userId?: string;
  attemptNumber: number;
  totalAttempts: number;
}): void {
  const level =
    event.attemptNumber === event.totalAttempts ? 'ERROR' :
    event.attemptNumber === event.totalAttempts - 1 ? 'WARN' : 'INFO';

  console.log(`[LLM-Fallback] ${level}: Model switch: ${event.originalModel} → ${event.newModel}`);
  console.log(`[LLM-Fallback]   Reason: ${event.reason} | Thread: ${event.threadId || 'N/A'} | Attempt: ${event.attemptNumber}/${event.totalAttempts}`);

  if (event.error) {
    console.log(`[LLM-Fallback]   Error: ${fallbackErrorMessage(event.error)}`);
  }
}

// ============ Execution Wrapper ============

/**
 * Execute an LLM operation with automatic fallback on failure.
 * Used by both streaming and non-streaming routes.
 *
 * @param options.modelsToTry - Ordered list of models to attempt
 * @param options.execute - Function to execute with each model
 * @param options.canFallback - Required for side-effecting callbacks whose errors lack progress flags
 * @param options.onSwitch - Callback when switching models (for streaming notifications)
 * @param options.context - Context for logging (threadId, userId)
 * @returns Result, the model that was used, and any switch events
 */
export async function withModelFallback<T>(options: {
  modelsToTry: string[];
  /** Re-resolve live Chat backups after a slow or failed primary request. */
  refreshBackups?: boolean;
  execute: (model: string) => Promise<T>;
  /** Return false once output is emitted or a tool starts; never replay side effects. */
  canFallback?: () => boolean;
  onSwitch?: (event: ModelSwitchEvent) => void;
  context?: { threadId?: string; userId?: string };
}): Promise<{ result: T; usedModel: string; switches: ModelSwitchEvent[] }> {
  const { execute, onSwitch, context, canFallback } = options;
  // Snapshot candidates: callbacks must not mutate the execution/diagnostic plan.
  const modelsToTry = [...new Set(options.modelsToTry)];
  const switches: ModelSwitchEvent[] = [];
  const attemptedModels: string[] = [];

  // No models available
  if (modelsToTry.length === 0) {
    throw new LlmFallbackError({
      code: 'NO_MODELS_AVAILABLE',
      message: 'No LLM models available. Please contact your administrator to configure a fallback model.',
      recoverable: false,
      attemptedModels,
    });
  }

  let lastError: unknown;

  for (let i = 0; i < modelsToTry.length; i++) {
    const model = modelsToTry[i];
    const t0 = Date.now();

    attemptedModels.push(model);
    try {
      const result = await execute(model);
      // Fire-and-forget latency logging (never blocks response)
      void import('./model-latency-logger').then(({ recordModelLatency }) => {
        recordModelLatency({ modelId: model, latencyMs: Date.now() - t0, success: true });
      }).catch(() => { /* ignore */ });
      return { result, usedModel: model, switches };
    } catch (error) {
      lastError = error;
      const reason = isRecoverableApiError(error);
      const retryAllowed = reason !== null && (canFallback?.() ?? true);

      console.warn('[LLM-Fallback] Model attempt failed', {
        model,
        reason: reason ?? 'nonrecoverable',
        error: fallbackErrorMessage(error),
        attemptedModels: [...attemptedModels],
        retryAllowed,
        ...context,
      });

      // Preserve the exact SDK/local error, including status, code, body, cause,
      // usage and native replay flags. Early termination is NOT exhaustion.
      if (!retryAllowed) throw error;

      // Only availability failures contribute to model health/latency metrics.
      void import('./model-latency-logger').then(({ recordModelLatency }) => {
        recordModelLatency({ modelId: model, latencyMs: Date.now() - t0, success: false, errorType: reason });
      }).catch(() => { /* ignore */ });
      // A diagnostic/config failure must not replace the provider's error.
      await markModelUnhealthy(model, reason).catch(() => {
        console.warn(`[LLM-Fallback] Could not update health for ${model}`);
      });

      if (options.refreshBackups && i < modelsToTry.length - 1) {
        const remaining = modelsToTry.length - i - 1;
        const { backups, cap } = await resolveCandidates(model).catch(() => ({ backups: [] as string[], cap: 0 }));
        const fresh = backups.filter(id => !attemptedModels.includes(id))
          .slice(0, Math.max(0, Math.min(remaining, cap - attemptedModels.length)));
        modelsToTry.splice(i + 1, remaining, ...fresh);
      }
      if (i < modelsToTry.length - 1) {
        const switchEvent: ModelSwitchEvent = {
          originalModel: model,
          newModel: modelsToTry[i + 1],
          reason,
          timestamp: new Date(),
        };
        onSwitch?.(switchEvent);
        switches.push(switchEvent);
        logFallbackEvent({ ...switchEvent, error, ...context,
          attemptNumber: i + 1, totalAttempts: modelsToTry.length });
      }
    }
  }

  // All models exhausted
  throw new LlmFallbackError({
    code: 'ALL_MODELS_FAILED',
    message: 'All available LLM models failed. Please try again later.',
    recoverable: true,
    attemptedModels,
    originalError: lastError,
  });
}

// ============ Utility Functions ============

/**
 * Get all models that are eligible as universal fallback (have both vision + tools)
 */
export async function getEligibleFallbackModels() {
  return rankUniversal(await availableModels());
}

export async function isEligibleFallbackModel(modelId: string): Promise<boolean> {
  return (await getEligibleFallbackModels()).some(m => m.id === modelId);
}
