import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';

export const PROVIDER_BINDINGS_POLICY_MIGRATION_ID = '2026-10-25-provider-bindings-policy-v1';
export const PROVIDER_BINDINGS_POLICY_DDL = `
ALTER TABLE thread_source_policies ADD COLUMN IF NOT EXISTS provider_bindings TEXT NOT NULL DEFAULT '{}';`;
export async function migrateProviderBindingsPolicy(db: Kysely<DB>) {
  await db.transaction().execute(async trx => {
    await sql`SELECT pg_advisory_xact_lock(1729042511)`.execute(trx);
    const applied = await sql<{ id: string }>`SELECT id FROM _migrations WHERE id = ${PROVIDER_BINDINGS_POLICY_MIGRATION_ID}`.execute(trx);
    if (applied.rows.length) return;
    await sql.raw(PROVIDER_BINDINGS_POLICY_DDL).execute(trx);
    await sql`INSERT INTO _migrations(id) VALUES (${PROVIDER_BINDINGS_POLICY_MIGRATION_ID})`.execute(trx);
  });
}
