import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { Pool, types } from 'pg';
import type { DB } from './db-types';
import { HOSTED_CONNECTORS_MIGRATION_ID, HOSTED_CONNECTORS_SCHEMA, migrateHostedConnectors } from './hosted-connectors-migration';

test('fresh schema contains the exact versioned hosted schema; legacy account uniqueness is untouched', async () => {
  const schema = await readFile('src/lib/db/schema/postgres.sql', 'utf8');
  assert(schema.includes(HOSTED_CONNECTORS_SCHEMA));
  assert(schema.indexOf('CREATE TABLE IF NOT EXISTS organizations') < schema.indexOf('CREATE TABLE IF NOT EXISTS mcp_connections'));
  assert(!HOSTED_CONNECTORS_SCHEMA.includes('connected_accounts'));
  for (const index of ['mcp_connection_remote_identity', 'mcp_connection_owner', 'mcp_oauth_pending_expiry',
    'connector_evidence_turn', 'connector_evidence_expiry', 'connector_mutations_unsettled']) assert(HOSTED_CONNECTORS_SCHEMA.includes(index));
});

const testUrl = process.env.HOSTED_CONNECTOR_TEST_DATABASE_URL;
test('isolated PostgreSQL: concurrent versioned migration, upgrade replay, tenant FKs, identity uniqueness, timestamps and rollback',
  { skip: !testUrl }, async () => {
    // No application DATABASE_URL or .env loading. Use only an explicitly dedicated test URL.
    const schema = `hosted_test_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString: testUrl, max: 1 });
    types.setTypeParser(1184, value => value);
    await admin.query(`CREATE SCHEMA ${schema}`);
    const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testUrl,
      options: `-c search_path=${schema}`, max: 4 }) }) });
    try {
      await sql.raw(`CREATE TABLE _migrations(id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        CREATE TABLE users(id INTEGER PRIMARY KEY); CREATE TABLE organizations(id INTEGER PRIMARY KEY);
        CREATE TABLE threads(id TEXT PRIMARY KEY);
        INSERT INTO users VALUES(1),(2); INSERT INTO organizations VALUES(1),(2);`).execute(db);
      await Promise.all([migrateHostedConnectors(db), migrateHostedConnectors(db)]);
      await migrateHostedConnectors(db);
      const versions = await sql<{ n: string }>`SELECT COUNT(*) AS n FROM _migrations WHERE id = ${HOSTED_CONNECTORS_MIGRATION_ID}`.execute(db);
      assert.equal(Number(versions.rows[0].n), 1);
      const connection = { id: 'one', owner_id: 1, organization_id: 1, provider: 'notion_mcp' as const,
        resource: 'https://mcp.notion.com/mcp', issuer: 'https://mcp.notion.com', status: 'connected' as const,
        remote_user_id: 'remote', remote_workspace_id: 'workspace', registration_ciphertext: null, grant_ciphertext: null,
        expires_at: null, refresh_lease: null, refresh_lease_until: null, oauth_started_at: null };
      const row = await db.insertInto('mcp_connections').values(connection).returningAll().executeTakeFirstOrThrow();
      assert.equal(typeof row.created_at, 'string'); assert.equal(row.generation, 1);
      await assert.rejects(db.insertInto('mcp_connections').values({ ...connection, id: 'duplicate' }).execute());
      await db.insertInto('mcp_connections').values({ ...connection, id: 'other-user', owner_id: 2 }).execute();
      await assert.rejects(db.insertInto('knowledge_bindings').values({ id: 'cross-tenant', connection_id: 'one', owner_id: 2,
        organization_id: 2, revision: 1, contract: '{}' }).execute());
      await assert.rejects(db.transaction().execute(async trx => {
        await trx.insertInto('knowledge_bindings').values({ id: 'rolled-back', connection_id: 'one', owner_id: 1,
          organization_id: 1, revision: 1, contract: '{}' }).execute();
        throw new Error('rollback');
      }), /rollback/);
      assert.equal((await db.selectFrom('knowledge_bindings').selectAll().execute()).length, 0);
    } finally {
      await db.destroy();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  });
