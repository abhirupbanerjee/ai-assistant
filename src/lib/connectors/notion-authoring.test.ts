import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Tool, CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { NotionConnection, type NotionSdkClient } from '@/lib/mcp/notion-connection';
import { runNotionDraftTask, type NotionAuthoringRepository } from './notion-authoring';
import { assertDraftGrant, assertDraftThreadPolicy, parseDraftIntent, requireNotionWrites } from './notion-authoring-policy';
import { buildDraftMutation, parseAuthoringPage } from './notion-authoring-adapter';
import { connectorDigest, HostedConnectorError, openConnectorSecret, sealConnectorSecret } from './hosted-policy';
import { readBinding, rootId, selectedPolicy } from './knowledge-test-fixtures';
import type { NotionDraftEnvelope, NotionDraftIntent, NotionDraftReceipt, NotionDraftRecord, NotionWriteGrant } from '@/types/notion-authoring';
import type { MutationOutcome } from '@/types/hosted-connectors';

const childId = 'abcdefab1234123412341234567890ab';
const properties = { type: 'object' as const, properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false };
const tools: Tool[] = [
  { name: 'notion-fetch', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false } },
  { name: 'notion-create-pages', inputSchema: { type: 'object', properties: {
    parent: { type: 'object', properties: { page_id: { type: 'string' } }, required: ['page_id'], additionalProperties: false },
    pages: { type: 'array', minItems: 1, maxItems: 1, items: { type: 'object', properties: { properties, content: { type: 'string' } }, required: ['properties', 'content'], additionalProperties: false } },
    allow_async: { type: 'boolean' },
  }, required: ['parent', 'pages'], additionalProperties: false } },
  { name: 'notion-update-page', inputSchema: { type: 'object', properties: { page_id: { type: 'string' }, command: { const: 'update_content' },
    content_updates: { type: 'array', minItems: 1, maxItems: 1, items: { type: 'object', properties: { old_str: { type: 'string' }, new_str: { type: 'string' } }, required: ['old_str', 'new_str'], additionalProperties: false } },
    allow_async: { type: 'boolean' } }, required: ['page_id', 'command', 'content_updates'], additionalProperties: false } },
];
function result(data: object): CallToolResult { return { content: [], structuredContent: data as Record<string, unknown> }; }
function page(id: string, title: string, body: string, parentId?: string) {
  return result({ metadata: { type: 'page' }, url: `https://app.notion.com/p/${id}`, title, ...(parentId ? { parent: { type: 'page_id', page_id: parentId } } : {}),
    text: `<properties>\n${JSON.stringify({ title })}\n</properties>\n<content>\n${body}\n</content>` });
}
function fixture() {
  const old = { ...process.env };
  Object.assign(process.env, { DATABASE_PROVIDER: 'postgres', MCP_ENABLED: 'true', HOSTED_KB_ENABLED: 'true', CONNECTOR_AUTHORITY_ENABLED: 'true', NOTION_TASK_WRITES_ENABLED: 'true' });
  const binding = structuredClone(readBinding);
  const catalogTools = structuredClone(tools);
  let grant: NotionWriteGrant | null = { bindingId: 'binding', bindingRevision: 1, revision: 1, rootIds: [rootId], enabled: true };
  let source = selectedPolicy;
  let role = true;
  let generation = 1;
  let remoteWrites = 0;
  let savedTitle = '';
  let savedBody = '';
  let timeout = false;
  let readbackFails = false;
  let omitParent = false;
  let warning = false;
  let queued = false;
  let errorResult = false;
  let hooks: { beforeWrite?: () => void; afterWrite?: () => void } = {};
  const drafts = new Map<string, NotionDraftRecord>();
  const rows = new Map<string, { e: NotionDraftEnvelope; outcome: MutationOutcome; receipt?: NotionDraftReceipt }>();
  const locks = new Set<string>();
  const manifests: object[] = [];
  const target = (i: NotionDraftIntent) => i.action === 'draft_create' ? i.rootId : i.pageId;
  const live = (e: NotionDraftEnvelope) => {
    requireNotionWrites();
    if (!role) throw new HostedConnectorError('CATEGORY_GRANT_FORBIDDEN', 403);
    if (generation !== e.scope.generation || e.bindingDigest !== connectorDigest(binding)) throw new HostedConnectorError('CONNECTION_SCOPE_CHANGED');
    if (Date.parse(e.expiresAt) <= Date.now()) throw new HostedConnectorError('DRAFT_AUTHORIZATION_EXPIRED_OR_CHANGED');
    assertDraftGrant(binding, grant, e.intent);
    assertDraftThreadPolicy(e.intent, { revision: 1, bindingId: 'binding', policy: source });
  };
  const repo: NotionAuthoringRepository = {
    async lookup(p, i) {
      if (p.userId !== 1 || p.organizationId !== 1) throw new HostedConnectorError('ACTOR_FORBIDDEN', 403);
      const r = rows.get(i.operationId);
      if (!r) return null;
      if (r.e.requestDigest !== connectorDigest(i)) throw new HostedConnectorError('OPERATION_PAYLOAD_MISMATCH');
      return r.receipt || { version: 1, operationId: i.operationId, saved: false, outcome: r.outcome === 'dispatched' ? 'uncertain' : r.outcome, warnings: ['NO_RETRY'] };
    },
    async authority(_p, i) {
      if (!role) throw new HostedConnectorError('CATEGORY_GRANT_FORBIDDEN', 403);
      assertDraftGrant(binding, grant, i); assertDraftThreadPolicy(i, { revision: 1, bindingId: 'binding', policy: source });
      return { binding, grant: grant!, draft: i.action === 'draft_append' ? drafts.get(i.pageId) : undefined };
    },
    async assertLive(_p, e) { live(e); },
    async claim(p, e) {
      const old = await repo.lookup(p, e.intent);
      if (old) return { claimed: false, receipt: old };
      // Synchronous critical section models the repository transaction/unique claim.
      const raced = rows.get(e.intent.operationId);
      if (raced) return { claimed: false, receipt: raced.receipt || { version: 1, operationId: e.intent.operationId, outcome: raced.outcome, saved: false, warnings: [] } };
      live(e);
      if (locks.has(target(e.intent))) throw new HostedConnectorError('DRAFT_TARGET_UNSETTLED');
      rows.set(e.intent.operationId, { e, outcome: 'prepared' }); locks.add(target(e.intent));
      return { claimed: true, receipt: { version: 1, operationId: e.intent.operationId, outcome: 'prepared', saved: false, warnings: [] } };
    },
    async dispatch(_p, e, manifest) {
      hooks.beforeWrite?.(); live(e);
      const row = rows.get(e.intent.operationId)!;
      assert.equal(row.outcome, 'prepared'); row.outcome = 'dispatched'; manifests.push(manifest);
    },
    async checkpoint(_p, e, receipt) { const row = rows.get(e.intent.operationId)!; row.outcome = 'queued'; row.receipt = structuredClone(receipt); },
    async settle(_p, e, r, draft) {
      const row = rows.get(e.intent.operationId)!;
      if (row.receipt && row.outcome !== 'queued') return row.receipt;
      try { live(e); } catch { if (['dispatched', 'queued'].includes(row.outcome)) r = { ...r, outcome: 'uncertain', saved: false }; }
      row.outcome = r.outcome; row.receipt = structuredClone(r);
      if (r.saved && draft) drafts.set(draft.pageId, draft);
      if (['succeeded', 'failed_no_side_effect', 'canceled_before_dispatch'].includes(r.outcome)) locks.delete(target(e.intent));
      return row.receipt;
    },
  };
  const calls: { name: string; arguments?: Record<string, unknown> }[] = [];
  const client: NotionSdkClient = {
    listTools: (async () => ({ tools: catalogTools })) as NotionSdkClient['listTools'], close: async () => {},
    callTool: (async (call: { name: string; arguments?: Record<string, unknown> }) => {
      calls.push(call);
      if (call.name === 'notion-get-async-task') {
        assert.equal(call.arguments?.task_id, 'task_fixture');
        assert([...rows.values()].some(row => row.outcome === 'queued' && row.receipt?.providerTaskId === 'task_fixture'));
        return result({ object: 'async_task', id: 'task_fixture', status: 'succeeded', result: { pages: [{ id: childId }] } });
      }
      if (call.name === 'notion-fetch') {
        const id = String(call.arguments?.id).split('/').pop();
        if (id === rootId) return page(rootId, 'Draft folder', 'Root body');
        if (readbackFails) throw new Error('readback failed');
        return page(childId, savedTitle, savedBody, omitParent ? undefined : rootId);
      }
      remoteWrites++;
      if (call.name === 'notion-create-pages') {
        const p = (call.arguments!.pages as { properties: { title: string }; content: string }[])[0];
        savedTitle = p.properties.title; savedBody = p.content;
      } else {
        assert.equal(call.arguments!.command, 'update_content');
        assert(!('new_str' in call.arguments!));
        const patch = (call.arguments!.content_updates as { old_str: string; new_str: string }[])[0];
        savedBody = savedBody.replace(patch.old_str, patch.new_str);
      }
      hooks.afterWrite?.();
      if (timeout) throw new Error('Timeout after provider applied mutation');
      if (queued) return result({ object: 'async_task', id: 'task_fixture', status: 'queued', operation: { surface: 'mcp', name: 'create_pages' } });
      if (errorResult) return { ...result({ error: { code: 'gateway_timeout' } }), isError: true };
      return result({ ...(call.name === 'notion-create-pages' ? { pages: [{ id: childId }] } : { page_id: childId }),
        ...(warning ? { warnings: [{ code: 'update_warning', message: 'private provider text must not leak' }] } : {}) });
    }) as NotionSdkClient['callTool'],
  };
  const open = async () => new NotionConnection(binding.scope, client, async () => { if (generation !== binding.scope.generation) throw new HostedConnectorError('CONNECTION_SCOPE_CHANGED'); });
  const create = (): NotionDraftIntent => ({ version: 1, operationId: randomUUID(), bindingId: 'binding', bindingRevision: 1, grantRevision: 1,
    taskText: 'Create this exact draft under the selected root', rootId, action: 'draft_create', title: 'Launch draft', body: '# Draft\n\nExact text.' });
  const run = (intent: unknown, signal?: AbortSignal) => runNotionDraftTask({ userId: 1, organizationId: 1 }, intent, repo, { open, signal });
  return { run, create, rows, locks, manifests, drafts, calls, client, binding, repo, catalogTools,
    writes: () => remoteWrites, restore: () => { process.env = old; },
    set: (v: { role?: boolean; generation?: number; grant?: NotionWriteGrant | null; source?: typeof source; timeout?: boolean; readbackFails?: boolean; omitParent?: boolean; warning?: boolean; queued?: boolean; errorResult?: boolean; hooks?: typeof hooks }) => {
      if (v.role !== undefined) role = v.role; if (v.generation !== undefined) generation = v.generation;
      if ('grant' in v) grant = v.grant!; if (v.source) source = v.source; if (v.timeout !== undefined) timeout = v.timeout;
      if (v.readbackFails !== undefined) readbackFails = v.readbackFails; if (v.omitParent !== undefined) omitParent = v.omitParent;
      if (v.warning !== undefined) warning = v.warning; if (v.queued !== undefined) queued = v.queued;
      if (v.errorResult !== undefined) errorResult = v.errorResult; if (v.hooks) hooks = v.hooks;
    } };
}
test('mocked SDK create: exact manifest, parent+title+body readback, durable receipt and targeted append preserve prior text', async () => {
  const h = fixture();
  try {
    const i = h.create(); const r = await h.run(i);
    assert.equal(r.saved, true); assert.equal(r.outcome, 'succeeded'); assert.equal(r.resourceId, childId); assert(h.drafts.has(childId));
    assert.equal(h.manifests.length, 1); assert.equal(h.writes(), 1);
    assert.deepEqual(await h.run(i), r); assert.equal(h.writes(), 1);
    const edit: NotionDraftIntent = { version: 1, operationId: randomUUID(), bindingId: 'binding', bindingRevision: 1, grantRevision: 1,
      rootId, action: 'draft_append', taskText: 'Append this exact additional paragraph', pageId: childId,
      expectedBodyHash: r.bodyHash!, anchor: 'Exact text.', body: 'Additional paragraph.' };
    const updated = await h.run(edit);
    assert.equal(updated.saved, true); assert.equal(updated.bodyHash, connectorDigest('# Draft\n\nExact text.\n\nAdditional paragraph.'));
    assert.equal(h.writes(), 2); assert.equal(h.locks.size, 0);
  } finally { h.restore(); }
});
test('two concurrent same-ID requests make at most one SDK write; payload mismatch never changes original operation', async () => {
  const h = fixture();
  try {
    const i = h.create(); const receipts = await Promise.all([h.run(i), h.run(i)]);
    assert.equal(h.writes(), 1); assert.equal(h.rows.size, 1); assert(receipts.some(r => r.saved));
    await assert.rejects(h.run({ ...i, body: 'Different exact content.' }), /OPERATION_PAYLOAD_MISMATCH/);
    assert.equal(h.writes(), 1);
    await assert.rejects(runNotionDraftTask({ userId: 2, organizationId: 1 }, i, h.repo), /ACTOR_FORBIDDEN/);
  } finally { h.restore(); }
});
test('read-only/source-selection never grants writes: missing opt-in, missing role, Notion off, revisions and kill flags', async () => {
  for (const deny of ['grant', 'role', 'source', 'revision', 'writeFlag', 'readFlag', 'masterFlag', 'storage']) {
    const h = fixture();
    try {
      let i = h.create();
      if (deny === 'grant') h.set({ grant: null });
      if (deny === 'role') h.set({ role: false });
      if (deny === 'source') { h.set({ source: { version: 1, mode: 'selected', sources: ['google_drive'], webEnabled: false } }); i = { ...i, threadId: 'thread', sourcePolicyRevision: 1 }; }
      if (deny === 'revision') i = { ...i, bindingRevision: 2 };
      if (deny === 'writeFlag') process.env.NOTION_TASK_WRITES_ENABLED = 'false';
      if (deny === 'readFlag') process.env.CONNECTOR_AUTHORITY_ENABLED = 'false';
      if (deny === 'masterFlag') process.env.MCP_ENABLED = 'false';
      if (deny === 'storage') process.env.DATABASE_PROVIDER = 'sqlite';
      await assert.rejects(h.run(i)); assert.equal(h.writes(), 0, deny); assert.equal(h.rows.size, 0, deny);
    } finally { h.restore(); }
  }
});
test('timeout after create is durable uncertain; same ID or a fresh ID on the unsettled target cannot create again', async () => {
  const h = fixture();
  try {
    h.set({ timeout: true }); const i = h.create(); const r = await h.run(i);
    assert.equal(r.outcome, 'uncertain'); assert.equal(r.saved, false); assert.equal(h.writes(), 1); assert.equal(h.drafts.size, 0);
    assert.deepEqual(await h.run(i), r); await assert.rejects(h.run(h.create()), /DRAFT_TARGET_UNSETTLED/); assert.equal(h.writes(), 1);
    process.env.NOTION_TASK_WRITES_ENABLED = 'false'; assert.deepEqual(await h.run(i), r);
  } finally { h.restore(); }
});
test('failed readback or absent authoritative parent produces honest accepted_unverified and no edit grant', async () => {
  for (const mode of ['readback', 'parent']) {
    const h = fixture();
    try {
      h.set(mode === 'readback' ? { readbackFails: true } : { omitParent: true });
      const r = await h.run(h.create()); assert.equal(r.saved, false); assert.equal(r.outcome, 'accepted_unverified'); assert.equal(h.drafts.size, 0);
      assert.equal(h.writes(), 1); assert.equal(h.locks.size, 1);
    } finally { h.restore(); }
  }
});
test('disconnect or binding/grant revision change just before dispatch refuses; change after network dispatch is uncertain', async () => {
  for (const moment of ['before', 'after']) {
    const h = fixture();
    try {
      h.set({ hooks: moment === 'before' ? { beforeWrite: () => h.set({ generation: 2 }) } : { afterWrite: () => h.set({ generation: 2 }) } });
      const r = await h.run(h.create()); assert.equal(r.saved, false); assert.equal(h.drafts.size, 0);
      assert.equal(h.writes(), moment === 'before' ? 0 : 1); assert.equal(r.outcome, moment === 'before' ? 'failed_no_side_effect' : 'uncertain');
    } finally { h.restore(); }
  }
});
test('provider warnings never report saved; raw warning prose is not exposed; queued/error responses never retry creates', async () => {
  for (const mode of ['warning', 'queued', 'error']) {
    const h = fixture();
    try {
      h.set({ warning: mode === 'warning', queued: mode === 'queued', errorResult: mode === 'error' });
      const i = h.create(); const r = await h.run(i);
      assert.equal(r.saved, false); assert.equal(r.outcome, mode === 'warning' ? 'partial' : mode === 'queued' ? 'queued' : 'uncertain');
      assert(!JSON.stringify(r).includes('private provider text')); assert.deepEqual(await h.run(i), r); assert.equal(h.writes(), 1);
    } finally { h.restore(); }
  }
});
test('cancellation before dispatch has no side effect; cancellation after provider call is uncertain and never repeated', async () => {
  for (const moment of ['before', 'after']) {
    const h = fixture(); const controller = new AbortController();
    try {
      if (moment === 'before') controller.abort(); else h.set({ hooks: { afterWrite: () => controller.abort() } });
      const i = h.create(); const r = await h.run(i, controller.signal);
      assert.equal(r.saved, false); assert.equal(h.writes(), moment === 'before' ? 0 : 1);
      assert.equal(r.outcome, moment === 'before' ? 'canceled_before_dispatch' : 'accepted_unverified');
      assert.deepEqual(await h.run(i), r);
    } finally { h.restore(); }
  }
});
test('async task handle is durable before a discovered exact read-only status call; no create fallback or status_url fetch', async () => {
  const h = fixture();
  try {
    h.set({ queued: true });
    h.catalogTools.push({ name: 'notion-get-async-task', inputSchema: { type: 'object', properties: { task_id: { type: 'string' } }, required: ['task_id'], additionalProperties: false } });
    h.catalogTools.push({ name: 'notion-delete-pages', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: {} } });
    const i = h.create(); const r = await h.run(i);
    assert.equal(r.saved, true); assert.equal(r.providerTaskId, 'task_fixture'); assert.equal(h.writes(), 1);
    assert.equal(h.calls.filter(c => c.name === 'notion-get-async-task').length, 1);
    assert(!h.calls.some(c => c.name === 'notion-delete-pages'));
    assert.deepEqual(await h.run(i), r);
  } finally { h.restore(); }
});
test('live schema incompatibility refuses before mutation; structured approval/status properties do not imply edit authority', async () => {
  const h = fixture();
  try {
    h.catalogTools[1].inputSchema = { type: 'object', properties: { sql: { type: 'string' } }, required: ['sql'] };
    const r = await h.run(h.create()); assert.equal(r.saved, false); assert.equal(r.outcome, 'failed_no_side_effect'); assert.equal(h.writes(), 0);
    const rich = page(childId, 'Draft', 'Plain body.', rootId);
    rich.structuredContent!.text = '<properties>{"title":"Draft","Status":"Approved"}</properties>\n<content>\nPlain body.\n</content>';
    assert.equal(parseAuthoringPage(rich, childId).draftEditable, false);
    const unknownParent = page(childId, 'Draft', 'Plain body.');
    unknownParent.structuredContent!.text = `<ancestor-path><parent-page url="https://www.notion.so/${rootId}"/><parent-page url="https://www.notion.so/${childId}"/></ancestor-path>\n${unknownParent.structuredContent!.text}`;
    assert.equal(parseAuthoringPage(unknownParent, childId).parentId, undefined);
    const singleParent = page(childId, 'Draft', 'Plain body.');
    singleParent.structuredContent!.text = `<ancestor-path><parent-page url="https://www.notion.so/${rootId}" title="Draft folder"/></ancestor-path>\n${singleParent.structuredContent!.text}`;
    assert.equal(parseAuthoringPage(singleParent, childId).parentId, rootId);
  } finally { h.restore(); }
});
test('general existing user draft, rich content, unsupported wholebody patch or unknown tool signature fail closed', async () => {
  const h = fixture();
  try {
    const create = h.create(); const r = await h.run(create); assert(r.saved);
    const edit: NotionDraftIntent = { version: 1, operationId: randomUUID(), bindingId: 'binding', bindingRevision: 1, grantRevision: 1,
      rootId, action: 'draft_append', taskText: 'Append exact text after selected line', pageId: childId, expectedBodyHash: r.bodyHash!, anchor: '# Draft', body: 'More text.' };
    const bad = await h.run(edit); assert.equal(bad.outcome, 'failed_no_side_effect'); assert.equal(h.writes(), 1);
    h.drafts.clear(); const ungranted = await h.run({ ...edit, operationId: randomUUID() }); assert.equal(ungranted.saved, false); assert.equal(h.writes(), 1);
    const before = parseAuthoringPage(page(childId, 'Launch draft', '# Draft\n\nExact text.', rootId), childId);
    const catalog = tools.map((remote, i) => ({ alias: `a${i}`, remote }));
    assert.throws(() => buildDraftMutation(catalog, edit, before), /UNSAFE_DRAFT_PATCH/);
    assert.throws(() => buildDraftMutation([], create), /CAPABILITY_UNSUPPORTED/);
    assert.throws(() => buildDraftMutation([{ alias: 'x', remote: { name: 'notion-create-pages', inputSchema: { type: 'object', properties: { arbitrary: { type: 'string' } } } } }], create), /SCHEMA_UNSUPPORTED/);
    assert.throws(() => parseDraftIntent({ ...create, body: '<database>anything</database>' }), /SIMPLE_DRAFT_TEXT/);
    assert.throws(() => parseDraftIntent({ ...create, toolName: 'notion-delete-pages' }), /INVALID_DRAFT_TASK/);
    assert.throws(() => parseDraftIntent({ ...create, action: 'publish' }), /INVALID_DRAFT_TASK/);
  } finally { h.restore(); }
});
test('SDK read claim cannot invoke mutation/delete, authorizedWrite cannot change manifest or scope and original schema is enforced', async () => {
  const h = fixture();
  try {
    const conn = new NotionConnection(h.binding.scope, h.client, async () => {}); const catalog = await conn.discover(); const entry = catalog[1];
    await assert.rejects(conn.executeRead(entry.alias, {}, { scope: h.binding.scope, exactToolName: entry.remote.name, operation: 'read', authorizeArguments: async () => {} }), /READ_OPERATION_UNSUPPORTED/);
    const i = h.create(); const built = buildDraftMutation(catalog, i); let claims = 0;
    const proof = { scope: h.binding.scope, operationId: i.operationId, operation: 'draft_create' as const, exactToolName: 'notion-create-pages' as const,
      manifestDigest: connectorDigest({ name: entry.remote.name, args: built.args, scope: h.binding.scope }), claimDispatch: async () => { claims++; } };
    await assert.rejects(conn.authorizedWrite(entry.alias, { ...built.args, arbitrary: true }, proof), /MANIFEST_MISMATCH/);
    await assert.rejects(conn.authorizedWrite(entry.alias, built.args, { ...proof, scope: { ...proof.scope, generation: 99 } }), /AUTHORIZATION/);
    await assert.rejects(conn.authorizedWrite(entry.alias, built.args, { ...proof, manifestDigest: 'wrong' }), /MANIFEST_MISMATCH/);
    assert.equal(claims, 0); assert.equal(h.writes(), 0);
    await conn.close();
  } finally { h.restore(); }
});
test('encryption keeps manifest task/body out of storage and binds ciphertext to actor/org/operation context', () => {
  const old = process.env.DATA_SOURCE_ENCRYPTION_KEY; process.env.DATA_SOURCE_ENCRYPTION_KEY = 'a'.repeat(64);
  try {
    const manifest = { body: 'Sensitive exact task content', token: 'not a real token' };
    const ciphertext = sealConnectorSecret(manifest, 'actor:1:org:1:connection:c:operation:o');
    assert(!ciphertext.includes(manifest.body)); assert.deepEqual(openConnectorSecret(ciphertext, 'actor:1:org:1:connection:c:operation:o'), manifest);
    assert.throws(() => openConnectorSecret(ciphertext, 'actor:2:org:1:connection:c:operation:o'));
  } finally { if (old === undefined) delete process.env.DATA_SOURCE_ENCRYPTION_KEY; else process.env.DATA_SOURCE_ENCRYPTION_KEY = old; }
});
