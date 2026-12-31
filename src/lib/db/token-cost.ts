import { sql } from 'kysely';

// Use the captured price for new rows. Only legacy rows use the old approximation.
export const ROW_COST = sql<number | null>`CASE
  WHEN t.cost_incomplete IS NOT NULL THEN t.cost_usd
  WHEN t.input_tokens > 0 OR t.output_tokens > 0 THEN
    (coalesce(t.input_tokens,0) * m.input_cost_per_1m + CASE WHEN t.output_tokens > 0 THEN t.output_tokens * m.output_cost_per_1m ELSE 0 END) / 1000000.0
  ELSE t.total_tokens * m.input_cost_per_1m / 1000000.0 END`;
export const COST_SQL = sql<number>`COALESCE(SUM(${ROW_COST}), 0)`;
