/* Diagnostic-only: run with `npx tsx scripts/debug-source-policy-review.cjs`.
 * No network, production database, or environment files are used.
 * SELECT-only repository functions execute against Node's in-memory SQLite.
 * This validates authorization logic, NOT PostgreSQL migrations/concurrency.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const ts = require('typescript');
const { DatabaseSync } = require('node:sqlite');
const { Kysely, SqliteDialect } = require('kysely');
const { NextRequest } = require('next/server');
const { strictChatGate } = require('../src/lib/connectors/strict-chat.ts');
const policy = require('../src/lib/connectors/hosted-policy.ts');
const { readBinding, selectedPolicy } = require('../src/lib/connectors/knowledge-test-fixtures.ts');
const originalEnv = { ...process.env };
Object.assign(process.env, { DATABASE_PROVIDER: 'postgres', MCP_ENABLED: 'true',
  HOSTED_KB_ENABLED: 'true', CONNECTOR_AUTHORITY_ENABLED: 'true' });

function log(probe, result) {
  console.log('[source-policy-debug]', JSON.stringify({ probe, ...result }));
}

// Compile the unchanged source, substituting only its DB boundary.
function loadWithDb(relative, db, replacements = {}) {
  const filename = path.resolve(__dirname, '..', relative);
  const localRequire = createRequire(filename);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const injectedRequire = name => Object.hasOwn(replacements, name) ? replacements[name] : name.endsWith('/kysely')
    ? { getDb: async () => db, getReadyDb: async () => db }
    : localRequire(name);
  new Function('require', 'module', 'exports', output)(injectedRequire, module, module.exports);
  return module.exports;
}

async function outcome(operation) {
  try { return { value: await operation() }; }
  catch (error) { return { code: error.code || error.message }; }
}

async function probeAutoLoadFailure() {
  // Minimal deterministic hook driver: not a browser/React integration test.
  // Runs the actual hook and coordinator through mount, fetch completion, render.
  const slots = [];
  const effects = [];
  let cursor = 0;
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
    },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useCallback(callback) { return callback; },
    useEffect(effect) { const index = cursor++; if (!(index in slots)) { slots[index] = true; effects.push(effect); } },
  };
  const previousFetch = global.fetch;
  const cleanups = [];
  global.fetch = async url => url === '/api/connectors/sources'
    ? Response.json({ providers: [], bindings: [] })
    : Response.json({ code: 'TEMPORARY_FAILURE' }, { status: 500 });
  try {
    const hook = loadWithDb('src/hooks/useThreadSources.ts', null, { react });
    hook.useThreadSources('existing-thread', true);
    for (const effect of effects) { const cleanup = effect(); if (cleanup) cleanups.push(cleanup); }
    for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
    cursor = 0;
    const result = hook.useThreadSources('existing-thread', true);
    log('auto-chat-source-settings-failure', { mode: result.selection.policy.mode,
      capabilitiesLoaded: !!result.availability, blocked: result.blocked, loadError: result.loadError });
    assert.equal(result.selection.policy.mode, 'auto');
    assert.equal(result.blocked, false);
    assert.deepEqual(await result.prepareSubmission('existing-thread'), {});
  } finally {
    for (const cleanup of cleanups) cleanup();
    global.fetch = previousFetch;
  }
}

async function main() {
  const sqlite = new DatabaseSync(':memory:');
  // Kysely expects better-sqlite3's array bindings and reader property.
  const adapter = {
    close: () => sqlite.close(),
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      return { reader: statement.columns().length > 0,
        all: parameters => statement.all(...parameters),
        run: parameters => statement.run(...parameters),
        iterate: parameters => statement.iterate(...parameters) };
    },
  };
  const db = new Kysely({ dialect: new SqliteDialect({ database: adapter }) });
  sqlite.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, role TEXT, active_organization_id INTEGER);
    CREATE TABLE organizations (id INTEGER PRIMARY KEY, status TEXT);
    CREATE TABLE organization_memberships (user_id INTEGER, organization_id INTEGER, role TEXT, status TEXT);
    CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT, organization_id INTEGER, created_by TEXT);
    CREATE TABLE super_user_categories (user_id INTEGER, category_id INTEGER);
    CREATE TABLE user_subscriptions (user_id INTEGER, category_id INTEGER, is_active INTEGER);
    INSERT INTO organizations VALUES (9, 'active'), (10, 'active');
    INSERT INTO users VALUES (7, 'reader@example.test', 'user', NULL), (8, 'root@example.test', 'super_admin', 9);
    INSERT INTO organization_memberships VALUES (7, 9, 'member', 'active');
    INSERT INTO categories VALUES (2, 'Approved knowledge', 9, 'root@example.test');
    INSERT INTO user_subscriptions VALUES (7, 2, 1);
  `);
  try {
    const legacy = loadWithDb('src/lib/org-membership.ts', db);
    const reads = loadWithDb('src/lib/db/compat/knowledge-read.ts', db);
    const hosted = loadWithDb('src/lib/db/compat/mcp-connections.ts', db);
    for (const [label, email] of [['membership-without-explicit-selection', 'reader@example.test'],
      ['super-admin-without-membership-row', 'root@example.test']]) {
      const ordinaryChat = await legacy.resolveUserOrganizationId({ email }, db);
      const hostedResult = await outcome(() => hosted.resolveHostedPrincipal(email));
      const policyResult = await outcome(() => reads.resolveSourcePolicyPrincipal(email));
      log(label, { ordinaryChatOrg: ordinaryChat, hosted: hostedResult, threadPolicy: policyResult });
      assert.equal(ordinaryChat, 9);
      assert.equal(hostedResult.value.organizationId, 9);
      assert.equal(policyResult.value.organizationId, 9);
    }
    sqlite.exec('UPDATE users SET active_organization_id = 9 WHERE id = 7');
    const principal = await hosted.resolveHostedPrincipal('reader@example.test');
    const categories = await reads.listKnowledgeCategories(principal);
    const subscribedRead = await outcome(() => reads.assertKnowledgeCategory(principal, 2));
    log('ordinary-subscribed-user', { principal, categories, subscribedRead });
    assert.deepEqual(categories.map(row => ({ ...row })), [{ id: 2, name: 'Approved knowledge' }]);
    assert.equal(subscribedRead.code, undefined);
    const crossOrg = await outcome(() => reads.assertKnowledgeCategory({ userId: 7, organizationId: 10 }, 2));
    log('cross-organization-category-denied', crossOrg);
    assert.equal(crossOrg.code, 'ACTIVE_ORGANIZATION_REQUIRED');
  } finally { await db.destroy(); }

  const snapshot = { policy: selectedPolicy, revision: 3, bindingId: 'binding' };
  let providerReads = 0;
  const services = {
    getCurrentUser: async () => ({ id: 'reader@example.test', email: 'reader@example.test' }),
    lookupThreadSourcePolicy: async () => snapshot,
    knowledgeRequestPrincipal: async () => readBinding.scope,
    getThreadSourcePolicy: async () => snapshot,
    getThread: async () => ({ categories: [{ id: 2 }] }),
    assertKnowledgeBindingLive: async () => ({ id: 'binding', revision: 1, contract: readBinding }),
    getEffectiveModelForThread: async () => 'auto',
    claimStrictSourceTurn: async () => { throw new Error('Probe must stop before turn mutation'); },
    readExplicitNotionPage: async () => { providerReads++; throw new Error('Unexpected provider call'); },
  };
  const body = { threadId: 'thread', message: 'What is the budget?', sourcePolicy: selectedPolicy,
    sourcePolicyRevision: 3, submissionId: '12345678-1234-1234-1234-123456789012',
    mode: 'normal', webSearchEnabled: false };
  for (const message of ['What is the budget?', 'When did we update the policy?', 'What does the release say about the edit menu?']) {
    const response = await strictChatGate(new NextRequest('https://app.example.test/api/chat', { method: 'POST' }),
      { ...body, message }, false, services);
    const result = await response.json();
    log('strict-preflight', { message, status: response.status, code: result.code, providerReads });
    assert.equal(response.status, 422);
    assert.equal(result.code, 'STRICT_MODEL_UNSUPPORTED');
  }
  process.env.HOSTED_KB_ENABLED = 'false';
  process.env.CONNECTOR_AUTHORITY_ENABLED = 'false';
  const ordinary = await strictChatGate(new NextRequest('https://app.example.test/api/chat'),
    { threadId: 'thread', message: 'Ordinary chat', sourcePolicy: { version: 1, mode: 'auto', webEnabled: true } },
    false, { ...services, lookupThreadSourcePolicy: async () => null });
  assert.equal(ordinary, null);
  log('flags-off-ordinary-chat', { fallsThroughToLegacy: ordinary === null });
  const locked = await strictChatGate(new NextRequest('https://app.example.test/api/chat'), body, false, services);
  assert.equal(locked.status, 503);
  log('flags-off-saved-selected', { status: locked.status, result: await locked.json() });
  await probeAutoLoadFailure();
  log('complete', { providerReads, externalRequests: 0, productionDatabaseConnections: 0 });
}

main().catch(error => { console.error('[source-policy-debug] FAILED', error); process.exitCode = 1; })
  .finally(() => { process.env = originalEnv; });
