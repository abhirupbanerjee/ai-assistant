import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { Pool } from 'pg';
import type { DB } from './db-types';
import { PROVIDER_BINDINGS_POLICY_DDL, PROVIDER_BINDINGS_POLICY_MIGRATION_ID, migrateProviderBindingsPolicy } from './provider-bindings-policy-migration';

test('provider policy migration is additive and wired after the original policy table', async () => {
  assert.match(PROVIDER_BINDINGS_POLICY_DDL, /ADD COLUMN IF NOT EXISTS provider_bindings TEXT NOT NULL DEFAULT '\{\}'/);
  assert(!/DROP|TRUNCATE|DELETE|UPDATE/i.test(PROVIDER_BINDINGS_POLICY_DDL));
  assert.equal(PROVIDER_BINDINGS_POLICY_MIGRATION_ID, '2026-10-25-provider-bindings-policy-v1');
  const boot = await readFile('src/lib/db/kysely.ts', 'utf8');
  assert(boot.indexOf('await migrateProviderBindingsPolicy(database)') > boot.indexOf('await migrateKnowledgeReads(database)'));
  assert((await readFile('src/lib/db/schema/postgres.sql', 'utf8')).includes(PROVIDER_BINDINGS_POLICY_DDL.trim()));
});
const testUrl = process.env.HOSTED_CONNECTOR_TEST_DATABASE_URL;
test('isolated PostgreSQL provider policy migration: concurrent replay preserves legacy rows and revisions', { skip: !testUrl }, async () => {
  const schema = `provider_policy_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: testUrl, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testUrl, options: `-c search_path=${schema}`, max: 3 }) }) });
  try {
    await sql.raw(`CREATE TABLE _migrations(id TEXT PRIMARY KEY);
      CREATE TABLE thread_source_policies(thread_id TEXT PRIMARY KEY, revision INTEGER, binding_id TEXT, policy TEXT);
      INSERT INTO thread_source_policies VALUES ('legacy',7,'notion-binding','{"version":1,"mode":"selected","sources":["notion"],"webEnabled":false}');`).execute(db);
    await Promise.all([migrateProviderBindingsPolicy(db), migrateProviderBindingsPolicy(db)]);
    await migrateProviderBindingsPolicy(db);
    const rows = await sql<{ revision: number; binding_id: string; provider_bindings: string }>`SELECT revision,binding_id,provider_bindings FROM thread_source_policies`.execute(db);
    assert.deepEqual(rows.rows, [{ revision: 7, binding_id: 'notion-binding', provider_bindings: '{}' }]);
    const versions = await sql<{ n: string }>`SELECT COUNT(*) AS n FROM _migrations WHERE id = ${PROVIDER_BINDINGS_POLICY_MIGRATION_ID}`.execute(db);
    assert.equal(Number(versions.rows[0].n), 1);
  } finally { await db.destroy(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
});
