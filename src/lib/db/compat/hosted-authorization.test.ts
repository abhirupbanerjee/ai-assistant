import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler,
  type CompiledQuery, type DatabaseConnection, type Driver, type QueryResult } from 'kysely';
import type { DB } from '../db-types';
import { assertCurrentHostedActor, assertHostedCategoryAccess } from './hosted-authorization';
import { getMcpConnection, resolveHostedPrincipal } from './mcp-connections';
import { assertKnowledgeCategory, assertKnowledgeCategoryManagement, listKnowledgeCategories, resolveSourcePolicyPrincipal } from './knowledge-read';
import { saveNotionWriteGrant } from './notion-authoring';
import { readBinding, rootId } from '@/lib/connectors/knowledge-test-fixtures';

let env: NodeJS.ProcessEnv;
beforeEach(() => {
  env = { ...process.env };
  Object.assign(process.env, { DATABASE_PROVIDER: 'postgres', HOSTED_KB_ENABLED: 'true', MCP_ENABLED: 'true',
    CONNECTOR_AUTHORITY_ENABLED: 'true', NOTION_TASK_WRITES_ENABLED: 'true', DATA_SOURCE_ENCRYPTION_KEY: '12'.repeat(32) });
});
afterEach(() => { process.env = env; });

/** Compile production queries, enforcing their actor/org/category predicates in memory.
 * No database pool, migrations or provider calls. This is not a PostgreSQL lock-engine test.
 */
function harness() {
  const state = {
    user: { id: 7, email: 'reader@example.test', role: 'user', active_organization_id: null as number | null },
    memberships: [{ user_id: 7, organization_id: 9, role: 'member', status: 'active' }],
    organizations: [{ id: 9, status: 'active' }, { id: 10, status: 'active' }],
    categories: [{ id: 2, organization_id: 9, name: 'Knowledge', created_by: 'admin@example.test' },
      { id: 3, organization_id: 10, name: 'Foreign', created_by: 'admin@example.test' }],
    subscriptions: [{ user_id: 7, category_id: 2, is_active: 1 }],
    assignments: [] as { user_id: number; category_id: number }[],
    connection: { id: 'connection', owner_id: 7, organization_id: 9, status: 'connected', generation: 1,
      remote_user_id: 'person', remote_workspace_id: 'workspace', refresh_lease: null, expires_at: '2099-01-01T00:00:00Z' },
  };
  const queries: CompiledQuery[] = [];
  const events: string[] = [];
  function matches(row: object, q: CompiledQuery) {
    for (const match of q.sql.matchAll(/(?:"\w+"\.)?"(\w+)" = \$(\d+)/g)) {
      const key = match[1];
      if (key in row && row[key as keyof typeof row] !== q.parameters[Number(match[2]) - 1]) return false;
    }
    return true;
  }
  const connection: DatabaseConnection = {
    async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
      queries.push(q);
      let rows: object[];
      if (q.sql.includes('from "users"')) rows = [state.user];
      else if (q.sql.includes('from "organization_memberships"')) rows = [...state.memberships].sort((a, b) => a.organization_id - b.organization_id);
      else if (q.sql.includes('from "organizations"')) rows = state.organizations;
      else if (q.sql.includes('from "categories"')) {
        rows = state.categories;
        if (q.sql.includes('from "user_subscriptions"')) {
          assert.match(q.sql, /"organization_id" = .*"id" in \(select "category_id"/);
          rows = rows.filter(c => state.subscriptions.some(s => s.category_id === (c as { id: number }).id && matches(s, q)));
        }
      } else if (q.sql.includes('from "user_subscriptions"')) rows = state.subscriptions;
      else if (q.sql.includes('from "super_user_categories"')) rows = state.assignments;
      else if (q.sql.includes('from "mcp_connections"')) rows = [state.connection];
      else if (q.sql.includes('from "knowledge_bindings"')) rows = [{ id: 'binding', owner_id: 7, organization_id: 9,
        connection_id: 'connection', revision: 1, contract: JSON.stringify({ ...readBinding, scope: { ...readBinding.scope, userId: 7, organizationId: 9 } }) }];
      else throw new Error(`Unexpected query: ${q.sql}`);
      return { rows: rows.filter(row => matches(row, q)) as R[] };
    },
    async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> { throw new Error('unused'); },
  };
  const driver: Driver = { async init() {}, async destroy() {}, async acquireConnection() { return connection; }, async releaseConnection() {},
    async beginTransaction() { events.push('begin'); }, async commitTransaction() { events.push('commit'); }, async rollbackTransaction() { events.push('rollback'); } };
  const db = new Kysely<DB>({ dialect: { createDriver: () => driver, createAdapter: () => new PostgresAdapter(),
    createQueryCompiler: () => new PostgresQueryCompiler(), createIntrospector: db => new PostgresIntrospector(db) } });
  return { db, state, queries, events, database: async () => db };
}
const p = { userId: 7, organizationId: 9 };

for (const resolve of [resolveHostedPrincipal, resolveSourcePolicyPrincipal]) {
  test(`${resolve.name}: fallback, explicit selection and implicit super-admin representation agree`, async () => {
    const h = harness();
    assert.deepEqual(await resolve('READER@example.test', h.database), p);
    h.state.memberships.push({ user_id: 7, organization_id: 10, role: 'org_admin', status: 'active' });
    assert.equal((await resolve(h.state.user.email, h.database)).organizationId, 10);
    h.state.memberships[1].role = 'member';
    assert.equal((await resolve(h.state.user.email, h.database)).organizationId, 9);
    h.state.memberships[1].role = 'org_admin';
    h.state.user.active_organization_id = 9;
    assert.deepEqual(await resolve(h.state.user.email, h.database), p);
    h.state.user.active_organization_id = 99; // Invalid selection uses the same deterministic membership fallback.
    assert.equal((await resolve(h.state.user.email, h.database)).organizationId, 10);
    h.state.user.role = 'super_admin'; h.state.user.active_organization_id = 9; h.state.memberships = [];
    assert.deepEqual(await resolve(h.state.user.email, h.database), p);
    h.state.user.active_organization_id = null;
    await assert.rejects(resolve(h.state.user.email, h.database), /ACTIVE_ORGANIZATION_REQUIRED/);
    await h.db.destroy();
  });
}

test('current actors deny wrong org, revoked membership, inactive org, missing user and unsafe default fallback', async () => {
  const h = harness();
  await assert.rejects(assertCurrentHostedActor(h.db, { ...p, organizationId: 10 }), /ACTIVE_ORGANIZATION_REQUIRED/);
  await assert.rejects(assertCurrentHostedActor(h.db, { ...p, userId: 8 }), /ACTIVE_ORGANIZATION_REQUIRED/);
  h.state.memberships[0].status = 'revoked';
  await assert.rejects(resolveHostedPrincipal(h.state.user.email, h.database), /ACTIVE_ORGANIZATION_REQUIRED/);
  h.state.memberships[0].status = 'active'; h.state.organizations[0].status = 'inactive';
  await assert.rejects(assertCurrentHostedActor(h.db, p), /ACTIVE_ORGANIZATION_REQUIRED/);
  h.state.user.role = 'super_admin'; h.state.user.active_organization_id = 9;
  await assert.rejects(assertCurrentHostedActor(h.db, p), /ACTIVE_ORGANIZATION_REQUIRED/);
  await h.db.destroy();
});

test('source-policy principal resolution remains available with hosted authority flags disabled', async () => {
  const h = harness();
  process.env.HOSTED_KB_ENABLED = 'false'; process.env.MCP_ENABLED = 'false'; process.env.CONNECTOR_AUTHORITY_ENABLED = 'false';
  assert.deepEqual(await resolveSourcePolicyPrincipal(h.state.user.email, h.database), p);
  await h.db.destroy();
});

test('MCP access accepts fallback and implicit representation but keeps exact numeric owner/org isolation', async () => {
  const h = harness();
  assert.equal((await getMcpConnection(p, 'connection', h.database)).id, 'connection');
  assert.deepEqual(h.events, ['begin', 'commit']);
  assert.ok(h.queries.some(q => q.sql.includes('from "organization_memberships"') && q.sql.endsWith('for share')));
  h.state.user.role = 'super_admin'; h.state.user.active_organization_id = 9; h.state.memberships = [];
  assert.equal((await getMcpConnection(p, 'connection', h.database)).id, 'connection');
  h.state.connection.owner_id = 8;
  await assert.rejects(getMcpConnection(p, 'connection', h.database), /CONNECTION_NOT_FOUND/);
  h.state.connection.owner_id = 7; h.state.connection.organization_id = 10;
  await assert.rejects(getMcpConnection(p, 'connection', h.database), /CONNECTION_NOT_FOUND/);
  const query = h.queries.find(q => q.sql.includes('from "mcp_connections"'))!;
  assert.match(query.sql, /"c"\."owner_id" = .*"c"\."organization_id" = /);
  assert.deepEqual(query.parameters, ['connection', 7, 9]);
  await h.db.destroy();
});

test('ordinary active subscribers can enumerate and read only current-org categories, never manage', async () => {
  const h = harness();
  await assertKnowledgeCategory(p, 2, h.database);
  assert.equal((await listKnowledgeCategories(p, h.database)).length, 1);
  await assert.rejects(assertKnowledgeCategoryManagement(p, 2, h.database), /CATEGORY_GRANT_FORBIDDEN/);
  h.state.subscriptions.push({ user_id: 7, category_id: 3, is_active: 1 });
  await assert.rejects(assertKnowledgeCategory(p, 3, h.database), /CATEGORY_GRANT_FORBIDDEN/);
  assert.equal((await listKnowledgeCategories(p, h.database)).length, 1);
  h.state.subscriptions[0].is_active = 0;
  await assert.rejects(assertKnowledgeCategory(p, 2, h.database), /CATEGORY_GRANT_FORBIDDEN/);
  assert.deepEqual(await listKnowledgeCategories(p, h.database), []);
  h.state.subscriptions[0] = { user_id: 8, category_id: 2, is_active: 1 };
  await assert.rejects(assertKnowledgeCategory(p, 2, h.database), /CATEGORY_GRANT_FORBIDDEN/);
  await h.db.destroy();
});

test('owning admins and assigned superusers retain management rights without subscription-based escalation', async () => {
  const h = harness();
  for (const role of ['admin', 'super_admin']) {
    h.state.user.role = role; h.state.user.active_organization_id = 9;
    await assert.rejects(assertKnowledgeCategoryManagement(p, 2, h.database), /CATEGORY_GRANT_FORBIDDEN/);
    h.state.categories[0].created_by = h.state.user.email;
    await assertKnowledgeCategoryManagement(p, 2, h.database);
    h.state.categories[0].created_by = 'admin@example.test';
  }
  h.state.user.role = 'superuser';
  await assert.rejects(assertKnowledgeCategoryManagement(p, 2, h.database), /CATEGORY_GRANT_FORBIDDEN/);
  h.state.assignments.push({ user_id: 7, category_id: 2 });
  await assertKnowledgeCategoryManagement(p, 2, h.database);
  await h.db.destroy();
});

test('ordinary subscribed user cannot enable a Notion write grant even with own live binding and explicit root', async () => {
  const h = harness();
  await assert.rejects(saveNotionWriteGrant(p, { bindingId: 'binding', bindingRevision: 1, expectedRevision: 0,
    enabled: true, rootIds: [rootId] }, h.database), /CATEGORY_GRANT_FORBIDDEN/);
  assert.deepEqual(h.events, ['begin', 'rollback']);
  assert.ok(!h.queries.some(q => /^(insert|update)/.test(q.sql)));
  await h.db.destroy();
});

test('locked authorization freezes fallback memberships, active org and read subscription; super-admin needs no membership', async () => {
  const h = harness();
  await h.db.transaction().execute(trx => assertHostedCategoryAccess(trx, p, 2, 'read', true));
  for (const table of ['users', 'organization_memberships', 'organizations', 'categories', 'user_subscriptions']) {
    assert.ok(h.queries.some(q => q.sql.includes(`from "${table}"`) && q.sql.endsWith('for share')), table);
  }
  h.queries.length = 0; h.state.user.role = 'super_admin'; h.state.user.active_organization_id = 9; h.state.memberships = [];
  await h.db.transaction().execute(trx => assertCurrentHostedActor(trx, p, true));
  assert.ok(!h.queries.some(q => q.sql.includes('from "organization_memberships"')));
  assert.ok(h.queries.some(q => q.sql.includes('from "organizations"') && q.sql.endsWith('for share')));
  await h.db.destroy();
});
