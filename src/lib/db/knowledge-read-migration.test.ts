import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { Pool } from 'pg';
import type { DB } from './db-types';
import { KNOWLEDGE_READ_DDL, KNOWLEDGE_READ_MIGRATION_ID, migrateKnowledgeReads } from './knowledge-read-migration';

test('knowledge read migration is additive and synchronized with fresh schema', async () => {
  const fresh = await readFile('src/lib/db/schema/postgres.sql', 'utf8');
  assert(fresh.includes(KNOWLEDGE_READ_DDL));
  assert(KNOWLEDGE_READ_MIGRATION_ID.endsWith('-v2'));
  assert(KNOWLEDGE_READ_DDL.includes('FOREIGN KEY (binding_id, owner_id, organization_id)'));
  assert(!KNOWLEDGE_READ_DDL.includes('ALTER TABLE knowledge_bindings'));
});
const testUrl = process.env.HOSTED_CONNECTOR_TEST_DATABASE_URL;
test('isolated PostgreSQL source-policy migration: concurrent replay and binding ownership FK', { skip: !testUrl }, async () => {
  const schema = `knowledge_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: testUrl, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testUrl,
    options: `-c search_path=${schema}`, max: 3 }) }) });
  try {
    await sql.raw(`CREATE TABLE _migrations(id TEXT PRIMARY KEY);
      CREATE TABLE users(id INTEGER PRIMARY KEY); CREATE TABLE organizations(id INTEGER PRIMARY KEY);
      CREATE TABLE threads(id TEXT PRIMARY KEY);
      CREATE TABLE knowledge_bindings(id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL, UNIQUE(id,owner_id,organization_id));
      INSERT INTO users VALUES(1),(2); INSERT INTO organizations VALUES(1),(2); INSERT INTO threads VALUES('thread');
      INSERT INTO knowledge_bindings VALUES('binding',1,1);`).execute(db);
    await Promise.all([migrateKnowledgeReads(db), migrateKnowledgeReads(db)]);
    await migrateKnowledgeReads(db);
    const versions = await sql<{ n: string }>`SELECT COUNT(*) AS n FROM _migrations WHERE id = ${KNOWLEDGE_READ_MIGRATION_ID}`.execute(db);
    assert.equal(Number(versions.rows[0].n), 1);
    await assert.rejects(db.insertInto('thread_source_policies').values({ thread_id: 'thread', owner_id: 2,
      organization_id: 2, binding_id: 'binding', revision: 1, policy: '{}' }).execute());
  } finally {
    await db.destroy(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end();
  }
});
