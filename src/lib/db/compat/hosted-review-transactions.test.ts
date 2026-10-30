import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler,
  type CompiledQuery, type DatabaseConnection, type Driver, type QueryResult } from 'kysely';
import type { DB } from '../db-types';
import { beginMcpConnection, consumeMcpPending, connectionSecretContext, type McpConnection } from './mcp-connections';
import { sealConnectorSecret } from '@/lib/connectors/hosted-policy';
import { reserveNotionDraftTarget } from './notion-authoring';

let env: NodeJS.ProcessEnv;
beforeEach(() => {
  env = { ...process.env };
  Object.assign(process.env, { DATABASE_PROVIDER: 'postgres', HOSTED_KB_ENABLED: 'true', MCP_ENABLED: 'true', DATA_SOURCE_ENCRYPTION_KEY: '12'.repeat(32) });
});
afterEach(() => { process.env = env; });

// Real PostgreSQL query compiler, simulated transactional state. Not a lock-engine test.
function fixture<S>(initial: S, query: (state: S, q: CompiledQuery) => unknown[]) {
  let visible = structuredClone(initial);
  let pending = visible;
  const queries: CompiledQuery[] = [];
  const events: string[] = [];
  const connection: DatabaseConnection = {
    async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
      queries.push(q);
      if (q.sql.includes('from "users"')) return { rows: [{ id: 1, email: 'actor@example.test', role: 'user', active_organization_id: 2 }] as R[] };
      if (q.sql.includes('from "organization_memberships"')) return { rows: [{ organization_id: 2, role: 'member', status: 'active' }] as R[] };
      if (q.sql.includes('from "organizations"')) return { rows: [{ id: 2 }] as R[] };
      return { rows: query(pending, q) as R[], numAffectedRows: BigInt(1) };
    },
    async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> { throw new Error('unused'); },
  };
  const driver: Driver = {
    async init() {}, async destroy() {}, async acquireConnection() { return connection; }, async releaseConnection() {},
    async beginTransaction() { events.push('begin'); pending = structuredClone(visible); },
    async commitTransaction() { events.push('commit'); visible = pending; },
    async rollbackTransaction() { events.push('rollback'); pending = visible; },
  };
  const db = new Kysely<DB>({ dialect: { createDriver: () => driver, createAdapter: () => new PostgresAdapter(),
    createQueryCompiler: () => new PostgresQueryCompiler(), createIntrospector: db => new PostgresIntrospector(db) } });
  return { db, queries, events, visible: () => structuredClone(visible) };
}
const p = { userId: 1, organizationId: 2 };
const current = { id: 'connection', owner_id: 1, organization_id: 2, generation: 7, token_revision: 3,
  status: 'connected', grant_ciphertext: 'working-encrypted-grant', remote_user_id: 'remote', remote_workspace_id: 'workspace' } as McpConnection;

test('reconnect reset and pending save are atomic; stale generation/foreign owner cannot reset a connection', async () => {
  for (const outcome of ['success', 'pending-failure', 'disconnect', 'foreign'] as const) {
    const row = { ...current, ...(outcome === 'disconnect' ? { generation: 8, status: 'disconnected' as const, grant_ciphertext: null } : {}),
      ...(outcome === 'foreign' ? { owner_id: 99 } : {}) };
    const h = fixture({ row, pendingSaved: false }, (state, q) => {
      if (q.sql.startsWith('SELECT pg_advisory') || q.sql.startsWith('delete')) return [];
      if (q.sql.includes('count(*)')) return [{ n: 0 }];
      if (q.sql.startsWith('update "mcp_connections"')) {
        // Verify the exact CAS and actor predicates are emitted by production code.
        for (const [column, expected] of Object.entries({ id: current.id, owner_id: p.userId, organization_id: p.organizationId, generation: current.generation, token_revision: current.token_revision })) {
          const match = q.sql.match(new RegExp(`"${column}" = \\$(\\d+)`, 'g'))!.at(-1)!;
          assert.equal(q.parameters[Number(match.match(/\$(\d+)/)![1]) - 1], expected);
        }
        if (state.row.generation !== current.generation || state.row.owner_id !== p.userId) return [];
        state.row = { ...state.row, status: 'pending', generation: state.row.generation + 1, grant_ciphertext: null };
        return [state.row];
      }
      if (q.sql.startsWith('insert into "mcp_oauth_pending"')) {
        if (outcome === 'pending-failure') throw new Error('pending storage failed');
        state.pendingSaved = true; return [];
      }
      assert.fail(q.sql);
    });
    const start = () => beginMcpConnection(p, { existing: current, registration: {}, context: {}, stateHash: 'state', sessionHash: 'session' }, async () => h.db);
    if (outcome === 'success') {
      const result = await start(); assert.equal(result.generation, 8);
      assert.equal(h.visible().row.grant_ciphertext, null); assert.equal(h.visible().pendingSaved, true);
      assert.equal(h.events.at(-1), 'commit');
    } else {
      await assert.rejects(start(), outcome === 'pending-failure' ? /pending storage failed/ : /CONNECTION_BUSY_OR_MISSING/);
      assert.deepEqual(h.visible(), { row, pendingSaved: false }); assert.equal(h.events.at(-1), 'rollback');
    }
    await h.db.destroy();
  }
});

test('target reservation resolves only the target conflict and never swallows unrelated unique failures', async () => {
  for (const outcome of ['acquired', 'conflict', 'other-unique'] as const) {
    const h = fixture({}, (_state, q) => {
      assert.match(q.sql, /on conflict \("connection_id", "target_id"\) do nothing returning "task_id"$/);
      if (outcome === 'other-unique') throw Object.assign(new Error('unrelated unique'), { code: '23505' });
      return outcome === 'acquired' ? [{ task_id: 'operation' }] : [];
    });
    const reserve = () => reserveNotionDraftTarget(h.db, p, 'connection', 'root', 'operation');
    if (outcome === 'acquired') await reserve();
    else await assert.rejects(reserve(), outcome === 'conflict' ? /DRAFT_TARGET_UNSETTLED/ : /unrelated unique/);
    await h.db.destroy();
  }
});

test('OAuth pending is one-use and session/actor fenced; disconnected generation cannot consume credentials', async () => {
  for (const stale of [false, true]) {
    const context = { verifier: 'private-verifier' };
    const h = fixture({ consumed: false, ciphertext: sealConnectorSecret(context, connectionSecretContext(p, current.id, 'state')) }, (state, q) => {
      if (q.sql.includes('from "mcp_oauth_pending"')) {
        for (const column of ['state_hash', 'session_hash', 'owner_id', 'organization_id', 'expires_at', 'consumed_at']) assert(q.sql.includes(`"${column}"`));
        assert(q.sql.endsWith('for update'));
        return state.consumed ? [] : [{ connection_id: current.id, generation: current.generation, context_ciphertext: state.ciphertext }];
      }
      if (q.sql.startsWith('update "mcp_oauth_pending"')) {
        state.consumed = true; state.ciphertext = ''; return [];
      }
      if (q.sql.includes('from "mcp_connections" as "c"')) return [{ ...current, status: stale ? 'disconnected' : 'pending', generation: current.generation + (stale ? 1 : 0) }];
      assert.fail(q.sql);
    });
    const consume = () => consumeMcpPending<typeof context>(p, 'state', 'session', async () => h.db);
    if (stale) await assert.rejects(consume(), /STALE_CONNECTION/);
    else assert.deepEqual((await consume()).context, context);
    assert.equal(h.visible().consumed, true); assert.equal(h.visible().ciphertext, '');
    await assert.rejects(consume(), /INVALID_OAUTH_STATE/);
    await h.db.destroy();
  }
});
