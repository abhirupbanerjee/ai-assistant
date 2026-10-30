import { sql, type Kysely, type Transaction } from 'kysely';
import type { DB } from '../db-types';
import { getReadyDb } from '../kysely';
import { getKnowledgeBinding } from './knowledge-foundation';
import { assertCurrentHostedActor, assertHostedCategoryAccess } from './hosted-authorization';
import type { ConnectorPrincipal, KnowledgeBindingContract } from '@/types/hosted-connectors';
import type { NotionDraftEnvelope, NotionDraftIntent, NotionDraftReceipt, NotionDraftRecord, NotionWriteGrant } from '@/types/notion-authoring';
import type { DraftAuthority, NotionAuthoringRepository } from '@/lib/connectors/notion-authoring';
import { assertPrincipal, connectorDigest, HostedConnectorError, openConnectorSecret, sealConnectorSecret } from '@/lib/connectors/hosted-policy';
import { assertDraftGrant, assertDraftThreadPolicy, requireNotionWrites } from '@/lib/connectors/notion-authoring-policy';
import { notionPageId, validateReadBinding } from '@/lib/connectors/knowledge-policy';

type Db = Kysely<DB> | Transaction<DB>;
const aad = (p: ConnectorPrincipal, id: string, purpose: string) => `notion-authoring:v1:${p.organizationId}:${p.userId}:${id}:${purpose}`;
function storage(p: ConnectorPrincipal) {
  assertPrincipal(p);
  if (process.env.DATABASE_PROVIDER !== 'postgres') throw new HostedConnectorError('POSTGRES_REQUIRED', 503);
}
async function actor(db: Db, p: ConnectorPrincipal, categoryId?: number) {
  if (categoryId !== undefined) {
    await assertHostedCategoryAccess(db, p, categoryId, 'manage', db.isTransaction);
  } else {
    await assertCurrentHostedActor(db, p, db.isTransaction);
  }
}
async function bindingAndConnection(db: Db, p: ConnectorPrincipal, id: string, locked: boolean) {
  const hint = await db.selectFrom('knowledge_bindings').select('connection_id').where('id', '=', id).where('owner_id', '=', p.userId)
    .where('organization_id', '=', p.organizationId).executeTakeFirst();
  if (!hint) throw new HostedConnectorError('BINDING_NOT_FOUND', 404);
  let cq = db.selectFrom('mcp_connections').selectAll().where('id', '=', hint.connection_id).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId);
  if (locked) cq = cq.forUpdate();
  const c = await cq.executeTakeFirst();
  let bq = db.selectFrom('knowledge_bindings').selectAll().where('id', '=', id).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId);
  if (locked) bq = bq.forUpdate();
  const b = await bq.executeTakeFirst();
  if (!b || !c || b.connection_id !== c.id) throw new HostedConnectorError('BINDING_SCOPE_CHANGED');
  const binding = JSON.parse(b.contract) as KnowledgeBindingContract;
  validateReadBinding(binding);
  const s = binding.scope;
  if (s.userId !== p.userId || s.organizationId !== p.organizationId || b.revision !== binding.revision ||
      c.status !== 'connected' || c.generation !== s.generation || c.remote_user_id !== s.remoteUserId ||
      c.remote_workspace_id !== s.remoteWorkspaceId || c.refresh_lease || !c.expires_at || Date.parse(c.expires_at) <= Date.now()) {
    throw new HostedConnectorError('CONNECTION_SCOPE_CHANGED');
  }
  await actor(db, p, s.categoryId);
  return binding;
}
async function authority(db: Db, p: ConnectorPrincipal, intent: NotionDraftIntent, locked = false): Promise<DraftAuthority> {
  requireNotionWrites(); storage(p);
  const binding = await bindingAndConnection(db, p, intent.bindingId, locked);
  let gq = db.selectFrom('notion_write_grants').selectAll().where('binding_id', '=', intent.bindingId).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId);
  if (locked) gq = gq.forUpdate();
  const g = await gq.executeTakeFirst();
  const grant: NotionWriteGrant | null = g ? { bindingId: intent.bindingId, bindingRevision: g.binding_revision, revision: g.revision, enabled: g.enabled, rootIds: JSON.parse(g.root_ids) } : null;
  assertDraftGrant(binding, grant, intent);
  if (!g || !grant || g.scope_digest !== connectorDigest(binding.scope)) {
    throw new HostedConnectorError('DRAFT_WRITE_GRANT_REQUIRED', 403);
  }
  if (intent.threadId) {
    let tq = db.selectFrom('threads').select('id').where('id', '=', intent.threadId).where('user_id', '=', p.userId).where('organization_id', '=', p.organizationId);
    if (locked) tq = tq.forUpdate();
    if (!await tq.executeTakeFirst()) throw new HostedConnectorError('THREAD_NOT_FOUND', 404);
    const policy = await db.selectFrom('thread_source_policies').selectAll().where('thread_id', '=', intent.threadId).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
    const selected = policy ? JSON.parse(policy.policy) : null;
    const category = await db.selectFrom('thread_categories').select('category_id').where('thread_id', '=', intent.threadId).where('category_id', '=', binding.scope.categoryId).executeTakeFirst();
    if (!category) throw new HostedConnectorError('THREAD_CATEGORY_MISMATCH', 403);
    assertDraftThreadPolicy(intent, policy ? { revision: policy.revision, bindingId: policy.binding_id, policy: selected } : null);
  }
  let draft: NotionDraftRecord | undefined;
  if (intent.action === 'draft_append') {
    const d = await db.selectFrom('notion_app_drafts').selectAll().where('connection_id', '=', binding.scope.connectionId).where('page_id', '=', intent.pageId)
      .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
    if (!d || d.binding_id !== intent.bindingId || d.generation !== binding.scope.generation || d.binding_revision !== binding.revision || d.grant_revision !== g.revision) {
      throw new HostedConnectorError('APP_DRAFT_REQUIRED', 403);
    }
    draft = openConnectorSecret<NotionDraftRecord>(d.record_ciphertext, aad(p, `${binding.scope.connectionId}:${intent.pageId}`, 'draft'));
    if (draft.rootId !== intent.rootId || draft.bodyHash !== intent.expectedBodyHash) throw new HostedConnectorError('DRAFT_CHANGED');
  }
  return { binding, grant, draft };
}
async function assertEnvelope(db: Db, p: ConnectorPrincipal, e: NotionDraftEnvelope, locked = false) {
  const a = await authority(db, p, e.intent, locked);
  if (Date.parse(e.expiresAt) <= Date.now() || e.maxOperations !== 1 || e.maxBytes !== 20000 ||
      connectorDigest(a.binding) !== e.bindingDigest || connectorDigest(a.binding.scope) !== connectorDigest(e.scope) ||
      connectorDigest(e.intent) !== e.requestDigest || e.operations.length !== 1 || e.operations[0] !== e.intent.action ||
      e.grantRevision !== a.grant.revision) throw new HostedConnectorError('DRAFT_AUTHORIZATION_EXPIRED_OR_CHANGED');
}
export async function getNotionWriteGrant(p: ConnectorPrincipal, bindingId: string): Promise<NotionWriteGrant | null> {
  storage(p); const binding = await getKnowledgeBinding(p, bindingId);
  const db = await getReadyDb();
  await actor(db, p, binding.contract.scope.categoryId);
  const g = await db.selectFrom('notion_write_grants').selectAll().where('binding_id', '=', bindingId).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
  return g ? { bindingId, bindingRevision: g.binding_revision, revision: g.revision, rootIds: JSON.parse(g.root_ids), enabled: g.enabled } : null;
}
export async function saveNotionWriteGrant(p: ConnectorPrincipal, input: { bindingId: string; bindingRevision: number; expectedRevision: number; enabled: boolean; rootIds: string[] }, database = getReadyDb) {
  storage(p);
  if (input.enabled) requireNotionWrites();
  const db = await database();
  return await db.transaction().execute(async trx => {
    // Revocation remains possible with write/authority flags off or a disconnected account.
    if (!input.enabled) {
      const binding = await trx.selectFrom('knowledge_bindings').selectAll().where('id', '=', input.bindingId)
        .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).forUpdate().executeTakeFirst();
      if (!binding) throw new HostedConnectorError('BINDING_NOT_FOUND', 404);
      await actor(trx, p, (JSON.parse(binding.contract) as KnowledgeBindingContract).scope.categoryId);
      const changed = await trx.updateTable('notion_write_grants').set({ enabled: false, root_ids: '[]', revision: input.expectedRevision + 1, updated_at: new Date().toISOString() })
        .where('binding_id', '=', input.bindingId).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId)
        .where('revision', '=', input.expectedRevision).returning('revision').executeTakeFirst();
      if (!changed) throw new HostedConnectorError('WRITE_GRANT_REVISION_CHANGED');
      return { bindingId: input.bindingId, bindingRevision: binding.revision, revision: changed.revision, enabled: false, rootIds: [] };
    }
    const binding = await bindingAndConnection(trx, p, input.bindingId, true);
    if (binding.revision !== input.bindingRevision || input.rootIds.length > 4 || new Set(input.rootIds).size !== input.rootIds.length ||
        input.rootIds.some(id => notionPageId(id) !== id || !binding.readResources.includes(id)) || input.enabled && !input.rootIds.length) {
      throw new HostedConnectorError('INVALID_DRAFT_ROOT_GRANT', 400);
    }
    const old = await trx.selectFrom('notion_write_grants').selectAll().where('binding_id', '=', input.bindingId).forUpdate().executeTakeFirst();
    if ((old?.revision ?? 0) !== input.expectedRevision) throw new HostedConnectorError('WRITE_GRANT_REVISION_CHANGED');
    const values = { binding_id: input.bindingId, owner_id: p.userId, organization_id: p.organizationId, binding_revision: binding.revision,
      revision: input.expectedRevision + 1, enabled: input.enabled, root_ids: JSON.stringify(input.enabled ? input.rootIds : []), scope_digest: connectorDigest(binding.scope), updated_at: new Date().toISOString() };
    await trx.insertInto('notion_write_grants').values(values).onConflict(c => c.column('binding_id').doUpdateSet(values)).execute();
    return { bindingId: input.bindingId, bindingRevision: binding.revision, revision: values.revision, enabled: values.enabled, rootIds: input.enabled ? input.rootIds : [] };
  });
}
async function lookup(db: Db, p: ConnectorPrincipal, intent: NotionDraftIntent) {
  const row = await db.selectFrom('notion_draft_tasks').selectAll().where('id', '=', intent.operationId).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
  if (!row) return null;
  if (row.request_digest !== connectorDigest(intent)) throw new HostedConnectorError('OPERATION_PAYLOAD_MISMATCH', 409);
  if (row.receipt) return JSON.parse(row.receipt) as NotionDraftReceipt;
  return { version: 1 as const, operationId: intent.operationId, outcome: row.outcome === 'dispatched' ? 'uncertain' as const : row.outcome,
    saved: false, warnings: ['OPERATION_ALREADY_CLAIMED_NO_RETRY'] };
}
/** Resolves only a conflicting target key; transaction rollback also removes the losing task. */
export async function reserveNotionDraftTarget(db: Db, p: ConnectorPrincipal, connectionId: string, target: string, operationId: string) {
  const acquired = await db.insertInto('notion_draft_locks').values({ connection_id: connectionId, target_id: target,
    task_id: operationId, owner_id: p.userId, organization_id: p.organizationId })
    .onConflict(c => c.columns(['connection_id', 'target_id']).doNothing()).returning('task_id').executeTakeFirst();
  if (!acquired) throw new HostedConnectorError('DRAFT_TARGET_UNSETTLED', 409);
}
export const notionAuthoringRepository: NotionAuthoringRepository = {
  async lookup(p, intent) { storage(p); const db = await getReadyDb(); await actor(db, p); return await lookup(db, p, intent); },
  async authority(p, intent) { return await authority(await getReadyDb(), p, intent); },
  async assertLive(p, e) { await assertEnvelope(await getReadyDb(), p, e); },
  async claim(p, e) {
    const db = await getReadyDb();
    return await db.transaction().execute(async trx => {
      // Serializes same operation across bindings/connections before any state can change.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${aad(p, e.intent.operationId, 'claim')}, 0))`.execute(trx);
      const existing = await lookup(trx, p, e.intent);
      if (existing) return { claimed: false, receipt: existing };
      await assertEnvelope(trx, p, e, true);
      const target = e.intent.action === 'draft_create' ? e.intent.rootId : e.intent.pageId;
      const locked = await trx.selectFrom('notion_draft_locks').select('task_id').where('connection_id', '=', e.scope.connectionId).where('target_id', '=', target).executeTakeFirst();
      if (locked) throw new HostedConnectorError('DRAFT_TARGET_UNSETTLED', 409);
      await trx.insertInto('notion_draft_tasks').values({ id: e.intent.operationId, owner_id: p.userId, organization_id: p.organizationId,
        binding_id: e.intent.bindingId, connection_id: e.scope.connectionId, request_digest: e.requestDigest,
        envelope_ciphertext: sealConnectorSecret(e, aad(p, `${e.scope.connectionId}:${e.intent.operationId}`, 'envelope')), outcome: 'prepared', expires_at: e.expiresAt,
        manifest_ciphertext: null, manifest_digest: null, receipt: null }).execute();
      await reserveNotionDraftTarget(trx, p, e.scope.connectionId, target, e.intent.operationId);
      return { claimed: true, receipt: { version: 1, operationId: e.intent.operationId, outcome: 'prepared', saved: false, warnings: [] } };
    });
  },
  async dispatch(p, e, manifest, digest) {
    const db = await getReadyDb();
    await db.transaction().execute(async trx => {
      await assertEnvelope(trx, p, e, true);
      const row = await trx.selectFrom('notion_draft_tasks').selectAll().where('id', '=', e.intent.operationId).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).forUpdate().executeTakeFirst();
      if (!row || row.outcome !== 'prepared' || connectorDigest(openConnectorSecret(row.envelope_ciphertext, aad(p, `${e.scope.connectionId}:${row.id}`, 'envelope'))) !== connectorDigest(e) || Buffer.byteLength(JSON.stringify(manifest)) > e.maxBytes) {
        throw new HostedConnectorError('DRAFT_CLAIM_CHANGED');
      }
      await trx.updateTable('notion_draft_tasks').set({ outcome: 'dispatched', manifest_ciphertext: sealConnectorSecret(manifest, aad(p, `${e.scope.connectionId}:${row.id}`, 'manifest')),
        manifest_digest: digest, updated_at: new Date().toISOString() }).where('id', '=', row.id).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).execute();
    });
  },
  async checkpoint(p, e, receipt) {
    storage(p);
    if (receipt.outcome !== 'queued' || receipt.saved || !receipt.providerTaskId) throw new HostedConnectorError('INVALID_ASYNC_CHECKPOINT');
    const db = await getReadyDb();
    const updated = await db.updateTable('notion_draft_tasks').set({ outcome: 'queued', receipt: JSON.stringify(receipt), updated_at: new Date().toISOString() })
      .where('id', '=', e.intent.operationId).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId)
      .where('request_digest', '=', e.requestDigest).where('outcome', '=', 'dispatched').returning('id').executeTakeFirst();
    if (!updated) throw new HostedConnectorError('DRAFT_CLAIM_CHANGED');
  },
  async settle(p, e, supplied, draft) {
    // Must work after cancellation/disconnect/kill switch. Never reopen or retry a claim.
    storage(p);
    const db = await getReadyDb();
    return await db.transaction().execute(async trx => {
      let receipt = structuredClone(supplied);
      let live = true;
      try { await assertEnvelope(trx, p, e, true); } catch { live = false; }
      const row = await trx.selectFrom('notion_draft_tasks').selectAll().where('id', '=', e.intent.operationId).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).forUpdate().executeTakeFirst();
      if (!row || row.request_digest !== e.requestDigest) throw new HostedConnectorError('DRAFT_CLAIM_CHANGED');
      if (row.receipt && row.outcome !== 'queued') return JSON.parse(row.receipt) as NotionDraftReceipt;
      if (!live && ['dispatched', 'queued'].includes(row.outcome)) receipt = { ...receipt, saved: false, outcome: 'uncertain', warnings: [...receipt.warnings, 'AUTHORITY_CHANGED_AFTER_DISPATCH'] };
      if (draft && receipt.saved && live) {
        const values = { connection_id: e.scope.connectionId, page_id: draft.pageId, binding_id: e.intent.bindingId, owner_id: p.userId, organization_id: p.organizationId,
          generation: e.scope.generation, binding_revision: e.intent.bindingRevision, grant_revision: e.grantRevision,
          record_ciphertext: sealConnectorSecret(draft, aad(p, `${e.scope.connectionId}:${draft.pageId}`, 'draft')) };
        await trx.insertInto('notion_app_drafts').values(values).onConflict(c => c.columns(['connection_id', 'page_id']).doUpdateSet(values)).execute();
      }
      await trx.updateTable('notion_draft_tasks').set({ outcome: receipt.outcome, receipt: JSON.stringify(receipt), updated_at: new Date().toISOString() })
        .where('id', '=', row.id).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).execute();
      if (['succeeded', 'failed_no_side_effect', 'canceled_before_dispatch'].includes(receipt.outcome)) {
        await trx.deleteFrom('notion_draft_locks').where('task_id', '=', row.id).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).execute();
      }
      return receipt;
    });
  },
};
export async function listNotionDraftReceipts(p: ConnectorPrincipal, bindingId: string) {
  storage(p); const binding = await getKnowledgeBinding(p, bindingId);
  const db = await getReadyDb();
  await actor(db, p, binding.contract.scope.categoryId);
  const rows = await db.selectFrom('notion_draft_tasks').select(['id', 'outcome', 'receipt']).where('binding_id', '=', bindingId).where('owner_id', '=', p.userId)
    .where('organization_id', '=', p.organizationId).orderBy('created_at', 'desc').limit(20).execute();
  return rows.map(row => row.receipt ? JSON.parse(row.receipt) as NotionDraftReceipt : { version: 1, operationId: row.id,
    outcome: row.outcome === 'dispatched' ? 'uncertain' : row.outcome, saved: false, warnings: ['OPERATION_ALREADY_CLAIMED_NO_RETRY'] });
}
