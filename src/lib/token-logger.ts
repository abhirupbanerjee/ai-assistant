/**
 * Token Usage Logger
 *
 * Fire-and-forget wrapper for logging LLM token usage.
 * Never blocks callers — errors are caught and logged silently.
 */

import { providerUsage, cacheSavingsTokens } from './provider-usage';
import { logTokenUsage } from './db/compat/token-usage';
import { getRequestContext } from './request-context';

export type UsageCategory = 'chat' | 'autonomous' | 'embeddings' | 'workspace';

export interface TokenUsageContext {
  userId?: number | null;
  category: UsageCategory;
  model: string;
  totalTokens?: number;
  /** Provider-native usage only. Never persisted verbatim. */
  usage?: unknown;
  inputTokens?: number;
  outputTokens?: number;
  /**
   * Tenant organization that owns this usage row (AI & API Setup Redesign,
   * Decision 9). Absent → the request context org, else null (unattributed).
   */
  organizationId?: number | null;
  /**
   * Vault credential that served the request (BYOK cost attribution). Absent →
   * null (platform/legacy/unattributed). Never a raw key.
   */
  credentialId?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Record token usage — fire-and-forget, adds zero latency to LLM call paths.
 *
 * `organization_id` and `credential_id` are stamped so usage is attributable to
 * a tenant and, for BYOK, to the exact vault credential (plan §9). The request
 * context is read synchronously (before the fire-and-forget promise) so the
 * AsyncLocalStorage value is still valid.
 */
export function recordTokenUsage(ctx: TokenUsageContext): void {
  const counts = providerUsage(ctx.usage, ctx.totalTokens);
  const total = ctx.totalTokens || counts.total;
  if (!total || total <= 0) return;
  const reconciled = counts.total === total && counts.reconciled;
  const savings = reconciled ? cacheSavingsTokens(ctx.model, counts) : null;

  const { organizationId: requestOrgId, specialist } = getRequestContext();

  // Success and billed-but-incomplete attempts both pass through this boundary once.
  if (specialist) specialist.used += total;

  logTokenUsage({
    user_id: ctx.userId ?? specialist?.user ?? null,
    category: ctx.category,
    model: ctx.model,
    total_tokens: total,
    input_tokens: ctx.inputTokens ?? counts.input,
    output_tokens: ctx.outputTokens ?? counts.output,
    cache_read_tokens: counts.cachedInput,
    cache_write_tokens: counts.writtenInput,
    cache_write_1h_tokens: counts.hour,
    metadata_json: specialist ? JSON.stringify({...ctx.metadata, registryRun: specialist.runId, registryStep:specialist.step}) : ctx.metadata ? JSON.stringify(ctx.metadata) : null,
    organization_id: ctx.organizationId !== undefined
      ? ctx.organizationId
      : (requestOrgId ?? null),
    credential_id: ctx.credentialId ?? null,
  }, savings).catch((err) => {
    console.error('[TokenLogger] Failed to log usage:', err);
  });
}
