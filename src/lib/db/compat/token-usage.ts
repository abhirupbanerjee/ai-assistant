/**
 * Token Usage Log Database Operations
 *
 * Stores and retrieves LLM token usage for the admin dashboard.
 * Uses Kysely query builder for PostgreSQL.
 *
 * IMPORTANT: Types are derived from DB['token_usage_log'] rather than
 * importing named exports (e.g. NewTokenUsageLog) because `npm run db:types`
 * regenerates db-types.ts from scratch via kysely-codegen, which wipes
 * convenience aliases.  Using indexed access on DB is immune to regeneration.
 */

import { getDb } from '../kysely';
import { fireworksRates } from '../../fireworks-models';
import { COST_SQL, ROW_COST } from '../token-cost';
import { sql } from 'kysely';
import type { Insertable } from 'kysely';
import type { DB } from '../db-types';

type NewTokenUsageLog = Insertable<DB['token_usage_log']>;

// ============ Types ============

export interface CacheTotals {
  input_tokens: number | null;
  output_tokens: number | null;
  priced_calls: number;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  cache_savings_usd: number | null;
  cache_baseline_usd: number | null;
  cache_priced_calls: number;
  incomplete_calls: number;
}

export interface TokenUsageCategory extends CacheTotals {
  category: string;
  total_tokens: number;
  call_count: number;
  total_cost: number;
}

export interface TokenUsageByUser extends CacheTotals {
  user_id: number;
  user_email: string;
  user_name: string | null;
  total_tokens: number;
  call_count: number;
  total_cost: number;
}

export interface TokenUsageByModel extends CacheTotals {
  provider_id: string;
  model: string;
  total_tokens: number;
  call_count: number;
  total_cost: number;
}

export interface DailyTokenUsage extends CacheTotals {
  date: string;
  total_cost: number;
  total_tokens: number;
  call_count: number;
  chat_tokens: number;
  autonomous_tokens: number;
  embeddings_tokens: number;
  workspace_tokens: number;
  chat_cost: number;
  autonomous_cost: number;
  embeddings_cost: number;
  workspace_cost: number;
}

export interface TokenUsageSummary extends CacheTotals {
  total_tokens: number;
  total_calls: number;
  total_cost: number;
  byCategory: TokenUsageCategory[];
  byUser: TokenUsageByUser[];
  byModel: TokenUsageByModel[];
  daily: DailyTokenUsage[];
  modelsWithoutCost: string[];
}

export interface TokenUsageFilters {
  category?: string;
  userId?: number;
  model?: string;
  days?: number;
}

// ============ Cost SQL Helpers ============

const CATEGORY_COST_SQL = (category: string) =>
  sql<number>`COALESCE(SUM(${ROW_COST}) FILTER (WHERE t.category = ${category}), 0)`;

const cacheColumns = [
  sql<number | null>`SUM(t.input_tokens) FILTER (WHERE t.input_tokens + t.output_tokens = t.total_tokens)`.as('input_tokens'),
  sql<number | null>`SUM(t.output_tokens) FILTER (WHERE t.input_tokens + t.output_tokens = t.total_tokens)`.as('output_tokens'),
  sql<number>`COUNT(${ROW_COST})`.as('priced_calls'),
  sql<number | null>`SUM(t.cache_read_tokens)`.as('cache_read_tokens'),
  sql<number | null>`SUM(t.cache_write_tokens)`.as('cache_write_tokens'),
  sql<number | null>`SUM(t.cache_savings_usd)`.as('cache_savings_usd'),
  sql<number | null>`SUM(t.cost_usd + t.cache_savings_usd)`.as('cache_baseline_usd'),
  sql<number>`COUNT(t.cache_savings_usd)`.as('cache_priced_calls'),
  sql<number>`COUNT(*) FILTER (WHERE t.cost_incomplete IS DISTINCT FROM false)`.as('incomplete_calls'),
];

function cacheTotals(row?: CacheTotals): CacheTotals {
  const numberOrNull = (value?: number | null) => value == null ? null : Number(value);
  return {
    input_tokens: numberOrNull(row?.input_tokens),
    output_tokens: numberOrNull(row?.output_tokens),
    priced_calls: Number(row?.priced_calls ?? 0),
    cache_read_tokens: numberOrNull(row?.cache_read_tokens),
    cache_write_tokens: numberOrNull(row?.cache_write_tokens),
    cache_savings_usd: numberOrNull(row?.cache_savings_usd),
    cache_baseline_usd: numberOrNull(row?.cache_baseline_usd),
    cache_priced_calls: Number(row?.cache_priced_calls ?? 0),
    incomplete_calls: Number(row?.incomplete_calls ?? 0),
  };
}

// Snapshot the active price at ingestion. Preserve counters even without rates.
export async function logTokenUsage(entry: NewTokenUsageLog, savingsTokens: number | null = null): Promise<void> {
  const db = await getDb();
  const model = entry.model.replace(/^accounts\/fireworks\/models\//, 'fireworks/');
  const bare = model.replace(/^(anthropic|openai)\//, '');
  const alias = bare !== model ? bare : bare.startsWith('claude-') ? 'anthropic/' + bare :
    bare.startsWith('gpt-') ? 'openai/' + bare : bare;
  const source = process.env.MODEL_CATALOG_READS !== 'off' && entry.category !== 'embeddings'
    ? sql`model_catalog` : sql`enabled_models`;
  const { rows: [stored] } = await sql<{input_cost_per_1m: string | null; output_cost_per_1m: string | null}>`
    SELECT input_cost_per_1m, output_cost_per_1m FROM ${source}
    WHERE id IN (${model}, ${alias}) ORDER BY (id = ${model}) DESC LIMIT 1`.execute(db);
  const rates = fireworksRates(model);
  // The embedding model need not be in the chat catalog. Prefer configured rates.
  const embeddingRate = entry.category === 'embeddings' && bare === 'text-embedding-3-large' ? 0.13 : null;
  const price = {
    input_cost_per_1m: stored?.input_cost_per_1m ?? rates?.inputCostPer1M ?? embeddingRate,
    output_cost_per_1m: stored?.output_cost_per_1m ?? rates?.outputCostPer1M,
  };
  const input = entry.input_tokens;
  const output = entry.output_tokens;
  const split = input != null && output != null && input + output === entry.total_tokens;
  const priced = price?.input_cost_per_1m != null && (!output || price.output_cost_per_1m != null);
  const base = !priced ? null : split
    ? (input * Number(price.input_cost_per_1m) + output * Number(price.output_cost_per_1m ?? 0)) / 1e6
    : entry.total_tokens * Number(price.input_cost_per_1m) / 1e6;
  // Standard Fireworks prompt caching has a read discount and no write premium.
  // Do not apply standard discounts to a negotiated or manually adjusted input rate.
  const read = entry.cache_read_tokens;
  if (rates && split && Number(price.input_cost_per_1m) === rates.inputCostPer1M &&
      read != null && read >= 0 && read <= input && !entry.cache_write_tokens) {
    savingsTokens = read * (1 - rates.cachedInputCostPer1M / rates.inputCostPer1M);
  }
  const savings = priced && split && savingsTokens != null
    ? savingsTokens * Number(price.input_cost_per_1m) / 1e6 : null;
  const missingCache = savings === null && (entry.cache_read_tokens || entry.cache_write_tokens ||
    /^(?:claude-|gpt-(?:6|5\.[6-9]))/.test(bare));
  await db.insertInto('token_usage_log').values({
    ...entry, model, cache_savings_usd: savings,
    cost_usd: base === null ? null : base - (savings ?? 0),
    cost_incomplete: !split || !priced || !!missingCache,
  }).execute();
}

// ============ Read - Dashboard ============

/** Get full dashboard summary with filters */
export async function getTokenUsageSummary(
  filters: TokenUsageFilters = {}
): Promise<TokenUsageSummary> {
  const days = filters.days || 7;

  const [totalResult, byCategory, byUser, byModel, daily] = await Promise.all([
    getTotals(filters, days),
    getByCategory(filters, days),
    getByUser(filters, days),
    getByModel(filters, days),
    getDaily(filters, days),
  ]);

  return {
    ...cacheTotals(totalResult),
    total_tokens: totalResult.total_tokens,
    total_calls: totalResult.total_calls,
    total_cost: totalResult.total_cost,
    byCategory,
    byUser,
    byModel,
    daily,
    modelsWithoutCost: byModel.filter(m => m.priced_calls < m.call_count).map(m => m.model),
  };
}

/** Get distinct models and users for filter dropdowns */
export async function getFilterOptions(): Promise<{
  categories: string[];
  models: string[];
  users: { id: number; email: string; name: string | null }[];
}> {
  const db = await getDb();

  const [models, users] = await Promise.all([
    sql<{ model: string }>`
      SELECT DISTINCT model FROM token_usage_log ORDER BY model
    `.execute(db),
    sql<{ id: number; email: string; name: string | null }>`
      SELECT DISTINCT u.id, u.email, u.name
      FROM token_usage_log t
      INNER JOIN users u ON u.id = t.user_id
      ORDER BY u.email
    `.execute(db),
  ]);

  return {
    categories: ['chat', 'autonomous', 'embeddings', 'workspace'],
    models: models.rows.map((m) => m.model),
    users: models.rows.length >= 0 ? users.rows.map((u) => ({ id: u.id, email: u.email, name: u.name })) : [],
  };
}

// ============ Internal Helpers ============

async function getTotals(
  filters: TokenUsageFilters,
  days: number
): Promise<CacheTotals & { total_tokens: number; total_calls: number; total_cost: number }> {
  const db = await getDb();

  let query = db
    .selectFrom('token_usage_log as t')
    .leftJoin('enabled_models as m', 'm.id', 't.model')
    .select([
      sql<number>`COALESCE(SUM(t.total_tokens), 0)`.as('total_tokens'),
      db.fn.countAll().as('total_calls'),
      COST_SQL.as('total_cost'), ...cacheColumns,
    ])
    .where('t.created_at', '>=', sql<string>`NOW() - MAKE_INTERVAL(days => ${days})`);

  if (filters.category) {
    query = query.where('t.category', '=', filters.category as any);
  }
  if (filters.userId) {
    query = query.where('t.user_id', '=', filters.userId);
  }
  if (filters.model) {
    query = query.where('t.model', '=', filters.model as any);
  }

  const row = await query.executeTakeFirst();

  return {
    ...cacheTotals(row),
    total_tokens: Number(row?.total_tokens ?? 0),
    total_calls: Number(row?.total_calls ?? 0),
    total_cost: Number(row?.total_cost ?? 0),
  };
}

async function getByCategory(
  filters: TokenUsageFilters,
  days: number
): Promise<TokenUsageCategory[]> {
  const db = await getDb();

  let query = db
    .selectFrom('token_usage_log as t')
    .leftJoin('enabled_models as m', 'm.id', 't.model')
    .select([
      't.category',
      sql<number>`COALESCE(SUM(t.total_tokens), 0)`.as('total_tokens'),
      db.fn.countAll().as('call_count'),
      COST_SQL.as('total_cost'), ...cacheColumns,
    ])
    .where('t.created_at', '>=', sql<string>`NOW() - MAKE_INTERVAL(days => ${days})`);

  if (filters.category) {
    query = query.where('t.category', '=', filters.category as any);
  }
  if (filters.userId) {
    query = query.where('t.user_id', '=', filters.userId);
  }
  if (filters.model) {
    query = query.where('t.model', '=', filters.model as any);
  }

  const rows = await query
    .groupBy('t.category')
    .orderBy(sql`SUM(t.total_tokens)`, 'desc')
    .execute();

  return rows.map((r) => ({
    ...cacheTotals(r),
    category: r.category,
    total_tokens: Number(r.total_tokens),
    call_count: Number(r.call_count),
    total_cost: Number(r.total_cost),
  }));
}

async function getByUser(
  filters: TokenUsageFilters,
  days: number
): Promise<TokenUsageByUser[]> {
  const db = await getDb();

  let query = db
    .selectFrom('token_usage_log as t')
    .innerJoin('users as u', 'u.id', 't.user_id')
    .leftJoin('enabled_models as m', 'm.id', 't.model')
    .select([
      'u.id as user_id',
      'u.email as user_email',
      'u.name as user_name',
      sql<number>`COALESCE(SUM(t.total_tokens), 0)`.as('total_tokens'),
      db.fn.countAll().as('call_count'),
      COST_SQL.as('total_cost'), ...cacheColumns,
    ])
    .where('t.created_at', '>=', sql<string>`NOW() - MAKE_INTERVAL(days => ${days})`);

  if (filters.category) {
    query = query.where('t.category', '=', filters.category as any);
  }
  if (filters.userId) {
    query = query.where('t.user_id', '=', filters.userId);
  }
  if (filters.model) {
    query = query.where('t.model', '=', filters.model as any);
  }

  const rows = await query
    .groupBy(['u.id', 'u.email', 'u.name'])
    .orderBy(sql`SUM(t.total_tokens)`, 'desc')
    .limit(20)
    .execute();

  return rows.map((r) => ({
    ...cacheTotals(r),
    user_id: r.user_id,
    user_email: r.user_email,
    user_name: r.user_name,
    total_tokens: Number(r.total_tokens),
    call_count: Number(r.call_count),
    total_cost: Number(r.total_cost),
  }));
}

// Older rows may use transport names or refer to a model no longer in the catalog.
// Do not default an unknown model to OpenAI.
function inferUsageProvider(model: string): string {
  if (/^(accounts\/fireworks\/models\/|fireworks_ai\/)/.test(model)) return 'fireworks';
  if (/^ollama-cloud\/|-cloud$|:cloud/.test(model)) return 'ollama-cloud';
  if (/^(claude-|anthropic\/)/.test(model)) return 'anthropic';
  if (/^(gpt-|o[134](?:-|$)|text-embedding-|openai\/)/.test(model)) return 'openai';
  if (/^(codestral|pixtral|mistral)[/-]/.test(model)) return 'mistral';
  return model.match(/^(gemini|fireworks|deepseek|moonshot|ollama)[/-]/)?.[1] ?? 'unassigned';
}

export function getMonthUsageByModel(now: Date) {
  return getByModel({}, new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)));
}

async function getByModel(
  filters: TokenUsageFilters,
  days: number | Date
): Promise<TokenUsageByModel[]> {
  const db = await getDb();

  let query = db
    .selectFrom('token_usage_log as t')
    .leftJoin('enabled_models as m', 'm.id', 't.model')
    .leftJoin('model_catalog as mc', 'mc.id', 't.model')
    .select([
      't.model',
      sql<string | null>`COALESCE(mc.provider_id, m.provider_id)`.as('provider_id'),
      sql<number>`COALESCE(SUM(t.total_tokens), 0)`.as('total_tokens'),
      db.fn.countAll().as('call_count'),
      COST_SQL.as('total_cost'), ...cacheColumns,
    ])
    .where('t.created_at', '>=', days instanceof Date ? days.toISOString() : sql<string>`NOW() - MAKE_INTERVAL(days => ${days})`);

  if (filters.category) {
    query = query.where('t.category', '=', filters.category as any);
  }
  if (filters.userId) {
    query = query.where('t.user_id', '=', filters.userId);
  }
  if (filters.model) {
    query = query.where('t.model', '=', filters.model as any);
  }

  const rows = await query
    .groupBy(['t.model', 'mc.provider_id', 'm.provider_id'])
    .orderBy(sql`SUM(t.total_tokens)`, 'desc')
    .execute();

  return rows.map((r) => ({
    ...cacheTotals(r),
    model: r.model,
    provider_id: r.provider_id ?? inferUsageProvider(r.model),
    total_tokens: Number(r.total_tokens),
    call_count: Number(r.call_count),
    total_cost: Number(r.total_cost),
  }));
}

async function getDaily(
  filters: TokenUsageFilters,
  days: number
): Promise<DailyTokenUsage[]> {
  const db = await getDb();

  let query = db
    .selectFrom('token_usage_log as t')
    .leftJoin('enabled_models as m', 'm.id', 't.model')
    .select([
      sql<string>`DATE(t.created_at AT TIME ZONE 'UTC')::text`.as('date'),
      COST_SQL.as('total_cost'), ...cacheColumns,
      sql<number>`COALESCE(SUM(t.total_tokens), 0)`.as('total_tokens'),
      db.fn.countAll().as('call_count'),
      sql<number>`COALESCE(SUM(CASE WHEN t.category = 'chat' THEN t.total_tokens ELSE 0 END), 0)`.as('chat_tokens'),
      sql<number>`COALESCE(SUM(CASE WHEN t.category = 'autonomous' THEN t.total_tokens ELSE 0 END), 0)`.as('autonomous_tokens'),
      sql<number>`COALESCE(SUM(CASE WHEN t.category = 'embeddings' THEN t.total_tokens ELSE 0 END), 0)`.as('embeddings_tokens'),
      sql<number>`COALESCE(SUM(CASE WHEN t.category = 'workspace' THEN t.total_tokens ELSE 0 END), 0)`.as('workspace_tokens'),
      CATEGORY_COST_SQL('chat').as('chat_cost'),
      CATEGORY_COST_SQL('autonomous').as('autonomous_cost'),
      CATEGORY_COST_SQL('embeddings').as('embeddings_cost'),
      CATEGORY_COST_SQL('workspace').as('workspace_cost'),
    ])
    .where('t.created_at', '>=', sql<string>`NOW() - MAKE_INTERVAL(days => ${days})`);

  if (filters.category) {
    query = query.where('t.category', '=', filters.category as any);
  }
  if (filters.userId) {
    query = query.where('t.user_id', '=', filters.userId);
  }
  if (filters.model) {
    query = query.where('t.model', '=', filters.model as any);
  }

  const rows = await query
    .groupBy(sql`DATE(t.created_at AT TIME ZONE 'UTC')`)
    .orderBy(sql`DATE(t.created_at AT TIME ZONE 'UTC')`, 'asc')
    .execute();

  return rows.map((r) => ({
    ...cacheTotals(r),
    date: String(r.date),
    total_cost: Number(r.total_cost),
    total_tokens: Number(r.total_tokens),
    call_count: Number(r.call_count),
    chat_tokens: Number(r.chat_tokens),
    autonomous_tokens: Number(r.autonomous_tokens),
    embeddings_tokens: Number(r.embeddings_tokens),
    workspace_tokens: Number(r.workspace_tokens),
    chat_cost: Number(r.chat_cost),
    autonomous_cost: Number(r.autonomous_cost),
    embeddings_cost: Number(r.embeddings_cost),
    workspace_cost: Number(r.workspace_cost),
  }));
}
