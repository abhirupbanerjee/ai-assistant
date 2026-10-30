import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';

export const STRICT_SOURCE_RETRY_MIGRATION_ID = '2026-10-26-strict-source-retry-v1';
// Nullable for historical attempts: those must never be inferred to match a new request.
export const STRICT_SOURCE_RETRY_DDL = `
ALTER TABLE chat_source_turns ADD COLUMN IF NOT EXISTS request_digest TEXT;
ALTER TABLE chat_source_turns ADD COLUMN IF NOT EXISTS output_checkpoint TEXT;`;

export async function migrateStrictSourceRetry(db: Kysely<DB>) {
  await db.transaction().execute(async trx => {
    await sql`SELECT pg_advisory_xact_lock(1729042511)`.execute(trx);
    const applied = await sql<{ id: string }>`SELECT id FROM _migrations WHERE id = ${STRICT_SOURCE_RETRY_MIGRATION_ID}`.execute(trx);
    if (applied.rows.length) return;
    await sql.raw(STRICT_SOURCE_RETRY_DDL).execute(trx);
    await sql`INSERT INTO _migrations(id) VALUES (${STRICT_SOURCE_RETRY_MIGRATION_ID})`.execute(trx);
  });
}
