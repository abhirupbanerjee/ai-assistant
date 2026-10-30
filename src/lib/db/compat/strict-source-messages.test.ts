import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler,
  type CompiledQuery, type DatabaseConnection, type Driver, type QueryResult } from 'kysely';
import type { DB } from '../db-types';
import type { Message } from '@/types';
import { HostedConnectorError } from '@/lib/connectors/hosted-policy';
import { createStrictSourceMessageRepository, type StrictSourceMessageGuard } from './strict-source-messages';

let env: NodeJS.ProcessEnv;
beforeEach(() => {
  env = { ...process.env };
  Object.assign(process.env, { DATABASE_PROVIDER: 'postgres', MCP_ENABLED: 'true', HOSTED_KB_ENABLED: 'true' });
});
afterEach(() => { process.env = env; });

const assistant: Message = { id: 'answer', role: 'assistant', content: 'Private buffered answer', timestamp: new Date(),
  sources: [], metadata: { sourceTurnId: 'turn' } };
type StoredMessage = { id: string; thread_id: string; created_at: string; content?: string; sources_json?: string; metadata_json?: string };
type State = { messages: StoredMessage[]; checkpoint?: string; outputs: { thread_id: string; message_id: string | null }[] };

/** Real Kysely/Postgres SQL compilation with a transactional, in-memory driver.
 * This verifies boundaries and emitted locks, not PostgreSQL's lock implementation.
 * It never creates a pool, connects to a URL, or runs startup migrations. */
function harness(providers: ('notion' | 'google_drive' | 'onedrive')[] = ['google_drive']) {
  const queries: CompiledQuery[] = [];
  const events: string[] = [];
  const guard: StrictSourceMessageGuard = { principal: { userId: 7, organizationId: 9 }, revision: 3,
    policy: { version: 1, mode: 'selected', sources: providers, webEnabled: false },
    providerBindings: Object.fromEntries(providers.map(p => [p, `${p}-binding`])),
    assertLive: async () => { events.push('live'); } };
  const control = { owned: true, active: true, category: true, binding: true, credential: true,
    role: 'user', activeOrganizationId: 9 as number | null, membership: true, organization: true, subscribed: true,
    connectionChanged: false, revision: 3, policy: JSON.stringify(guard.policy),
    providerBindings: JSON.stringify(guard.providerBindings), failDelete: false, failInsert: false, failCheckpoint: false };
  let committed: State = { messages: [
    { id: 'a', thread_id: 'thread', created_at: '2026-01-01' },
    { id: 'b', thread_id: 'thread', created_at: '2026-01-01' },
    { id: 'c', thread_id: 'thread', created_at: '2026-01-02' },
    { id: 'foreign', thread_id: 'other', created_at: '2026-01-01' },
  ], outputs: [{ thread_id: 'thread', message_id: 'b' }, { thread_id: 'other', message_id: 'foreign' }] };
  let pending: State | undefined;
  const connection: DatabaseConnection = {
    async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
      assert.ok(pending, 'every query must be in the transaction');
      queries.push(query);
      const sql = query.sql;
      const params = query.parameters;
      let rows: unknown[] = [];
      let numAffectedRows: bigint | undefined;
      if (sql.startsWith('select') && sql.includes('from "threads"')) rows = control.owned ? [{ id: 'thread' }] : [];
      else if (sql.includes('from "users"')) rows = control.active ? [{ id: 7, email: 'actor@example.test', role: control.role, active_organization_id: control.activeOrganizationId }] : [];
      else if (sql.includes('from "organization_memberships"')) rows = control.membership ? [{ organization_id: 9, role: 'member', status: 'active' }] : [];
      else if (sql.includes('from "organizations"')) rows = control.organization ? [{ id: params[0] }] : [];
      else if (sql.includes('from "categories"')) rows = [{ id: 2, created_by: 'actor@example.test' }];
      else if (sql.includes('from "user_subscriptions"')) rows = control.subscribed ? [{ category_id: 2 }] : [];
      else if (sql.includes('from "thread_source_policies"')) rows = [{ revision: control.revision, policy: control.policy,
        provider_bindings: control.providerBindings, binding_id: guard.providerBindings.notion ?? null }];
      else if (sql.includes('from "drive_bindings"')) rows = control.binding ? [{ account_id: 'account', category_id: 2,
        provider: params.includes('onedrive-binding') ? 'onedrive' : 'google_drive' }] : [];
      else if (sql.includes('from "user_connected_accounts"') || sql.includes('from "mcp_connections"')) rows = control.credential ? [{ id: 'credential' }] : [];
      else if (sql.includes('from "knowledge_bindings"')) rows = control.binding ? [{ connection_id: control.connectionChanged && sql.includes('for share') ? 'changed' : 'connection',
        contract: JSON.stringify({ scope: { categoryId: 2 } }) }] : [];
      else if (sql.includes('from "thread_categories"')) rows = control.category ? [{ category_id: 2 }] : [];
      else if (sql.startsWith('select') && sql.includes('from "messages"')) {
        rows = pending.messages.filter(m => m.thread_id === params[0]).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      } else if (sql.startsWith('update "thread_outputs"')) {
        events.push('detach');
        for (const output of pending.outputs) {
          if (output.thread_id === params[1] && params.slice(2).includes(output.message_id)) output.message_id = null;
        }
        numAffectedRows = BigInt(1);
      } else if (sql.startsWith('delete from "messages"')) {
        events.push('delete');
        if (control.failDelete) throw new Error('delete failed');
        const count = pending.messages.length;
        pending.messages = pending.messages.filter(m => m.thread_id !== params[0] || !params.slice(1).includes(m.id));
        numAffectedRows = BigInt(count - pending.messages.length);
      } else if (sql.startsWith('insert into "messages"')) {
        events.push('insert');
        if (control.failInsert) throw new Error('insert failed');
        const columns = sql.match(/\((.*?)\) values/)![1].split(', ').map(c => c.replaceAll('"', ''));
        pending.messages.push({ ...Object.fromEntries(columns.map((c, i) => [c, params[i]])), created_at: '2026-02-01' } as StoredMessage);
        numAffectedRows = BigInt(1);
      } else if (sql.startsWith('update "chat_source_turns"')) {
        events.push('checkpoint');
        if (control.failCheckpoint) throw new Error('checkpoint failed');
        pending.checkpoint = String(params[0]); rows = [{ id: 'turn' }];
      } else assert.fail(`Unexpected query: ${sql}`);
      return { rows: rows as R[], numAffectedRows };
    },
    async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> { throw new Error('not used'); },
  };
  const driver: Driver = {
    async init() {}, async destroy() {}, async acquireConnection() { return connection; }, async releaseConnection() {},
    async beginTransaction() { events.push('begin'); pending = structuredClone(committed); },
    async commitTransaction() { events.push('commit'); committed = pending!; pending = undefined; },
    async rollbackTransaction() { events.push('rollback'); pending = undefined; },
  };
  const db = new Kysely<DB>({ dialect: {
    createDriver: () => driver, createAdapter: () => new PostgresAdapter(),
    createQueryCompiler: () => new PostgresQueryCompiler(), createIntrospector: db => new PostgresIntrospector(db),
  } });
  const repository = createStrictSourceMessageRepository(async () => db);
  return { ...repository, guard, control, events, queries, visible: () => structuredClone(committed) };
}

test('assistant stays invisible until final live check and commits its exact payload', async () => {
  const h = harness();
  h.guard.assertLive = async () => {
    h.events.push('live');
    assert.ok(!h.visible().messages.some(m => m.id === assistant.id));
  };
  await h.addStrictSourceAssistantMessage('thread', assistant, h.guard);
  const stored = h.visible().messages.find(m => m.id === assistant.id)!;
  assert.equal(stored.content, assistant.content);
  assert.equal(stored.sources_json, JSON.stringify(assistant.sources));
  assert.equal(stored.metadata_json, JSON.stringify(assistant.metadata));
  assert.deepEqual(h.events, ['begin', 'live', 'insert', 'live', 'commit']);
  assert.match(h.queries[0].sql, /"user_id" = .*"organization_id" = .*for update$/);
  const actor = h.queries.find(q => q.sql.includes('from "users"'))!;
  assert.match(actor.sql, /"active_organization_id"/);
  assert.match(actor.sql, /for share$/);
  assert.deepEqual(actor.parameters, [7]);
  const membership = h.queries.find(q => q.sql.includes('from "organization_memberships"') && q.sql.endsWith('for share'))!;
  assert.deepEqual(membership.parameters, [7, 'active']);
  const organization = h.queries.find(q => q.sql.includes('from "organizations"'))!;
  assert.match(organization.sql, /for share$/);
  assert.deepEqual(organization.parameters, [9, 'active']);
  const subscription = h.queries.find(q => q.sql.includes('from "user_subscriptions"'))!;
  assert.match(subscription.sql, /for share$/);
  assert.deepEqual(subscription.parameters, [7, 2, 1]);
});

for (const code of ['BINDING_SCOPE_CHANGED', 'THREAD_CATEGORY_MISMATCH', 'AUTHORITY_DISABLED', 'ACTIVE_ORGANIZATION_REQUIRED', 'ABORTED']) {
  test(`late ${code} rolls back assistant, never exposing its content`, async () => {
    const h = harness();
    const before = h.visible();
    h.guard.assertLive = async () => {
      assert.deepEqual(h.visible(), before);
      if (h.events.includes('insert')) throw new HostedConnectorError(code);
    };
    await assert.rejects(h.addStrictSourceAssistantMessage('thread', assistant, h.guard), { code });
    assert.deepEqual(h.visible(), before);
    assert.deepEqual(h.events, ['begin', 'insert', 'rollback']);
  });
}

test('truncation uses timestamp/id anchor order and commits detachment and deletion together', async () => {
  const h = harness();
  const before = h.visible();
  h.guard.assertLive = async () => { h.events.push('live'); assert.deepEqual(h.visible(), before); };
  assert.equal(await h.deleteStrictSourceMessagesFromPoint('thread', 'b', h.guard), 2);
  assert.deepEqual(h.visible().messages.map(m => m.id), ['a', 'foreign']);
  assert.deepEqual(h.visible().outputs, [{ thread_id: 'thread', message_id: null }, { thread_id: 'other', message_id: 'foreign' }]);
  assert.deepEqual(h.events, ['begin', 'live', 'detach', 'delete', 'live', 'commit']);
  assert.match(h.queries.find(q => q.sql.includes('from "messages"'))!.sql, /order by "created_at" asc, "id" asc$/);
});

test('revocation after truncation restores both messages and detached outputs', async () => {
  const h = harness();
  const before = h.visible();
  h.guard.assertLive = async () => { if (h.events.includes('delete')) throw new HostedConnectorError('SOURCE_POLICY_STALE'); };
  await assert.rejects(h.deleteStrictSourceMessagesFromPoint('thread', 'b', h.guard), { code: 'SOURCE_POLICY_STALE' });
  assert.deepEqual(h.visible(), before);
  assert.deepEqual(h.events, ['begin', 'detach', 'delete', 'rollback']);
});

test('delete failure after detachment rolls back the output update', async () => {
  const h = harness(); const before = h.visible(); h.control.failDelete = true;
  await assert.rejects(h.deleteStrictSourceMessagesFromPoint('thread', 'b', h.guard), /delete failed/);
  assert.deepEqual(h.visible(), before);
  assert.equal(h.events.at(-1), 'rollback');
});

for (const anchor of ['missing', 'foreign']) {
  test(`absent/foreign anchor ${anchor} is a guarded no-op`, async () => {
    const h = harness(); const before = h.visible();
    assert.equal(await h.deleteStrictSourceMessagesFromPoint('thread', anchor, h.guard), 0);
    assert.deepEqual(h.visible(), before);
    assert.deepEqual(h.events, ['begin', 'live', 'live', 'commit']);
  });
}

for (const [name, change, code] of [
  ['ownership', { owned: false }, 'THREAD_NOT_FOUND'],
  ['active organization', { active: false }, 'ACTIVE_ORGANIZATION_REQUIRED'],
  ['revoked membership', { membership: false }, 'ACTIVE_ORGANIZATION_REQUIRED'],
  ['inactive organization', { organization: false }, 'ACTIVE_ORGANIZATION_REQUIRED'],
  ['revoked subscription', { subscribed: false }, 'CATEGORY_GRANT_FORBIDDEN'],
  ['super-admin switched organization', { role: 'super_admin', activeOrganizationId: 10, membership: false }, 'ACTIVE_ORGANIZATION_REQUIRED'],
  ['revision', { revision: 4 }, 'SOURCE_POLICY_STALE'],
  ['policy digest', { policy: JSON.stringify({ version: 1, mode: 'auto', webEnabled: true }) }, 'SOURCE_POLICY_STALE'],
  ['provider bindings', { providerBindings: JSON.stringify({ google_drive: 'replacement' }) }, 'SOURCE_POLICY_STALE'],
  ['category', { category: false }, 'THREAD_CATEGORY_MISMATCH'],
  ['binding', { binding: false }, 'DRIVE_BINDING_NOT_FOUND'],
  ['credential', { credential: false }, 'DRIVE_RECONNECT_REQUIRED'],
] as const) {
  test(`changed ${name} rejects before either mutation`, async () => {
    for (const operation of ['add', 'truncate']) {
      const h = harness(); const before = h.visible(); Object.assign(h.control, change);
      const result = operation === 'add' ? h.addStrictSourceAssistantMessage('thread', assistant, h.guard)
        : h.deleteStrictSourceMessagesFromPoint('thread', 'b', h.guard);
      await assert.rejects(result, { code });
      assert.deepEqual(h.visible(), before);
      assert.deepEqual(h.events, ['begin', 'rollback']);
    }
  });
}

test('exact live callback can reject before insertion, even with a valid saved snapshot', async () => {
  const h = harness();
  h.guard.assertLive = async () => { throw new HostedConnectorError('BINDING_REVISION_CHANGED'); };
  await assert.rejects(h.addStrictSourceAssistantMessage('thread', assistant, h.guard), { code: 'BINDING_REVISION_CHANGED' });
  assert.deepEqual(h.events, ['begin', 'rollback']);
});

test('all selected binding/account/MCP rows are shared-locked before mutation', async () => {
  const h = harness(['notion', 'google_drive', 'onedrive']);
  await h.addStrictSourceAssistantMessage('thread', assistant, h.guard);
  for (const table of ['thread_source_policies', 'drive_bindings', 'user_connected_accounts', 'mcp_connections', 'knowledge_bindings', 'thread_categories']) {
    assert.ok(h.queries.some(q => q.sql.includes(`from "${table}"`) && q.sql.endsWith('for share')), table);
  }
  const mcp = h.queries.findIndex(q => q.sql.includes('from "mcp_connections"'));
  const binding = h.queries.findIndex(q => q.sql.includes('from "knowledge_bindings"') && q.sql.endsWith('for share'));
  assert.ok(mcp < binding, 'connection-before-binding matches the binding updater');
  assert.equal(h.queries.at(-1)!.sql.startsWith('insert'), true);
});

for (const representation of ['membership fallback', 'implicit super-admin']) {
  test(`final persistence supports ${representation} for all selected providers`, async () => {
    const h = harness(['notion', 'google_drive', 'onedrive']);
    if (representation === 'membership fallback') h.control.activeOrganizationId = null;
    else { h.control.role = 'super_admin'; h.control.membership = false; }
    await h.addStrictSourceAssistantMessage('thread', assistant, h.guard);
    assert.ok(h.visible().messages.some(m => m.id === assistant.id));
    assert.equal(h.events.at(-1), 'commit');
  });
}

test('Notion connection rebind during lock acquisition rejects without mutation', async () => {
  const h = harness(['notion']); h.control.connectionChanged = true;
  await assert.rejects(h.addStrictSourceAssistantMessage('thread', assistant, h.guard), { code: 'BINDING_SCOPE_CHANGED' });
  assert.deepEqual(h.events, ['begin', 'rollback']);
});

test('invalid guard and non-assistant writes fail closed before accessing storage', async () => {
  const h = harness();
  await assert.rejects(h.addStrictSourceAssistantMessage('thread', { ...assistant, role: 'user' }, h.guard), { code: 'ASSISTANT_MESSAGE_REQUIRED' });
  await assert.rejects(h.addStrictSourceAssistantMessage('thread', assistant, { ...h.guard, revision: 0 }), { code: 'SOURCE_POLICY_STALE' });
  await assert.rejects(h.addStrictSourceAssistantMessage('thread', assistant, { ...h.guard, principal: { userId: 0, organizationId: 9 } }), { code: 'PRINCIPAL_REQUIRED' });
  process.env.DATABASE_PROVIDER = 'sqlite';
  await assert.rejects(h.addStrictSourceAssistantMessage('thread', assistant, h.guard), { code: 'POSTGRES_REQUIRED' });
  assert.deepEqual(h.events, []);
});

test('insert failure rolls back without performing a post-insert live check', async () => {
  const h = harness(); const before = h.visible(); h.control.failInsert = true;
  await assert.rejects(h.addStrictSourceAssistantMessage('thread', assistant, h.guard), /insert failed/);
  assert.deepEqual(h.visible(), before);
  assert.deepEqual(h.events, ['begin', 'live', 'insert', 'rollback']);
});

test('assistant answer and replay checkpoint commit together; checkpoint failure rolls back both', async () => {
  for (const fail of [false, true]) {
    const h = harness();
    h.guard.checkpoint = { turnId: 'turn', requestDigest: 'a'.repeat(64), output: { message: assistant, userMessageId: 'user', model: 'model' } };
    h.control.failCheckpoint = fail;
    if (fail) {
      await assert.rejects(h.addStrictSourceAssistantMessage('thread', assistant, h.guard), /checkpoint failed/);
      assert.equal(h.visible().checkpoint, undefined);
      assert(!h.visible().messages.some(m => m.id === assistant.id));
    } else {
      await h.addStrictSourceAssistantMessage('thread', assistant, h.guard);
      assert.equal(JSON.parse(h.visible().checkpoint!).message.id, assistant.id);
      assert(h.visible().messages.some(m => m.id === assistant.id));
    }
    assert.equal(h.events.at(-1), fail ? 'rollback' : 'commit');
  }
});
