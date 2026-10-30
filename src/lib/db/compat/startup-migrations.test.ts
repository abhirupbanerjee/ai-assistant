import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler, PostgresDialect, sql,
  type Driver, type DatabaseConnection, type CompiledQuery, type QueryResult,
} from 'kysely';
import { Pool } from 'pg';
import type { DB } from '../db-types';
import {
  migrateLegacyMemorySql, migrateLegacyMemoryVectors, migrateOutputFileTypes, runVersionedMigration,
  LEGACY_MEMORY_SQL_MIGRATION, LEGACY_MEMORY_VECTOR_MIGRATION, OUTPUT_FORMAT_MIGRATION,
} from './startup-migrations';

/** Real PostgreSQL compiler, offline transactional driver. No sockets or app DB imports. */
function recordingDatabase() {
  const markers = new Set<string>();
  const queries: Array<{ sql: string; parameters: readonly unknown[] }> = [];
  const locks = new Map<string, Promise<void>>();
  type State = { markers: Set<string>; drops: number; unlock?: () => void };
  const states = new WeakMap<DatabaseConnection, State>();
  let drops = 0;
  const driver: Driver = {
    async init() {}, async destroy() {}, async beginTransaction() {}, async releaseConnection() {},
    async acquireConnection() {
      const state: State = { markers: new Set(), drops: 0 };
      const connection: DatabaseConnection = {
        async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
          queries.push({ sql: query.sql, parameters: query.parameters });
          const id = String(query.parameters[0]);
          if (query.sql.includes('pg_advisory_xact_lock')) {
            const previous = locks.get(id) ?? Promise.resolve();
            const next = new Promise<void>(resolve => { state.unlock = resolve; });
            locks.set(id, previous.then(() => next));
            await previous;
          }
          if (query.sql.startsWith('SELECT id FROM _migrations')) {
            return { rows: (markers.has(id) ? [{ id }] : []) as R[] };
          }
          if (query.sql.startsWith('INSERT INTO _migrations')) state.markers.add(id);
          if (query.sql.startsWith('DROP TABLE IF EXISTS user_memories')) state.drops++;
          return { rows: [] };
        },
        async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> { throw new Error('Unexpected stream'); },
      };
      states.set(connection, state);
      return connection;
    },
    async commitTransaction(connection) {
      const state = states.get(connection)!;
      for (const id of state.markers) markers.add(id);
      drops += state.drops;
      state.unlock?.();
    },
    async rollbackTransaction(connection) { states.get(connection)!.unlock?.(); },
  };
  const db = new Kysely<DB>({ dialect: {
    createDriver: () => driver, createAdapter: () => new PostgresAdapter(),
    createIntrospector: database => new PostgresIntrospector(database), createQueryCompiler: () => new PostgresQueryCompiler(),
  } });
  return { db, markers, queries, drops: () => drops };
}

test('legacy SQL cleanup is locked, versioned, concurrent-safe and never replayed', async () => {
  const recording = recordingDatabase();
  try {
    const applied = await Promise.all([migrateLegacyMemorySql(recording.db), migrateLegacyMemorySql(recording.db)]);
    assert.deepEqual(applied, [true, false]);
    assert.equal(await migrateLegacyMemorySql(recording.db), false);
    assert.equal(recording.drops(), 1);
    assert.deepEqual([...recording.markers], [LEGACY_MEMORY_SQL_MIGRATION]);
    assert.ok(recording.queries[0].sql.includes('pg_advisory_xact_lock'));
  } finally { await recording.db.destroy(); }
});

test('failed versioned work rolls back its marker and can be retried', async () => {
  const { db, markers } = recordingDatabase();
  try {
    await assert.rejects(runVersionedMigration(db, 'failure', async () => { throw new Error('failed'); }), /failed/);
    assert.equal(markers.has('failure'), false);
    assert.equal(await runVersionedMigration(db, 'failure', async () => {}), true);
    assert.equal(await runVersionedMigration(db, 'failure', async () => assert.fail('replayed')), false);
  } finally { await db.destroy(); }
});

test('vector outages and swallowed deletion failures remain retryable independently of SQL cleanup', async () => {
  const { db, markers } = recordingDatabase();
  let healthy = false; let exists = true; let ignoreDelete = true; let deletions = 0; let healthChecks = 0;
  const store = {
    healthCheck: async () => { healthChecks++; return healthy; }, collectionExists: async () => exists,
    deleteCollection: async () => { deletions++; if (!ignoreDelete) exists = false; },
  };
  try {
    await migrateLegacyMemorySql(db);
    await assert.rejects(migrateLegacyMemoryVectors(db, store), /unavailable/);
    assert.equal(markers.has(LEGACY_MEMORY_SQL_MIGRATION), true);
    assert.equal(markers.has(LEGACY_MEMORY_VECTOR_MIGRATION), false);
    healthy = true;
    await assert.rejects(migrateLegacyMemoryVectors(db, store), /still exists/);
    assert.equal(markers.has(LEGACY_MEMORY_VECTOR_MIGRATION), false);
    ignoreDelete = false;
    assert.equal(await migrateLegacyMemoryVectors(db, store), true);
    const checks = healthChecks;
    assert.equal(await migrateLegacyMemoryVectors(db, store), false);
    assert.equal(healthChecks, checks);
    assert.equal(deletions, 2);
  } finally { await db.destroy(); }
});

test('already-absent legacy vectors are marked once without attempting deletion', async () => {
  const { db, markers } = recordingDatabase();
  try {
    await migrateLegacyMemoryVectors(db, { healthCheck: async () => true, collectionExists: async () => false,
      deleteCollection: async () => assert.fail('collection absent') });
    assert.ok(markers.has(LEGACY_MEMORY_VECTOR_MIGRATION));
  } finally { await db.destroy(); }
});

test('output upgrade drops old checks before ZIP repair, retains audio/ZIP, and executes once', async () => {
  const { db, queries, markers } = recordingDatabase();
  try {
    assert.equal(await migrateOutputFileTypes(db), true);
    assert.equal(await migrateOutputFileTypes(db), false);
    assert.ok(markers.has(OUTPUT_FORMAT_MIGRATION));
    for (const table of ['thread_outputs', 'workspace_outputs']) {
      const relevant = queries.map(query => query.sql).filter(query => query.includes(`"${table}"`));
      assert.equal(relevant.length, 3);
      assert.ok(relevant[0].includes('DROP CONSTRAINT'));
      assert.ok(relevant[1].includes("SET file_type = 'zip'"));
      assert.ok(relevant[2].includes('ADD CONSTRAINT'));
      assert.ok(relevant[2].includes("'mp3', 'wav', 'html', 'zip'"));
      assert.ok(!relevant.some(query => query.includes("SET file_type = 'md'")));
    }
    const startup = readFileSync('src/lib/db/kysely.ts', 'utf8');
    assert.ok(startup.includes('await migrateOutputFileTypes(database)'));
    assert.ok(startup.includes('await migrateLegacyMemorySql(database)'));
    assert.ok(startup.includes('await migrateLegacyMemoryVectors(database, qdrantStore)'));
    assert.ok(!/UPDATE (?:thread_outputs|workspace_outputs) SET file_type/.test(startup));
    assert.ok(!startup.includes('DROP TABLE IF EXISTS user_memories'));
  } finally { await db.destroy(); }
});

// Never load .env or use DATABASE_URL. A real SQL test requires explicit opt-in.
const testUrl = process.env.STARTUP_MIGRATION_TEST_DATABASE_URL;
test('isolated PostgreSQL: atomic output upgrades, replay, rollback and preservation', { skip: !testUrl }, async () => {
  const schema = `startup_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: testUrl, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({
    connectionString: testUrl, options: `-c search_path=${schema}`, max: 3,
  }) }) });
  try {
    await sql.raw(`CREATE TABLE _migrations(id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT NOW());
      CREATE TABLE user_memories(id INTEGER);
      CREATE TABLE thread_outputs(id INTEGER, filename TEXT, file_type TEXT CONSTRAINT thread_outputs_file_type_check
        CHECK(file_type IN ('md','html','mp3','wav','zip')));
      CREATE TABLE workspace_outputs(id INTEGER, filename TEXT, file_type TEXT CONSTRAINT workspace_outputs_file_type_check
        CHECK(file_type IN ('md','html','mp3','wav','zip')));
      INSERT INTO thread_outputs VALUES (1,'site.zip','zip'),(2,'old.zip','md'),(3,'audio.mp3','mp3'),(4,'audio.wav','wav');
      INSERT INTO workspace_outputs SELECT * FROM thread_outputs;`).execute(db);
    await Promise.all([migrateOutputFileTypes(db), migrateOutputFileTypes(db)]);
    assert.equal(await migrateOutputFileTypes(db), false);
    for (const table of ['thread_outputs', 'workspace_outputs']) {
      const result = await sql<{ file_type: string }>`SELECT file_type FROM ${sql.table(table)} ORDER BY id`.execute(db);
      assert.deepEqual(result.rows.map(row => row.file_type), ['zip', 'zip', 'mp3', 'wav']);
    }
    await Promise.all([migrateLegacyMemorySql(db), migrateLegacyMemorySql(db)]);
    await sql`CREATE TABLE user_memories(id INTEGER)`.execute(db);
    assert.equal(await migrateLegacyMemorySql(db), false);
    assert.equal((await sql<{ table: string }>`SELECT to_regclass('user_memories')::text AS table`.execute(db)).rows[0].table, 'user_memories');
    await sql`DELETE FROM _migrations WHERE id = ${OUTPUT_FORMAT_MIGRATION}`.execute(db);
    await sql`ALTER TABLE workspace_outputs DROP CONSTRAINT workspace_outputs_file_type_check`.execute(db);
    await sql`INSERT INTO workspace_outputs VALUES (5,'unknown.bin','future-format')`.execute(db);
    await sql`UPDATE thread_outputs SET file_type = 'md' WHERE id = 2`.execute(db);
    await assert.rejects(migrateOutputFileTypes(db));
    assert.equal((await sql<{ file_type: string }>`SELECT file_type FROM thread_outputs WHERE id = 2`.execute(db)).rows[0].file_type, 'md');
    assert.equal((await sql`SELECT id FROM _migrations WHERE id = ${OUTPUT_FORMAT_MIGRATION}`.execute(db)).rows.length, 0);
  } finally {
    await db.destroy(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end();
  }
});
