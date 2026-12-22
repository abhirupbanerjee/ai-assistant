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
import { sql } from 'kysely';
import type { Insertable } from 'kysely';
import type { DB } from '../db-types';

type NewTokenUsageLog = Insertable<DB['token_usage_log']>;

// ============ Types ============

export interface CacheTotals {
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

// Use the captured price for new rows. Only legacy rows use the old approximation.
const ROW_COST = sql<number>`CASE
  WHEN t.cost_incomplete IS NOT NULL THEN t.cost_usd
  WHEN t.input_tokens > 0 OR t.output_tokens > 0 THEN
    (coalesce(t.input_tokens,0) * m.input_cost_per_1m + coalesce(t.output_tokens,0) * m.output_cost_per_1m) / 1000000.0
  ELSE t.total_tokens * m.input_cost_per_1m / 1000000.0 END`;
const COST_SQL = sql<number>`COALESCE(SUM(${ROW_COST}), 0)`;
const CATEGORY_COST_SQL = (category: string) =>
  sql<number>`COALESCE(SUM(${ROW_COST}) FILTER (WHERE t.category = ${category}), 0)`;

const cacheColumns = [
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
  const model = entry.model;
  const bare = model.replace(/^(anthropic|openai)\//, '');
  const alias = bare !== model ? bare : bare.startsWith('claude-') ? 'anthropic/' + bare :
    bare.startsWith('gpt-') ? 'openai/' + bare : bare;
  const source = process.env.MODEL_CATALOG_READS !== 'off' && entry.category !== 'embeddings'
    ? sql`model_catalog` : sql`enabled_models`;
  const { rows: [price] } = await sql<{input_cost_per_1m: string | null; output_cost_per_1m: string | null}>`
    SELECT input_cost_per_1m, output_cost_per_1m FROM ${source}
    WHERE id IN (${model}, ${alias}) ORDER BY (id = ${model}) DESC LIMIT 1`.execute(db);
  const input = entry.input_tokens;
  const output = entry.output_tokens;
  const split = input != null && output != null && input + output === entry.total_tokens;
  const priced = price?.input_cost_per_1m != null && (!output || price.output_cost_per_1m != null);
  const base = !priced ? null : split
    ? (input * Number(price.input_cost_per_1m) + output * Number(price.output_cost_per_1m)) / 1e6
    : entry.total_tokens * Number(price.input_cost_per_1m) / 1e6;
  const savings = priced && split && savingsTokens != null
    ? savingsTokens * Number(price.input_cost_per_1m) / 1e6 : null;
  const missingCache = savings === null && (entry.cache_read_tokens || entry.cache_write_tokens ||
    /^(?:claude-|gpt-(?:6|5\.[6-9]))/.test(bare));
  await db.insertInto('token_usage_log').values({
    ...entry, cache_savings_usd: savings,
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

  const [totalResult, byCategory, byUser, byModel, daily, modelsWithoutCost] = await Promise.all([
    getTotals(filters, days),
    getByCategory(filters, days),
    getByUser(filters, days),
    getByModel(filters, days),
    getDaily(filters, days),
    getModelsWithoutCost(filters, days),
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
    modelsWithoutCost,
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

async function getByModel(
  filters: TokenUsageFilters,
  days: number
): Promise<TokenUsageByModel[]> {
  const db = await getDb();

  let query = db
    .selectFrom('token_usage_log as t')
    .leftJoin('enabled_models as m', 'm.id', 't.model')
    .select([
      't.model',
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
    .groupBy('t.model')
    .orderBy(sql`SUM(t.total_tokens)`, 'desc')
    .execute();

  return rows.map((r) => ({
    ...cacheTotals(r),
    model: r.model,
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
      sql<string>`DATE(t.created_at)`.as('date'),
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
    .groupBy(sql`DATE(t.created_at)`)
    .orderBy(sql`DATE(t.created_at)`, 'asc')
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

async function getModelsWithoutCost(
  filters: TokenUsageFilters,
  days: number
): Promise<string[]> {
  const db = await getDb();

  let query = db
    .selectFrom('token_usage_log as t')
    .leftJoin('enabled_models as m', 'm.id', 't.model')
    .select('t.model')
    .distinct()
    .where('t.created_at', '>=', sql<string>`NOW() - MAKE_INTERVAL(days => ${days})`)
    .where(sql<boolean>`((t.cost_incomplete IS NOT NULL AND t.cost_usd IS NULL)
      OR (t.cost_incomplete IS NULL AND (m.input_cost_per_1m IS NULL OR m.output_cost_per_1m IS NULL)))`);

  if (filters.category) {
    query = query.where('t.category', '=', filters.category as any);
  }
  if (filters.userId) {
    query = query.where('t.user_id', '=', filters.userId);
  }
  if (filters.model) {
    query = query.where('t.model', '=', filters.model as any);
  }

  const rows = await query.execute();
  return rows.map((r) => r.model);
}
