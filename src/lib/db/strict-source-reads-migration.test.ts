import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DummyDriver, Kysely, PostgresAdapter, PostgresDialect, PostgresIntrospector, PostgresQueryCompiler, sql,
  type CompiledQuery, type DatabaseConnection, type QueryResult } from 'kysely';
import { Pool } from 'pg';
import type { DB } from './db-types';
import { STRICT_SOURCE_READS_DDL, STRICT_SOURCE_READS_MIGRATION_ID, migrateStrictSourceReads } from './strict-source-reads-migration';
import { createStrictReadRun, assertStrictReadRunLive, setStrictReadRunState } from './compat/strict-source-reads';
import type { StrictReadRunContract } from './strict-source-reads-types';
import { appendConnectorEvidence, getConnectorEvidence } from './compat/knowledge-foundation';
import { connectorDigest, HostedConnectorError } from '../connectors/hosted-policy';
import type { ConnectionScope, ConnectorCitation, ConnectorPrincipal, KnowledgeBindingContract, SourceEvidence, SourcePolicy } from '@/types/hosted-connectors';

// Real query compilation with a pure, in-memory driver. No network, provider SDK or DB startup.
function mockDb(handle: (query: CompiledQuery) => Record<string, unknown>[]) {
  class Driver extends DummyDriver {
    async acquireConnection(): Promise<DatabaseConnection> {
      return {
        async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> { return { rows: handle(query) as R[] }; },
        async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> { throw new Error('unused'); },
      };
    }
  }
  return new Kysely<DB>({ dialect: {
    createDriver: () => new Driver(), createAdapter: () => new PostgresAdapter(),
    createIntrospector: db => new PostgresIntrospector(db), createQueryCompiler: () => new PostgresQueryCompiler(),
  } });
}
const p: ConnectorPrincipal = { userId: 1, organizationId: 2 };
const scope: ConnectionScope = { ...p, connectionId: 'notion-connection', generation: 1,
  remoteUserId: 'remote-user', remoteWorkspaceId: 'workspace', categoryId: 3, grantRevision: 1 };
const notion: KnowledgeBindingContract = { version: 1, scope, revision: 1, navigationRoot: 'page', instructionRoots: [],
  templateRoots: [], readResources: ['page'], draftWriteResources: [], relationResources: [], schemaHashes: {}, timezone: 'UTC' };
function contract(): StrictReadRunContract {
  return { version: 1, turnId: 'turn', submissionId: 'submission',
    policy: { version: 1, mode: 'selected', sources: ['notion', 'google_drive', 'onedrive'], webEnabled: false },
    bindings: { notion: { id: 'notion', revision: 1 }, google_drive: { id: 'google_drive', revision: 1 }, onedrive: { id: 'onedrive', revision: 1 } },
    expiresAt: new Date(Date.now() + 60_000).toISOString(), budgets: { requests: 36, bytes: 720_000, mutations: 0 } };
}
function fixture() {
  const runs = new Map<string, Record<string, unknown>>();
  const evidence = new Map<string, Record<string, unknown>>();
  const calls: string[] = [];
  const state = { category: true, thread: true, principal: p, policy: contract().policy, bindingProvider: 'google_drive',
    revision: 1, fingerprint: 'fingerprint', resourceIds: ['file'], live: true };
  const db = mockDb(query => {
    calls.push(query.sql);
    const params = query.parameters;
    if (query.sql.startsWith('select')) {
      if (query.sql.includes('from "users"')) return [{ email: 'user@example.test' }];
      if (query.sql.includes('from "threads"')) return state.thread ? [{ id: 'thread' }] : [];
      if (query.sql.includes('from "thread_categories"')) return state.category ? [{ category_id: 3 }] : [];
      const rows = query.sql.includes('from "strict_source_read_runs"') ? runs : evidence;
      const row = rows.get(String(params[0]));
      return row && row.owner_id === params[1] && row.organization_id === params[2] ? [row] : [];
    }
    if (query.sql.startsWith('insert')) {
      const columns = query.sql.match(/\(([^)]+)\) values/)![1].split(', ').map(s => s.replaceAll('"', ''));
      const row = Object.fromEntries(columns.map((key, i) => [key, params[i]]));
      row.status = 'created'; row.created_at = new Date().toISOString();
      const rows = query.sql.includes('"strict_source_read_runs"') ? runs : evidence;
      if (rows === runs && [...runs.values()].some(old => old.turn_id === row.turn_id)) throw Object.assign(new Error('duplicate'), { code: '23505' });
      rows.set(String(row.id), row);
    }
    if (query.sql.startsWith('update')) {
      const row = runs.get(String(params[2]));
      if (row) { row.status = params[0]; row.checkpoint = params[1]; }
    }
    return [];
  });
  const services = {
    getReadyDb: async () => db, getDb: async () => db,
    getChatSourceTurn: async () => ({ id: 'turn', owner_id: p.userId, organization_id: p.organizationId,
      thread_id: 'thread', submission_id: 'submission', policy: contract().policy, request_digest: null, output_checkpoint: null, created_at: '' }),
    getThreadSourcePolicy: async () => ({ revision: 1, policy: state.policy, providerBindings: {
      notion: 'notion', google_drive: 'google_drive', onedrive: 'onedrive' }, bindingId: 'notion' }),
    resolveSourcePolicyPrincipal: async () => state.principal,
    assertDriveBindingLive: async (_p: ConnectorPrincipal, id: string, revision?: number) => {
      if (!state.live || revision !== state.revision) throw new HostedConnectorError('BINDING_REVISION_CHANGED');
      return { id, revision: state.revision, provider: (id === 'onedrive' ? 'onedrive' : state.bindingProvider) as 'google_drive' | 'onedrive',
        categoryId: 3, accountFingerprint: state.fingerprint, accountId: 'account', resourceIds: state.resourceIds };
    },
    assertKnowledgeBindingLive: async (_p: ConnectorPrincipal, id: string, revision?: number) => {
      if (!state.live || revision !== 1) throw new HostedConnectorError('BINDING_SCOPE_CHANGED');
      return { id, revision: 1, contract: notion, connection_id: scope.connectionId, owner_id: 1, organization_id: 2, created_at: '' };
    },
    listKnowledgeBindings: async () => [{ id: 'notion', revision: 1, contract: notion }],
  };
  return { db, runs, evidence, services, state, calls };
}
function driveEvidence(): Omit<SourceEvidence, 'sourceId'> {
  return { version: 1, turnId: 'turn', provider: 'google_drive', transport: 'rest',
    scope: { ...p, kind: 'drive', bindingId: 'google_drive', categoryId: 3, grantRevision: 1, accountFingerprint: 'fingerprint' },
    resourceId: 'file', fetchedAt: new Date().toISOString(), location: 'https://drive.google.com/file/d/file/view',
    coverage: 'body', excerpt: 'Verified provider body.', contentHash: connectorDigest('Verified provider body.') };
}
function flags(t: TestContext) {
  for (const [key, value] of Object.entries({ DATABASE_PROVIDER: 'postgres', MCP_ENABLED: 'true', HOSTED_KB_ENABLED: 'true', CONNECTOR_AUTHORITY_ENABLED: 'true' })) {
    const old = process.env[key]; process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
}

test('strict read schema is additive, fresh-schema synchronized and not coupled to hosted MCP', async () => {
  assert((await readFile('src/lib/db/schema/postgres.sql', 'utf8')).includes(STRICT_SOURCE_READS_DDL));
  assert(STRICT_SOURCE_READS_MIGRATION_ID.endsWith('-v1'));
  assert.match(STRICT_SOURCE_READS_DDL, /REFERENCES chat_source_turns\(id, owner_id, organization_id\)/);
  assert.doesNotMatch(STRICT_SOURCE_READS_DDL, /mcp_connections|knowledge_bindings|ALTER TABLE|DROP TABLE/);
  const types = await readFile('src/lib/db/strict-source-reads-types.ts', 'utf8');
  assert.match(types, /created_at: Generated<string>/);
});

test('migration locks and versions within one transaction and skips replay', async () => {
  const calls: string[] = [];
  let applied = false;
  const db = mockDb(query => {
    calls.push(query.sql);
    if (query.sql.startsWith('SELECT id FROM _migrations')) return applied ? [{ id: STRICT_SOURCE_READS_MIGRATION_ID }] : [];
    if (query.sql.startsWith('INSERT INTO _migrations')) applied = true;
    return [];
  });
  await migrateStrictSourceReads(db); await migrateStrictSourceReads(db);
  assert.equal(calls.filter(s => s === STRICT_SOURCE_READS_DDL).length, 1);
  assert.equal(calls.filter(s => s.includes('pg_advisory_xact_lock')).length, 2);
  assert(calls.indexOf(STRICT_SOURCE_READS_DDL) < calls.findIndex(s => s.startsWith('INSERT INTO _migrations')));
  await db.destroy();
});

test('mixed runs snapshot binding revisions without hosted connection IDs', async t => {
  flags(t);
  const f = fixture(); t.after(() => f.db.destroy());
  const input = contract();
  const pending = createStrictReadRun(p, input, f.services);
  input.bindings.google_drive!.revision = 999;
  const id = await pending;
  const stored = JSON.parse(String(f.runs.get(id)!.contract));
  assert.equal(stored.bindings.google_drive.revision, 1);
  assert(!String(f.runs.get(id)!.contract).includes('connectionId'));
  await assertStrictReadRunLive(p, id, f.services);
  f.state.policy = { version: 1, mode: 'auto', webEnabled: true };
  await assertStrictReadRunLive(p, id, f.services); // Parent owns the final mutable policy recheck.
  await assert.rejects(createStrictReadRun(p, contract(), f.services), /SOURCE_POLICY_STALE/);
  f.state.policy = contract().policy;
  await assert.rejects(createStrictReadRun(p, contract(), f.services), /SOURCE_SUBMISSION_REPLAY/);
  f.state.revision = 2;
  await assert.rejects(assertStrictReadRunLive(p, id, f.services), /BINDING_REVISION_CHANGED/);
});

test('Drive-only run and OneDrive evidence require no Notion binding or connection', async t => {
  flags(t);
  const f = fixture(); t.after(() => f.db.destroy());
  const input = contract();
  input.policy = { version: 1, mode: 'selected', sources: ['onedrive'], webEnabled: false };
  input.bindings = { onedrive: { id: 'onedrive', revision: 1 } };
  f.state.policy = input.policy;
  const services = { ...f.services,
    getChatSourceTurn: async () => ({ ...await f.services.getChatSourceTurn(), policy: input.policy }),
    assertKnowledgeBindingLive: async (): ReturnType<typeof f.services.assertKnowledgeBindingLive> => { throw new Error('Notion must not be consulted'); },
  };
  const id = await createStrictReadRun(p, input, services);
  await assertStrictReadRunLive(p, id, services);
  const original = driveEvidence();
  assert('kind' in original.scope);
  const record = await appendConnectorEvidence(p, { ...original, provider: 'onedrive',
    scope: { ...original.scope, bindingId: 'onedrive' } }, input.expiresAt, services);
  await getConnectorEvidence(p, record.sourceId, services);
  assert(!f.calls.some(call => /mcp_connections|knowledge_bindings|knowledge_runs/.test(call)));
});

test('run creation fails closed on policy, submission, provider, category, principal and budgets', async t => {
  flags(t);
  const f = fixture(); t.after(() => f.db.destroy());
  const invalid = [
    { ...contract(), submissionId: 'other' },
    { ...contract(), policy: { version: 1, mode: 'selected', sources: ['google_drive'], webEnabled: false } as SourcePolicy },
    { ...contract(), bindings: { google_drive: { id: 'google_drive', revision: 1 } } },
    { ...contract(), budgets: { requests: 36, bytes: 100, mutations: 1 } },
    { ...contract(), expiresAt: new Date(0).toISOString() },
  ];
  for (const input of invalid) await assert.rejects(createStrictReadRun(p, input as StrictReadRunContract, f.services));
  f.state.bindingProvider = 'onedrive';
  await assert.rejects(createStrictReadRun(p, contract(), f.services), /BINDING_PROVIDER_MISMATCH/);
  f.state.bindingProvider = 'google_drive'; f.state.category = false;
  await assert.rejects(createStrictReadRun(p, contract(), f.services), /THREAD_CATEGORY_MISMATCH/);
  f.state.category = true; f.state.principal = { ...p, organizationId: 99 };
  await assert.rejects(createStrictReadRun(p, contract(), f.services), /ACTIVE_ORGANIZATION_REQUIRED/);
  assert.equal(f.runs.size, 0);
});

test('settlement allows 36 total reads after flags off; terminal rows never reopen', async t => {
  flags(t);
  const f = fixture(); t.after(() => f.db.destroy());
  const id = await createStrictReadRun(p, contract(), f.services);
  await setStrictReadRunState(p, id, 'active', { bodyReads: 0, failedReads: 0 }, f.services);
  await assert.rejects(setStrictReadRunState(p, id, 'failed', { bodyReads: 36, failedReads: 1 }, f.services), /INVALID_READ_SUMMARY/);
  process.env.HOSTED_KB_ENABLED = 'false';
  await setStrictReadRunState(p, id, 'failed', { bodyReads: 24, failedReads: 12 }, f.services);
  await setStrictReadRunState(p, id, 'active', { bodyReads: 0, failedReads: 0 }, f.services);
  assert.equal(f.runs.get(id)!.status, 'failed');
  assert.deepEqual(JSON.parse(String(f.runs.get(id)!.checkpoint)), { version: 1, bodyReads: 24, failedReads: 12 });
  await assert.rejects(setStrictReadRunState({ ...p, userId: 99 }, id, 'failed', { bodyReads: 0, failedReads: 0 }, f.services), /READ_RUN_REQUIRED/);
});

test('Drive evidence round trip rechecks current membership, account fingerprint and hash', async t => {
  flags(t);
  const f = fixture(); t.after(() => f.db.destroy());
  const e = await appendConnectorEvidence(p, driveEvidence(), contract().expiresAt, f.services);
  assert.deepEqual(await getConnectorEvidence(p, e.sourceId, f.services), e);
  const { scope: _scope, excerpt: _excerpt, ...publicFields } = e;
  const citation: ConnectorCitation = publicFields;
  assert(!('scope' in citation)); assert(!('excerpt' in citation));
  f.state.resourceIds = [];
  await assert.rejects(getConnectorEvidence(p, e.sourceId, f.services), /RESOURCE_NOT_GRANTED/);
  f.state.resourceIds = ['file']; f.state.fingerprint = 'changed';
  await assert.rejects(getConnectorEvidence(p, e.sourceId, f.services), /BINDING_SCOPE_CHANGED/);
  f.state.fingerprint = 'fingerprint';
  const row = f.evidence.get(e.sourceId)!;
  row.record = JSON.stringify({ ...e, excerpt: 'tampered' });
  await assert.rejects(getConnectorEvidence(p, e.sourceId, f.services), /INVALID_EVIDENCE_RECORD/);
  row.record = JSON.stringify(e); row.expires_at = new Date(0).toISOString();
  await assert.rejects(getConnectorEvidence(p, e.sourceId, f.services), /EVIDENCE_NOT_FOUND/);
});

test('evidence rejects fabricated connections, provider mismatch, metadata, missing bodies and non-exact resources', async t => {
  flags(t);
  const f = fixture(); t.after(() => f.db.destroy());
  const e = driveEvidence();
  const invalid = [
    { ...e, scope: { ...e.scope, connectionId: 'fabricated' } },
    { ...e, provider: 'notion' }, { ...e, provider: 'onedrive' }, { ...e, transport: 'notion_mcp' },
    { ...e, coverage: 'metadata' }, { ...e, coverage: 'property' }, { ...e, excerpt: '' },
    { ...e, contentHash: '0'.repeat(64) }, { ...e, resourceId: 'https://drive.google.com/file/d/file/view' },
    { ...e, scope: { ...e.scope, grantRevision: 2 } },
    { ...e, scope: { ...e.scope, userId: 99 } },
  ];
  for (const input of invalid) await assert.rejects(appendConnectorEvidence(p, input as Omit<SourceEvidence, 'sourceId'>, contract().expiresAt, f.services));
  assert.equal(f.evidence.size, 0);
});

test('Notion evidence uses exact live read binding without changing authoring scope checks', async t => {
  flags(t);
  const f = fixture(); t.after(() => f.db.destroy());
  const e = { ...driveEvidence(), provider: 'notion' as const, transport: 'notion_mcp' as const, scope, resourceId: 'page', coverage: 'partial' as const };
  const record = await appendConnectorEvidence(p, e, contract().expiresAt, f.services);
  await getConnectorEvidence(p, record.sourceId, f.services);
  await assert.rejects(appendConnectorEvidence(p, { ...e, resourceId: 'page-linked' }, contract().expiresAt, f.services), /RESOURCE_NOT_GRANTED/);
  f.state.live = false;
  await assert.rejects(getConnectorEvidence(p, record.sourceId, f.services), /BINDING_SCOPE_CHANGED/);
});

const testUrl = process.env.HOSTED_CONNECTOR_TEST_DATABASE_URL;
test('opt-in PostgreSQL: concurrent migration replay, turn ownership FK, status and replay constraints', { skip: !testUrl }, async () => {
  const schema = `strict_reads_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString: testUrl, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: new Pool({ connectionString: testUrl,
    options: `-c search_path=${schema}`, max: 3 }) }) });
  try {
    await sql.raw(`CREATE TABLE _migrations(id TEXT PRIMARY KEY);
      CREATE TABLE chat_source_turns(id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
        UNIQUE(id,owner_id,organization_id));
      INSERT INTO chat_source_turns VALUES('turn',1,2),('turn2',1,2);`).execute(db);
    await Promise.all([migrateStrictSourceReads(db), migrateStrictSourceReads(db)]);
    await migrateStrictSourceReads(db);
    const applied = await sql<{ n: string }>`SELECT COUNT(*) AS n FROM _migrations WHERE id = ${STRICT_SOURCE_READS_MIGRATION_ID}`.execute(db);
    assert.equal(Number(applied.rows[0].n), 1);
    const row = { id: 'run', turn_id: 'turn', owner_id: 1, organization_id: 2, submission_id: 'submission', contract: '{}', checkpoint: null };
    await db.insertInto('strict_source_read_runs').values(row).execute();
    await assert.rejects(db.insertInto('strict_source_read_runs').values({ ...row, id: 'wrong-owner', owner_id: 99 }).execute());
    await assert.rejects(db.insertInto('strict_source_read_runs').values({ ...row, id: 'replay' }).execute());
    await assert.rejects(sql`UPDATE strict_source_read_runs SET status = 'uncertain'`.execute(db));
    await sql`DELETE FROM chat_source_turns WHERE id = 'turn'`.execute(db);
    assert.equal((await db.selectFrom('strict_source_read_runs').selectAll().execute()).length, 0);
  } finally { await db.destroy(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
});
