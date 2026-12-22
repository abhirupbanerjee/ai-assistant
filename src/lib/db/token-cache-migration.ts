import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';

export async function migrateTokenCache(db: Kysely<DB>) {
  // No backfill. A missing counter on an older row is not a zero.
  await sql`ALTER TABLE token_usage_log
    ADD COLUMN IF NOT EXISTS cache_read_tokens INTEGER,
    ADD COLUMN IF NOT EXISTS cache_write_tokens INTEGER,
    ADD COLUMN IF NOT EXISTS cache_write_1h_tokens INTEGER,
    ADD COLUMN IF NOT EXISTS cache_savings_usd NUMERIC(24,14),
    ADD COLUMN IF NOT EXISTS cost_usd NUMERIC(24,14),
    ADD COLUMN IF NOT EXISTS cost_incomplete BOOLEAN`.execute(db);
}
