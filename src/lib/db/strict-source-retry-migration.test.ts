import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { Pool } from 'pg';
import type { DB } from './db-types';
import { STRICT_SOURCE_RETRY_DDL, STRICT_SOURCE_RETRY_MIGRATION_ID, migrateStrictSourceRetry } from './strict-source-retry-migration';
import { checkStrictTurnReplay } from './compat/knowledge-read';

test('retry migration is additive, nullable for historical turns and exactly mirrored by fresh schema/types', async () => {
  const schema = await readFile('src/lib/db/schema/postgres.sql', 'utf8');
  assert(schema.includes(STRICT_SOURCE_RETRY_DDL));
  assert.equal((STRICT_SOURCE_RETRY_DDL.match(/ADD COLUMN IF NOT EXISTS/g) ?? []).length, 2);
  assert(!/DROP|NOT NULL|DEFAULT/.test(STRICT_SOURCE_RETRY_DDL));
  const types = await readFile('src/lib/db/hosted-connectors-types.ts', 'utf8');
  assert(types.includes('request_digest: Generated<string | null>; output_checkpoint: Generated<string | null>'));
  assert((await readFile('src/lib/db/kysely.ts', 'utf8')).includes('await migrateStrictSourceRetry(database)'));
});
test('legacy turn cannot replay without a payload digest; in-progress turn retains its attempt ID', () => {
  const row = { id: 'attempt', request_digest: null, output_checkpoint: null };
  assert.throws(() => checkStrictTurnReplay(row, 'a'.repeat(64)), /SOURCE_SUBMISSION_PAYLOAD_MISMATCH/);
  assert.deepEqual(checkStrictTurnReplay({ ...row, request_digest: 'a'.repeat(64) }, 'a'.repeat(64)), { id: 'attempt', claimed: false, output: null });
});

const testUrl = process.env.HOSTED_CONNECTOR_TEST_DATABASE_URL;
test('opt-in isolated PostgreSQL retry upgrade: concurrent replay preserves legacy records and exact nullable columns', { skip: !testUrl }, async () => {
  const schema = `strict_retry_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: testUrl, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testUrl, options: `-c search_path=${schema}`, max: 4 }) }) });
  try {
    await sql.raw(`CREATE TABLE _migrations(id TEXT PRIMARY KEY);
      CREATE TABLE chat_source_turns(id TEXT PRIMARY KEY, policy TEXT NOT NULL);
      INSERT INTO chat_source_turns VALUES('historical','immutable-policy');`).execute(db);
    await Promise.all([migrateStrictSourceRetry(db), migrateStrictSourceRetry(db)]);
    await migrateStrictSourceRetry(db);
    const legacy = await sql<{ policy: string; request_digest: string | null; output_checkpoint: string | null }>`SELECT * FROM chat_source_turns`.execute(db);
    assert.equal(legacy.rows[0].policy, 'immutable-policy');
    assert.equal(legacy.rows[0].request_digest, null); assert.equal(legacy.rows[0].output_checkpoint, null);
    const columns = await sql<{ column_name: string; data_type: string; is_nullable: string }>`SELECT column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = ${schema} AND table_name = 'chat_source_turns' AND column_name IN ('request_digest','output_checkpoint') ORDER BY column_name`.execute(db);
    assert.deepEqual(columns.rows, [
      { column_name: 'output_checkpoint', data_type: 'text', is_nullable: 'YES' },
      { column_name: 'request_digest', data_type: 'text', is_nullable: 'YES' },
    ]);
    const versions = await sql<{ n: string }>`SELECT COUNT(*) AS n FROM _migrations WHERE id = ${STRICT_SOURCE_RETRY_MIGRATION_ID}`.execute(db);
    assert.equal(Number(versions.rows[0].n), 1);
  } finally { await db.destroy(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
});
