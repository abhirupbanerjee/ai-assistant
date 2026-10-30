import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types';
import type { VectorStoreClient } from '../../vector-store/types';

export const LEGACY_MEMORY_SQL_MIGRATION = '2026-10-30_legacy-memory-sql-cleanup-v1';
export const LEGACY_MEMORY_VECTOR_MIGRATION = '2026-10-30_legacy-memory-vector-cleanup-v1';
export const OUTPUT_FORMAT_MIGRATION = '2026-10-30_output-formats-preserve-zip-audio-v1';

export const OUTPUT_FILE_TYPES = {
  thread_outputs: ['image', 'pdf', 'docx', 'xlsx', 'pptx', 'md', 'mp3', 'wav', 'html', 'zip'],
  workspace_outputs: ['pdf', 'docx', 'image', 'chart', 'md', 'xlsx', 'pptx', 'mp3', 'wav', 'html', 'zip'],
} as const;

/** The version check must occur AFTER acquiring the lock, in the same transaction. */
export async function runVersionedMigration(
  database: Kysely<DB>,
  id: string,
  apply: (trx: Kysely<DB>) => Promise<void>,
): Promise<boolean> {
  return database.transaction().execute(async trx => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${id}))`.execute(trx);
    const existing = await sql<{ id: string }>`SELECT id FROM _migrations WHERE id = ${id}`.execute(trx);
    if (existing.rows.length > 0) return false;

    console.log(`[Kysely] Applying migration "${id}"...`);
    await apply(trx);
    await sql`INSERT INTO _migrations (id) VALUES (${id})`.execute(trx);
    return true;
  }).then(applied => {
    if (applied) console.log(`[Kysely] Migration "${id}" applied`);
    return applied;
  });
}

/** Only the obsolete store is reset; replacement preference/category tables are never dropped. */
export async function migrateLegacyMemorySql(database: Kysely<DB>): Promise<boolean> {
  return runVersionedMigration(database, LEGACY_MEMORY_SQL_MIGRATION, async trx => {
    await sql`DROP TABLE IF EXISTS user_memories CASCADE`.execute(trx);
  });
}

/** Separate marker: an unavailable vector store must not block SQL or lose its retry. */
export async function migrateLegacyMemoryVectors(
  database: Kysely<DB>,
  store: Pick<VectorStoreClient, 'healthCheck' | 'collectionExists' | 'deleteCollection'>,
): Promise<boolean> {
  return runVersionedMigration(database, LEGACY_MEMORY_VECTOR_MIGRATION, async () => {
    if (!(await store.healthCheck())) throw new Error('Legacy vector cleanup deferred: Qdrant is unavailable');
    if (await store.collectionExists('user_memories')) {
      await store.deleteCollection('user_memories');
      // The legacy vector API swallows deletion failures. Never record success
      // until absence is confirmed; exceptions roll back only this marker.
      if (await store.collectionExists('user_memories')) {
        throw new Error('Legacy vector cleanup deferred: user_memories still exists');
      }
    }
  });
}

/** Replace all older format upgrades, atomically, without normalizing valid types to md. */
export async function migrateOutputFileTypes(database: Kysely<DB>): Promise<boolean> {
  return runVersionedMigration(database, OUTPUT_FORMAT_MIGRATION, async trx => {
    for (const table of ['thread_outputs', 'workspace_outputs'] as const) {
      const constraint = `${table}_file_type_check`;
      await sql`ALTER TABLE ${sql.table(table)} DROP CONSTRAINT IF EXISTS ${sql.id(constraint)}`.execute(trx);
      // Repair both the old HTML workaround and ZIP rows downgraded by a prior boot.
      // Change metadata only; artifact bytes and paths are untouched.
      await sql`UPDATE ${sql.table(table)} SET file_type = 'zip'
        WHERE file_type IN ('html', 'md') AND filename ILIKE '%.zip'`.execute(trx);
      const allowed = sql.raw(OUTPUT_FILE_TYPES[table].map(type => `'${type}'`).join(', '));
      await sql`ALTER TABLE ${sql.table(table)} ADD CONSTRAINT ${sql.id(constraint)}
        CHECK (file_type IN (${allowed}))`.execute(trx);
    }
  });
}
