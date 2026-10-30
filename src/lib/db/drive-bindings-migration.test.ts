import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { Pool, types } from 'pg';
import type { DB } from './db-types';
import { DRIVE_BINDINGS_DDL, DRIVE_BINDINGS_MIGRATION_ID, migrateDriveBindings } from './drive-bindings-migration';
import { DRIVE_AUTHORIZATION_DDL, DRIVE_AUTHORIZATION_MIGRATION_ID, migrateDriveBindingAuthorization } from './drive-bindings-authorization-migration';

test('Drive schema is additive, matches fresh installs and references real per-user accounts, not MCP', async () => {
  const fresh = await readFile('src/lib/db/schema/postgres.sql', 'utf8');
  assert(fresh.includes(DRIVE_BINDINGS_DDL));
  for (const table of ['user_connected_accounts', 'organization_memberships']) {
    assert(fresh.indexOf(`CREATE TABLE IF NOT EXISTS ${table}`) < fresh.indexOf('CREATE TABLE IF NOT EXISTS drive_bindings'));
    assert(fresh.includes(`CREATE TABLE IF NOT EXISTS ${table}`));
  }
  assert.match(fresh, /CREATE TABLE IF NOT EXISTS categories \([\s\S]*?organization_id INTEGER REFERENCES organizations/);
  assert(DRIVE_BINDINGS_DDL.includes('REFERENCES user_connected_accounts(id)'));
  assert(DRIVE_BINDINGS_DDL.includes('FOREIGN KEY (category_id, organization_id)'));
  assert(DRIVE_BINDINGS_DDL.includes('REFERENCES organization_memberships(user_id, organization_id)'));
  assert(!/mcp_connections|knowledge_bindings|DROP |ALTER TABLE/i.test(DRIVE_BINDINGS_DDL));
  assert.match(DRIVE_BINDINGS_MIGRATION_ID, /-v1$/);
  const boot = await readFile('src/lib/db/kysely.ts', 'utf8');
  assert(boot.includes('await migrateDriveBindings(database)'));
  const compat = await readFile('src/lib/db/compat/drive-bindings.ts', 'utf8');
  // No legacy decrypt/upsert, credential fallback or caller-supplied email in this adapter.
  assert(!/safeDecrypt|safeEncrypt|upsertConnectedAccount|getConnectedAccountById/.test(compat));
  assert(compat.includes('await assertKnowledgeCategory(p, categoryId)'));
  assert(compat.includes('assertCurrentHostedActor'));
  const authority = await readFile('src/lib/db/compat/hosted-authorization.ts', 'utf8');
  assert(authority.includes('resolveActiveOrganizationIdByUserId'));
  assert(authority.includes("where('status', '=', 'active')"));
  assert(authority.includes('actor.organizationId !== p.organizationId'));
  assert(compat.includes("where('f.is_enabled', '=', 1)"));
  assert(compat.includes('global?.is_enabled !== 1'));
  assert(compat.includes("where('revision', '=', expectedRevision!)"));
});

test('Drive authorization upgrade is versioned and removes only the unconditional membership FK', async () => {
  assert.notEqual(DRIVE_AUTHORIZATION_MIGRATION_ID, DRIVE_BINDINGS_MIGRATION_ID);
  assert.match(DRIVE_AUTHORIZATION_DDL, /confrelid = 'organization_memberships'::regclass/);
  assert.match(DRIVE_AUTHORIZATION_DDL, /conrelid = 'drive_bindings'::regclass/);
  assert.match(DRIVE_AUTHORIZATION_DDL, /format\('ALTER TABLE drive_bindings DROP CONSTRAINT %I'/);
  assert.doesNotMatch(DRIVE_AUTHORIZATION_DDL, /DROP TABLE|DELETE FROM|CASCADE/);
  const boot = await readFile('src/lib/db/kysely.ts', 'utf8');
  assert(boot.indexOf('await migrateDriveBindingAuthorization(database)') > boot.indexOf('await migrateDriveBindings(database)'));
  const migration = await readFile('src/lib/db/drive-bindings-authorization-migration.ts', 'utf8');
  assert.match(migration, /db\.transaction\(\)\.execute/);
  assert(migration.indexOf('pg_advisory_xact_lock') < migration.indexOf('SELECT id FROM _migrations'));
});

// Never use DATABASE_URL or load .env. Only an explicitly dedicated test database may be written.
const testUrl = process.env.HOSTED_CONNECTOR_TEST_DATABASE_URL;
test('isolated PostgreSQL: Drive migration replay, ownership/category FKs, revisions, timestamps, deletion and rollback',
  { skip: !testUrl }, async () => {
    types.setTypeParser(1114, value => value); types.setTypeParser(1184, value => value);
    const schema = `drive_test_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString: testUrl, max: 1 });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testUrl,
      options: `-c search_path=${schema}`, max: 3 }) }) });
    try {
      await sql.raw(`CREATE TABLE _migrations(id TEXT PRIMARY KEY);
        CREATE TABLE users(id INTEGER PRIMARY KEY); CREATE TABLE organizations(id INTEGER PRIMARY KEY);
        CREATE TABLE organization_memberships(user_id INTEGER, organization_id INTEGER, PRIMARY KEY(organization_id,user_id));
        CREATE TABLE categories(id INTEGER PRIMARY KEY, organization_id INTEGER NOT NULL);
        INSERT INTO users VALUES(1),(2); INSERT INTO organizations VALUES(1),(2);
        INSERT INTO organization_memberships VALUES(1,1),(2,2);
        INSERT INTO categories VALUES(11,1),(22,2);`).execute(db);
      // Missing vault table forces a DDL failure: index, table and migration marker must all roll back.
      await assert.rejects(migrateDriveBindings(db));
      const failed = await sql<{ marker: string; binding: string | null; idx: string | null }>`
        SELECT (SELECT COUNT(*) FROM _migrations WHERE id = ${DRIVE_BINDINGS_MIGRATION_ID}) AS marker,
          to_regclass('drive_bindings')::text AS binding, to_regclass('idx_drive_category_tenant')::text AS idx`.execute(db);
      assert.equal(Number(failed.rows[0].marker), 0); assert.equal(failed.rows[0].binding, null); assert.equal(failed.rows[0].idx, null);
      await sql.raw(`CREATE TABLE user_connected_accounts(id TEXT PRIMARY KEY, user_email TEXT, provider TEXT, UNIQUE(user_email,provider));
        INSERT INTO user_connected_accounts VALUES('google-stable','owner@example.test','google'),('ms-stable','owner@example.test','microsoft');`).execute(db);
      await Promise.all([migrateDriveBindings(db), migrateDriveBindings(db)]);
      await migrateDriveBindings(db);
      const versions = await sql<{ n: string }>`SELECT COUNT(*) AS n FROM _migrations WHERE id = ${DRIVE_BINDINGS_MIGRATION_ID}`.execute(db);
      assert.equal(Number(versions.rows[0].n), 1);
      const value = { id: 'binding', owner_id: 1, organization_id: 1, category_id: 11, provider: 'google_drive' as const,
        revision: 1, resource_ids: '["mock-resource"]', account_id: 'google-stable', account_fingerprint: 'a'.repeat(64) };
      const saved = await db.insertInto('drive_bindings').values(value).returningAll().executeTakeFirstOrThrow();
      assert.equal(typeof saved.created_at, 'string'); assert.equal(typeof saved.updated_at, 'string');
      for (const change of [{ organization_id: 2 }, { category_id: 22 }, { owner_id: 2 }, { account_id: 'fake-hosted-connection' },
        { revision: 0 }, { resource_ids: '[]' }, { resource_ids: '{}' }, { account_fingerprint: 'bad' }, { provider: 'google' }]) {
        await assert.rejects(db.insertInto('drive_bindings').values({ ...value, ...change, id: randomUUID() } as typeof value).execute());
      }
      await Promise.all([migrateDriveBindingAuthorization(db), migrateDriveBindingAuthorization(db)]);
      await migrateDriveBindingAuthorization(db);
      const authVersions = await sql<{ n: string }>`SELECT COUNT(*) AS n FROM _migrations WHERE id = ${DRIVE_AUTHORIZATION_MIGRATION_ID}`.execute(db);
      assert.equal(Number(authVersions.rows[0].n), 1);
      await sql`INSERT INTO users VALUES(3)`.execute(db);
      // Super-admin membership is implicit; runtime authorization is covered by
      // hosted-authorization tests. The DB must not require a physical row.
      await db.insertInto('drive_bindings').values({ ...value, id: 'implicit-super-admin', owner_id: 3 }).execute();
      for (const change of [{ organization_id: 2 }, { category_id: 22 }, { owner_id: 999 }, { account_id: 'missing' }]) {
        await assert.rejects(db.insertInto('drive_bindings').values({ ...value, ...change, id: randomUUID() } as typeof value).execute());
      }
      // CAS: only one caller can change a given revision.
      const results = await Promise.all([1, 2].map(() => db.updateTable('drive_bindings').set({ revision: 2 })
        .where('id', '=', 'binding').where('revision', '=', 1).executeTakeFirst()));
      assert.equal(results.reduce((n, r) => n + Number(r.numUpdatedRows), 0), 1);
      await assert.rejects(db.transaction().execute(async trx => {
        await trx.insertInto('drive_bindings').values({ ...value, id: 'rollback' }).execute();
        throw new Error('rollback');
      }), /rollback/);
      assert.equal(await db.selectFrom('drive_bindings').select('id').where('id', '=', 'rollback').executeTakeFirst(), undefined);
      const accounts = await sql<{ id: string }>`SELECT id FROM user_connected_accounts ORDER BY id`.execute(db);
      assert.deepEqual(accounts.rows.map(r => r.id), ['google-stable', 'ms-stable']);
      await sql`DELETE FROM user_connected_accounts WHERE id = 'google-stable'`.execute(db);
      assert.equal((await db.selectFrom('drive_bindings').select('id').execute()).length, 0);
    } finally {
      await db.destroy(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end();
    }
  });
