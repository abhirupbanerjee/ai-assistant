import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';
export const KNOWLEDGE_READ_MIGRATION_ID = '2026-10-25-knowledge-read-v2';
export const KNOWLEDGE_READ_DDL = `
CREATE TABLE IF NOT EXISTS thread_source_policies (
  thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  owner_id INTEGER NOT NULL REFERENCES users(id), organization_id INTEGER NOT NULL REFERENCES organizations(id),
  revision INTEGER NOT NULL CHECK (revision > 0), policy TEXT NOT NULL,
  binding_id TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (binding_id, owner_id, organization_id) REFERENCES knowledge_bindings(id, owner_id, organization_id)
);`;
export async function migrateKnowledgeReads(db: Kysely<DB>) {
  await db.transaction().execute(async trx => {
    await sql`SELECT pg_advisory_xact_lock(1729042511)`.execute(trx);
    const applied = await sql<{ id: string }>`SELECT id FROM _migrations WHERE id = ${KNOWLEDGE_READ_MIGRATION_ID}`.execute(trx);
    if (applied.rows.length) return;
    await sql.raw(KNOWLEDGE_READ_DDL).execute(trx);
    await sql`INSERT INTO _migrations(id) VALUES (${KNOWLEDGE_READ_MIGRATION_ID})`.execute(trx);
  });
}
