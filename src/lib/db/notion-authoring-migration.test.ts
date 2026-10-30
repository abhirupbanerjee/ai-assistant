import { reserveNotionDraftTarget } from './compat/notion-authoring';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { Pool } from 'pg';
import type { DB } from './db-types';
import { NOTION_AUTHORING_DDL, NOTION_AUTHORING_MIGRATION_ID, migrateNotionAuthoring } from './notion-authoring-migration';

test('authoring v3 is additive, encrypted-content only and fresh-schema synchronized; historical v1/v2 untouched', async () => {
  assert((await readFile('src/lib/db/schema/postgres.sql', 'utf8')).includes(NOTION_AUTHORING_DDL));
  assert(NOTION_AUTHORING_MIGRATION_ID.endsWith('-v3'));
  assert(!/ALTER TABLE|DROP TABLE/.test(NOTION_AUTHORING_DDL));
  assert(NOTION_AUTHORING_DDL.includes('envelope_ciphertext TEXT NOT NULL'));
  assert(NOTION_AUTHORING_DDL.includes('manifest_ciphertext TEXT'));
  assert(NOTION_AUTHORING_DDL.includes('PRIMARY KEY (id, owner_id, organization_id)'));
  assert(NOTION_AUTHORING_DDL.includes('PRIMARY KEY (connection_id, target_id)'));
});
const testUrl = process.env.HOSTED_CONNECTOR_TEST_DATABASE_URL;
test('opt-in isolated PostgreSQL authoring migration: replay, concurrent idempotency, per-target locks and tenant FKs', { skip: !testUrl }, async () => {
  const schema = `notion_authoring_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: testUrl, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testUrl, options: `-c search_path=${schema}`, max: 4 }) }) });
  try {
    await sql.raw(`CREATE TABLE _migrations(id TEXT PRIMARY KEY);
      CREATE TABLE knowledge_bindings(id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL, UNIQUE(id,owner_id,organization_id));
      CREATE TABLE mcp_connections(id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL, UNIQUE(id,owner_id,organization_id));
      INSERT INTO knowledge_bindings VALUES('binding',1,1); INSERT INTO mcp_connections VALUES('connection',1,1);`).execute(db);
    await Promise.all([migrateNotionAuthoring(db), migrateNotionAuthoring(db)]); await migrateNotionAuthoring(db);
    const versions = await sql<{ n: string }>`SELECT COUNT(*) AS n FROM _migrations WHERE id = ${NOTION_AUTHORING_MIGRATION_ID}`.execute(db);
    assert.equal(Number(versions.rows[0].n), 1);
    const task = { id: 'operation', owner_id: 1, organization_id: 1, binding_id: 'binding', connection_id: 'connection', request_digest: 'digest',
      envelope_ciphertext: 'encrypted-fixture', manifest_ciphertext: null, manifest_digest: null, outcome: 'prepared' as const, receipt: null, expires_at: new Date(Date.now() + 60000).toISOString() };
    const claims = await Promise.allSettled([db.insertInto('notion_draft_tasks').values(task).execute(), db.insertInto('notion_draft_tasks').values(task).execute()]);
    assert.equal(claims.filter(c => c.status === 'fulfilled').length, 1);
    await assert.rejects(db.insertInto('notion_draft_tasks').values({ ...task, id: 'foreign', owner_id: 2 }).execute());
    await db.insertInto('notion_draft_locks').values({ connection_id: 'connection', target_id: 'root', task_id: 'operation', owner_id: 1, organization_id: 1 }).execute();
    await assert.rejects(db.insertInto('notion_draft_locks').values({ connection_id: 'connection', target_id: 'root', task_id: 'operation', owner_id: 1, organization_id: 1 }).execute());
    const raced = await Promise.allSettled(['operation-A', 'operation-B'].map(id => db.transaction().execute(async trx => {
      await trx.insertInto('notion_draft_tasks').values({ ...task, id }).execute();
      await reserveNotionDraftTarget(trx, { userId: 1, organizationId: 1 }, 'connection', 'another-root', id);
      return id;
    })));
    assert.equal(raced.filter(r => r.status === 'fulfilled').length, 1);
    const loser = raced.find(r => r.status === 'rejected') as PromiseRejectedResult;
    assert.match(loser.reason.message, /DRAFT_TARGET_UNSETTLED/);
    assert.equal(loser.reason.status, 409);
    assert.equal((await db.selectFrom('notion_draft_tasks').select('id').where('id', 'in', ['operation-A', 'operation-B']).execute()).length, 1);
    await db.deleteFrom('notion_draft_locks').where('target_id', '=', 'another-root').execute();
    await db.updateTable('notion_draft_tasks').set({ outcome: 'uncertain' }).where('id', '=', 'operation').execute();
    assert.equal((await db.selectFrom('notion_draft_locks').selectAll().execute()).length, 1); // No lease takeover / blind retry.
  } finally { await db.destroy(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
});
