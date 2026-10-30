import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';

export const STRICT_SOURCE_READS_MIGRATION_ID = '2026-10-25-strict-source-reads-v1';
export const STRICT_SOURCE_READS_DDL = `
CREATE TABLE IF NOT EXISTS strict_source_read_runs (
  id TEXT PRIMARY KEY, turn_id TEXT NOT NULL,
  owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  submission_id TEXT NOT NULL, contract TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created','active','succeeded','failed','canceled')),
  checkpoint TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (turn_id, owner_id, organization_id),
  UNIQUE (owner_id, organization_id, submission_id),
  FOREIGN KEY (turn_id, owner_id, organization_id) REFERENCES chat_source_turns(id, owner_id, organization_id) ON DELETE CASCADE
);`;

export async function migrateStrictSourceReads(db: Kysely<DB>) {
  await db.transaction().execute(async trx => {
    await sql`SELECT pg_advisory_xact_lock(1729042511)`.execute(trx);
    const applied = await sql<{ id: string }>`SELECT id FROM _migrations WHERE id = ${STRICT_SOURCE_READS_MIGRATION_ID}`.execute(trx);
    if (applied.rows.length) return;
    await sql.raw(STRICT_SOURCE_READS_DDL).execute(trx);
    await sql`INSERT INTO _migrations(id) VALUES (${STRICT_SOURCE_READS_MIGRATION_ID})`.execute(trx);
  });
}
