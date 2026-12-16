import { randomUUID } from 'node:crypto';
import type { Kysely, Transaction } from 'kysely';
import type { DB } from '../db-types';
import { getReadyDb } from '../kysely';
import type { ConnectionScope, ConnectorPrincipal, KnowledgeBindingContract, ProviderBindingSelection, SourcePolicy } from '@/types/hosted-connectors';
import { getKnowledgeBinding } from './knowledge-foundation';
import { getMcpConnection } from './mcp-connections';
import { assertPrincipal, connectorDigest, hostedCapabilities, HostedConnectorError, requireHostedStorage, validateSourcePolicy } from '@/lib/connectors/hosted-policy';
import { selectedProviderBindings, storedProviderBindings, validateReadBinding } from '@/lib/connectors/knowledge-policy';
import { assertDriveBindingLive } from './drive-bindings';
import { assertCurrentHostedActor, assertHostedCategoryAccess, resolveHostedActor } from './hosted-authorization';

async function categoryAccess(db: Kysely<DB> | Transaction<DB>, p: ConnectorPrincipal, id: number) {
  await assertHostedCategoryAccess(db, p, id, 'read', db.isTransaction);
}
export async function assertKnowledgeCategory(p: ConnectorPrincipal, categoryId: number, database = getReadyDb) {
  requireHostedStorage();
  if (!Number.isSafeInteger(categoryId) || categoryId <= 0) throw new HostedConnectorError('INVALID_CATEGORY', 400);
  await categoryAccess(await database(), p, categoryId);
}
/** Management is deliberately separate from personal read subscriptions. */
export async function assertKnowledgeCategoryManagement(p: ConnectorPrincipal, categoryId: number, database = getReadyDb) {
  requireHostedStorage();
  await assertHostedCategoryAccess(await database(), p, categoryId, 'manage');
}
export async function listKnowledgeCategories(p: ConnectorPrincipal, database = getReadyDb) {
  requireHostedStorage();
  const db = await database();
  const user = await assertCurrentHostedActor(db, p);
  if (!['admin', 'super_admin', 'superuser', 'user'].includes(user.role)) return [];
  return await db.selectFrom('categories').select(['id', 'name']).where('organization_id', '=', p.organizationId)
    .where(eb => user.role === 'user' ? eb('id', 'in', db.selectFrom('user_subscriptions')
      .select('category_id').where('user_id', '=', p.userId).where('is_active', '=', 1)) : user.role === 'superuser' ? eb('id', 'in', db.selectFrom('super_user_categories')
      .select('category_id').where('user_id', '=', p.userId)) : eb('created_by', '=', user.email)).orderBy('name').execute();
}
export async function resolveSourcePolicyPrincipal(email: string, database = getReadyDb): Promise<ConnectorPrincipal> {
  if (process.env.DATABASE_PROVIDER !== 'postgres') throw new HostedConnectorError('POSTGRES_REQUIRED', 503);
  return await resolveHostedActor(await database(), email);
}
export async function resolveKnowledgeScope(p: ConnectorPrincipal, connectionId: string, categoryId: number, revision = 1): Promise<ConnectionScope> {
  await assertKnowledgeCategory(p, categoryId);
  const c = await getMcpConnection(p, connectionId);
  if (c.status !== 'connected' || !c.remote_user_id || !c.remote_workspace_id || c.refresh_lease || !c.expires_at ||
      Date.parse(c.expires_at) <= Date.now()) throw new HostedConnectorError('NOTION_RECONNECT_REQUIRED', 409);
  return { ...p, connectionId, categoryId, generation: c.generation, remoteUserId: c.remote_user_id,
    remoteWorkspaceId: c.remote_workspace_id, grantRevision: revision };
}
export async function assertKnowledgeBindingLive(p: ConnectorPrincipal, id: string, revision?: number) {
  const binding = await getKnowledgeBinding(p, id);
  validateReadBinding(binding.contract);
  const scope = await resolveKnowledgeScope(p, binding.connection_id, binding.contract.scope.categoryId, binding.revision);
  if (revision !== undefined && revision !== binding.revision || Object.entries(scope).some(([k, v]) => binding.contract.scope[k as keyof ConnectionScope] !== v)) {
    throw new HostedConnectorError('BINDING_SCOPE_CHANGED');
  }
  return binding;
}
export async function listKnowledgeBindings(p: ConnectorPrincipal) {
  requireHostedStorage();
  const db = await getReadyDb();
  await assertCurrentHostedActor(db, p);
  const rows = await db.selectFrom('knowledge_bindings').select(['id', 'revision', 'contract']).where('owner_id', '=', p.userId)
    .where('organization_id', '=', p.organizationId).execute();
  return rows.map(row => ({ ...row, contract: JSON.parse(row.contract) as KnowledgeBindingContract }));
}
/** HTTP service constructs the contract after explicit confirmation. Updates revoke old runs by revision. */
export async function saveReadKnowledgeBinding(p: ConnectorPrincipal, contract: KnowledgeBindingContract, id?: string, expectedRevision = 0) {
  requireHostedStorage(); validateReadBinding(contract);
  const verifiedScope = await resolveKnowledgeScope(p, contract.scope.connectionId, contract.scope.categoryId, contract.revision);
  if (connectorDigest(verifiedScope) !== connectorDigest(contract.scope)) throw new HostedConnectorError('CONNECTION_SCOPE_CHANGED');
  const db = await getReadyDb();
  return await db.transaction().execute(async trx => {
    await categoryAccess(trx, p, contract.scope.categoryId);
    const connection = await trx.selectFrom('mcp_connections').selectAll().where('id', '=', contract.scope.connectionId)
      .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).forUpdate().executeTakeFirst();
    if (!connection || connection.status !== 'connected' || connection.generation !== contract.scope.generation) throw new HostedConnectorError('CONNECTION_SCOPE_CHANGED');
    if (contract.revision !== expectedRevision + 1) throw new HostedConnectorError('BINDING_REVISION_CHANGED');
    if (id) {
      const previous = await trx.selectFrom('knowledge_bindings').select('contract').where('id', '=', id).where('owner_id', '=', p.userId)
        .where('organization_id', '=', p.organizationId).where('revision', '=', expectedRevision).forUpdate().executeTakeFirst();
      if (!previous) throw new HostedConnectorError('BINDING_REVISION_CHANGED');
      await categoryAccess(trx, p, (JSON.parse(previous.contract) as KnowledgeBindingContract).scope.categoryId);
      const updated = await trx.updateTable('knowledge_bindings').set({ contract: JSON.stringify(contract), revision: contract.revision,
        connection_id: contract.scope.connectionId }).where('id', '=', id).where('owner_id', '=', p.userId)
        .where('organization_id', '=', p.organizationId).where('revision', '=', expectedRevision).returning('id').executeTakeFirst();
      if (!updated) throw new HostedConnectorError('BINDING_REVISION_CHANGED');
      return id;
    }
    if (expectedRevision !== 0) throw new HostedConnectorError('BINDING_REVISION_CHANGED');
    const newId = randomUUID();
    await trx.insertInto('knowledge_bindings').values({ id: newId, connection_id: contract.scope.connectionId,
      owner_id: p.userId, organization_id: p.organizationId, revision: 1, contract: JSON.stringify(contract) }).execute();
    return newId;
  });
}
// A legacy thread with no tenant can expose only an empty Auto default.
// Never infer an organization for shared, categorized or policy-bearing rows.
async function sourceThread(db: Kysely<DB>, p: ConnectorPrincipal, threadId: string) {
  let query = db.selectFrom('threads').select(['organization_id', 'thread_kind', 'shared_by_user_id'])
    .where('id', '=', threadId).where('user_id', '=', p.userId);
  if (db.isTransaction) query = query.forUpdate();
  const thread = await query.executeTakeFirst();
  if (!thread || (thread.organization_id !== null && thread.organization_id !== p.organizationId)) {
    throw new HostedConnectorError('THREAD_NOT_FOUND', 404);
  }
  const legacy = thread.organization_id === null;
  if (legacy && (thread.thread_kind !== 'owned' || thread.shared_by_user_id !== null ||
      await db.selectFrom('thread_categories').select('category_id').where('thread_id', '=', threadId).executeTakeFirst())) {
    throw new HostedConnectorError('THREAD_NOT_FOUND', 404);
  }
  const row = await db.selectFrom('thread_source_policies').selectAll().where('thread_id', '=', threadId).executeTakeFirst();
  if (row && (legacy || row.owner_id !== p.userId || row.organization_id !== p.organizationId)) {
    throw new HostedConnectorError('THREAD_NOT_FOUND', 404);
  }
  return { legacy, row };
}

export async function getThreadSourcePolicy(p: ConnectorPrincipal, threadId: string, database = getReadyDb) {
  // Remain readable after disabling connectors so Selected never silently becomes Auto.
  const db = await database();
  await assertCurrentHostedActor(db, p);
  const { row } = await sourceThread(db, p, threadId);
  const policy: SourcePolicy = row ? JSON.parse(row.policy) : { version: 1, mode: 'auto', webEnabled: true };
  validateSourcePolicy(policy);
  const providerBindings = storedProviderBindings(policy, row?.provider_bindings, row?.binding_id ?? null);
  return { revision: row?.revision ?? 0, policy, providerBindings, bindingId: providerBindings.notion ?? null };
}
/** Flag-independent guard: persisted Selected must not become Auto after a flag/org change. */
export async function lookupThreadSourcePolicy(email: string, threadId: string) {
  const db = await getReadyDb();
  const row = await db.selectFrom('thread_source_policies as s').innerJoin('users as u', 'u.id', 's.owner_id')
    .innerJoin('threads as t', join => join.onRef('t.id', '=', 's.thread_id').onRef('t.user_id', '=', 'u.id'))
    .select(['s.policy', 's.revision', 's.binding_id', 's.provider_bindings']).where('u.email', '=', email).where('s.thread_id', '=', threadId).executeTakeFirst();
  if (!row) return null;
  const policy = JSON.parse(row.policy) as SourcePolicy;
  validateSourcePolicy(policy);
  const providerBindings = storedProviderBindings(policy, row.provider_bindings, row.binding_id);
  return { policy, revision: row.revision, providerBindings, bindingId: providerBindings.notion ?? null };
}
/** Locks the same owned thread as policy updates: revision validation + immutable turn claim are atomic. */
export interface StrictTurnOutput {
  message: import('@/types').Message; userMessageId: string; model: string;
}
export type StrictTurnClaim = { id: string; claimed: true } |
  { id: string; claimed: false; output: StrictTurnOutput | null };
export function checkStrictTurnReplay(row: { id: string; request_digest: string | null; output_checkpoint: string | null }, digest: string): StrictTurnClaim {
  if (!row.request_digest || row.request_digest !== digest) throw new HostedConnectorError('SOURCE_SUBMISSION_PAYLOAD_MISMATCH', 409);
  return { id: row.id, claimed: false, output: row.output_checkpoint ? JSON.parse(row.output_checkpoint) as StrictTurnOutput : null };
}
export async function claimStrictSourceTurn(p: ConnectorPrincipal, threadId: string, submissionId: string, policy: SourcePolicy, expectedRevision: number, requestDigest: string): Promise<StrictTurnClaim> {
  requireHostedStorage(); assertPrincipal(p); validateSourcePolicy(policy);
  if (policy.mode !== 'selected' || !/^[a-f\d-]{36}$/i.test(submissionId) || !/^[a-f\d]{64}$/.test(requestDigest)) throw new HostedConnectorError('INVALID_SUBMISSION_ID', 400);
  const db = await getReadyDb();
  return await db.transaction().execute(async trx => {
    const thread = await trx.selectFrom('threads').select('id').where('id', '=', threadId).where('user_id', '=', p.userId)
      .where('organization_id', '=', p.organizationId).forUpdate().executeTakeFirst();
    if (!thread) throw new HostedConnectorError('THREAD_NOT_FOUND', 404);
    await assertCurrentHostedActor(trx, p, true);
    const row = await trx.selectFrom('thread_source_policies').selectAll().where('thread_id', '=', threadId)
      .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
    if (!row || row.revision !== expectedRevision || connectorDigest(JSON.parse(row.policy)) !== connectorDigest(policy)) {
      throw new HostedConnectorError('SOURCE_POLICY_STALE');
    }
    const existing = await trx.selectFrom('chat_source_turns').selectAll().where('owner_id', '=', p.userId)
      .where('organization_id', '=', p.organizationId).where('thread_id', '=', threadId).where('submission_id', '=', submissionId).executeTakeFirst();
    if (existing) {
      const replay = checkStrictTurnReplay(existing, requestDigest);
      if (!replay.claimed && replay.output) {
        // An edit/truncation must not resurrect an answer from its checkpoint.
        const message = await trx.selectFrom('messages').select('id').where('thread_id', '=', threadId)
          .where('id', '=', replay.output.message.id).where('role', '=', 'assistant').executeTakeFirst();
        if (!message) throw new HostedConnectorError('SOURCE_SUBMISSION_OUTPUT_REMOVED', 409);
      }
      return replay;
    }
    const id = randomUUID();
    await trx.insertInto('chat_source_turns').values({ id, owner_id: p.userId, organization_id: p.organizationId,
      thread_id: threadId, submission_id: submissionId, policy: JSON.stringify(policy), request_digest: requestDigest, output_checkpoint: null }).execute();
    return { id, claimed: true };
  });
}
/** Read-only execution bookkeeping; intentionally remains callable for settlement after a kill switch. */
export async function setKnowledgeReadRunState(p: ConnectorPrincipal, id: string, status: 'active' | 'succeeded' | 'failed' | 'canceled',
  summary: { bodyReads: number; failedReads: number }) {
  assertPrincipal(p);
  const db = await getReadyDb();
  await db.transaction().execute(async trx => {
    const row = await trx.selectFrom('knowledge_runs').select(['contract', 'status']).where('id', '=', id)
      .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).forUpdate().executeTakeFirst();
    if (!row || JSON.parse(row.contract).budgets?.mutations !== 0) throw new HostedConnectorError('READ_RUN_REQUIRED', 403);
    if (!['created', 'active'].includes(row.status)) return; // Terminal rows never reopen.
    if (![summary.bodyReads, summary.failedReads].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 12)) {
      throw new HostedConnectorError('INVALID_READ_SUMMARY', 400);
    }
    await trx.updateTable('knowledge_runs').set({ status, checkpoint: JSON.stringify({ version: 1, ...summary }) })
      .where('id', '=', id).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).execute();
  });
}
export async function saveThreadSourcePolicy(p: ConnectorPrincipal, threadId: string, policy: SourcePolicy,
  bindingId: string | null, expectedRevision: number, selection?: ProviderBindingSelection, database = getReadyDb) {
  if (process.env.DATABASE_PROVIDER !== 'postgres') throw new HostedConnectorError('POSTGRES_REQUIRED', 503);
  validateSourcePolicy(policy); // An explicit switch back to Auto remains possible with authority flags off.
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new HostedConnectorError('INVALID_SOURCE_POLICY', 400);
  const providerBindings = selectedProviderBindings(policy, selection, bindingId);
  if (policy.mode === 'selected' && !hostedCapabilities().authoritativeReads) throw new HostedConnectorError('SELECTED_PROVIDER_UNAVAILABLE', 422);
  const db = await database();
  return await db.transaction().execute(async trx => {
    const { legacy, row: old } = await sourceThread(trx, p, threadId);
    await assertCurrentHostedActor(trx, p, true);
    if ((old?.revision ?? 0) !== expectedRevision) throw new HostedConnectorError('SOURCE_POLICY_STALE');
    if (legacy) {
      if (policy.mode !== 'auto') throw new HostedConnectorError('THREAD_CATEGORY_MISMATCH', 403);
      // Claim only on an explicit save, under the thread and actor locks.
      await trx.updateTable('threads').set({ organization_id: p.organizationId })
        .where('id', '=', threadId).where('user_id', '=', p.userId).where('organization_id', 'is', null)
        .returning('id').executeTakeFirstOrThrow();
    }
    if (policy.mode === 'selected') {
      for (const provider of policy.sources) {
        const id = providerBindings[provider]!;
        let categoryId: number;
        if (provider === 'notion') categoryId = (await assertKnowledgeBindingLive(p, id)).contract.scope.categoryId;
        else {
          const binding = await assertDriveBindingLive(p, id);
          if (binding.provider !== provider) throw new HostedConnectorError('BINDING_PROVIDER_MISMATCH', 403);
          categoryId = binding.categoryId;
        }
        const category = await trx.selectFrom('thread_categories').select('category_id').where('thread_id', '=', threadId)
          .where('category_id', '=', categoryId).executeTakeFirst();
        if (!category) throw new HostedConnectorError('THREAD_CATEGORY_MISMATCH', 403);
        await categoryAccess(trx, p, categoryId);
      }
    }
    const values = { owner_id: p.userId, organization_id: p.organizationId, revision: expectedRevision + 1,
      policy: JSON.stringify(policy), provider_bindings: JSON.stringify(providerBindings), binding_id: providerBindings.notion ?? null, updated_at: new Date().toISOString() };
    await trx.insertInto('thread_source_policies').values({ thread_id: threadId, ...values })
      .onConflict(c => c.column('thread_id').doUpdateSet(values)).execute();
    return { policy, revision: values.revision, providerBindings, bindingId: values.binding_id };
  });
}
