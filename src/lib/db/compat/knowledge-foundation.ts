/** Internal durable stores; not public grants or a replacement for later policy executors. */
import { randomUUID } from 'node:crypto';
import { getReadyDb as getDb } from '../kysely';
import { getMcpConnection } from './mcp-connections';
import { assertCurrentHostedActor } from './hosted-authorization';
import { assertDriveBindingLive } from './drive-bindings';
import { assertKnowledgeBindingLive, listKnowledgeBindings, resolveSourcePolicyPrincipal } from './knowledge-read';
import { assertPrincipal, connectorDigest, HostedConnectorError, requireHostedStorage, validateSourcePolicy } from '@/lib/connectors/hosted-policy';
import type { ConnectionScope, ConnectorPrincipal, KnowledgeBindingContract, KnowledgeRunContract, SourceEvidence, SourcePolicy } from '@/types/hosted-connectors';

function guard(p: ConnectorPrincipal) { requireHostedStorage(); assertPrincipal(p); }
async function assertScope(p: ConnectorPrincipal, scope: ConnectionScope) {
  guard(p);
  if (scope.userId !== p.userId || scope.organizationId !== p.organizationId ||
      !Number.isSafeInteger(scope.categoryId) || scope.categoryId <= 0 || !Number.isSafeInteger(scope.grantRevision) || scope.grantRevision <= 0) {
    throw new HostedConnectorError('INVALID_CONNECTION_SCOPE', 403);
  }
  const connection = await getMcpConnection(p, scope.connectionId);
  if (connection.status !== 'connected' || connection.generation !== scope.generation ||
      connection.remote_user_id !== scope.remoteUserId || connection.remote_workspace_id !== scope.remoteWorkspaceId) {
    throw new HostedConnectorError('CONNECTION_SCOPE_CHANGED');
  }
}
function boundedJson(value: unknown, maxBytes = 256_000) {
  connectorDigest(value); // Reject non-JSON values rather than silently dropping fields.
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json) > maxBytes) throw new HostedConnectorError('CONTRACT_TOO_LARGE', 413);
  return json;
}
export async function createKnowledgeBinding(p: ConnectorPrincipal, contract: KnowledgeBindingContract) {
  await assertScope(p, contract.scope);
  if (contract.version !== 1 || contract.revision !== 1 || !contract.navigationRoot ||
      !Array.isArray(contract.readResources) || !Array.isArray(contract.draftWriteResources) ||
      !Array.isArray(contract.relationResources) || !Array.isArray(contract.instructionRoots) || !Array.isArray(contract.templateRoots)) {
    throw new HostedConnectorError('INVALID_BINDING_CONTRACT', 400);
  }
  try { new Intl.DateTimeFormat('en', { timeZone: contract.timezone }); }
  catch { throw new HostedConnectorError('INVALID_TIMEZONE', 400); }
  const db = await getDb();
  const id = randomUUID();
  await db.insertInto('knowledge_bindings').values({ id, connection_id: contract.scope.connectionId,
    owner_id: p.userId, organization_id: p.organizationId, revision: 1, contract: boundedJson(contract) }).execute();
  return id;
}
export async function getKnowledgeBinding(p: ConnectorPrincipal, id: string) {
  guard(p);
  const db = await getDb();
  await assertCurrentHostedActor(db, p);
  const row = await db.selectFrom('knowledge_bindings').selectAll().where('id', '=', id)
    .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
  if (!row) throw new HostedConnectorError('BINDING_NOT_FOUND', 404);
  return { ...row, contract: JSON.parse(row.contract) as KnowledgeBindingContract };
}
export async function createKnowledgeRun(p: ConnectorPrincipal, contract: KnowledgeRunContract) {
  await assertScope(p, contract.binding.scope);
  validateSourcePolicy(contract.policy);
  if (contract.version !== 1 || contract.surface !== 'main_chat' || !contract.submissionId || !contract.task ||
      !Number.isFinite(Date.parse(contract.expiresAt)) || Date.parse(contract.expiresAt) <= Date.now() ||
      Object.values(contract.budgets).some(n => !Number.isSafeInteger(n) || n < 0)) throw new HostedConnectorError('INVALID_RUN_CONTRACT', 400);
  const binding = await getKnowledgeBinding(p, contract.bindingId);
  if (connectorDigest(binding.contract) !== connectorDigest(contract.binding)) throw new HostedConnectorError('BINDING_REVISION_CHANGED');
  const turn = await getChatSourceTurn(p, contract.turnId);
  if (turn.submission_id !== contract.submissionId || connectorDigest(turn.policy) !== connectorDigest(contract.policy)) throw new HostedConnectorError('TURN_CONTRACT_MISMATCH');
  const db = await getDb();
  const id = randomUUID();
  await db.insertInto('knowledge_runs').values({ id, binding_id: contract.bindingId, owner_id: p.userId,
    organization_id: p.organizationId, submission_id: contract.submissionId, contract: boundedJson(contract), checkpoint: null }).execute();
  return id;
}
export async function getKnowledgeRun(p: ConnectorPrincipal, id: string) {
  guard(p);
  const db = await getDb();
  const row = await db.selectFrom('knowledge_runs').selectAll().where('id', '=', id)
    .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
  if (!row) throw new HostedConnectorError('RUN_NOT_FOUND', 404);
  return { ...row, contract: JSON.parse(row.contract) as KnowledgeRunContract };
}
/** Insert-only attempts: a replay cannot replace the original policy. Conflict is explicit. */
export async function createChatSourceTurn(p: ConnectorPrincipal, threadId: string, submissionId: string, policy: SourcePolicy) {
  guard(p); validateSourcePolicy(policy);
  if (!submissionId || submissionId.length > 200) throw new HostedConnectorError('INVALID_SUBMISSION_ID', 400);
  const db = await getDb();
  const thread = await db.selectFrom('threads').select('id').where('id', '=', threadId)
    .where('user_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
  if (!thread) throw new HostedConnectorError('THREAD_NOT_FOUND', 404);
  const id = randomUUID();
  await db.insertInto('chat_source_turns').values({ id, owner_id: p.userId, organization_id: p.organizationId,
    thread_id: threadId, submission_id: submissionId, policy: boundedJson(policy) }).execute();
  return id;
}
export async function getChatSourceTurn(p: ConnectorPrincipal, id: string) {
  guard(p);
  const db = await getDb();
  const row = await db.selectFrom('chat_source_turns').selectAll().where('id', '=', id)
    .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
  if (!row) throw new HostedConnectorError('TURN_NOT_FOUND', 404);
  return { ...row, policy: JSON.parse(row.policy) as SourcePolicy };
}
const evidenceServices = { getDb, getChatSourceTurn, assertDriveBindingLive, assertKnowledgeBindingLive,
  listKnowledgeBindings, resolveSourcePolicyPrincipal };
type EvidenceServices = typeof evidenceServices;
/** Read-ledger checks are deliberately separate from authoring's existing assertScope. */
async function assertEvidence(p: ConnectorPrincipal, evidence: Omit<SourceEvidence, 'sourceId'>, services: EvidenceServices) {
  guard(p);
  const scope = evidence.scope;
  const db = await services.getDb();
  const user = await db.selectFrom('users').select('email').where('id', '=', p.userId).executeTakeFirst();
  if (!user || connectorDigest(await services.resolveSourcePolicyPrincipal(user.email)) !== connectorDigest(p)) {
    throw new HostedConnectorError('ACTIVE_ORGANIZATION_REQUIRED', 403);
  }
  const turn = await services.getChatSourceTurn(p, evidence.turnId);
  if (evidence.version !== 1 || (turn.policy.mode === 'selected' && !turn.policy.sources.includes(evidence.provider)) ||
      !scope || scope.userId !== p.userId || scope.organizationId !== p.organizationId ||
      !Number.isSafeInteger(scope.categoryId) || scope.categoryId <= 0 ||
      !Number.isSafeInteger(scope.grantRevision) || scope.grantRevision <= 0 ||
      !['body', 'partial'].includes(evidence.coverage) || typeof evidence.excerpt !== 'string' || !evidence.excerpt.trim() ||
      !/^[a-f\d]{64}$/.test(evidence.contentHash) || connectorDigest(evidence.excerpt) !== evidence.contentHash ||
      !Number.isFinite(Date.parse(evidence.fetchedAt)) || Date.parse(evidence.fetchedAt) > Date.now() ||
      typeof evidence.resourceId !== 'string' || !evidence.resourceId || typeof evidence.location !== 'string' || !evidence.location) {
    throw new HostedConnectorError('INVALID_EVIDENCE_RECORD', 400);
  }
  if ('kind' in scope) {
    if (scope.kind !== 'drive' || !['google_drive', 'onedrive'].includes(evidence.provider) || evidence.transport !== 'rest' ||
        Object.keys(scope).some(key => !['kind', 'userId', 'organizationId', 'categoryId', 'bindingId', 'grantRevision', 'accountFingerprint'].includes(key))) {
      throw new HostedConnectorError('BINDING_PROVIDER_MISMATCH', 403);
    }
    const binding = await services.assertDriveBindingLive(p, scope.bindingId, scope.grantRevision);
    if (binding.provider !== evidence.provider || binding.categoryId !== scope.categoryId || binding.accountFingerprint !== scope.accountFingerprint) {
      throw new HostedConnectorError('BINDING_SCOPE_CHANGED');
    }
    if (!binding.resourceIds.includes(evidence.resourceId)) throw new HostedConnectorError('RESOURCE_NOT_GRANTED', 403);
  } else {
    if (evidence.provider !== 'notion' || evidence.transport !== 'notion_mcp') throw new HostedConnectorError('BINDING_PROVIDER_MISMATCH', 403);
    const binding = (await services.listKnowledgeBindings(p)).find(b => connectorDigest(b.contract.scope) === connectorDigest(scope) &&
      b.contract.readResources.includes(evidence.resourceId));
    if (!binding) throw new HostedConnectorError('RESOURCE_NOT_GRANTED', 403);
    const live = await services.assertKnowledgeBindingLive(p, binding.id, scope.grantRevision);
    if (connectorDigest(live.contract.scope) !== connectorDigest(scope) || !live.contract.readResources.includes(evidence.resourceId)) {
      throw new HostedConnectorError('BINDING_SCOPE_CHANGED');
    }
  }
  const category = await db.selectFrom('thread_categories').select('category_id').where('thread_id', '=', turn.thread_id)
    .where('category_id', '=', scope.categoryId).executeTakeFirst();
  const thread = await db.selectFrom('threads').select('id').where('id', '=', turn.thread_id)
    .where('user_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
  if (!thread || !category) throw new HostedConnectorError('THREAD_CATEGORY_MISMATCH', 403);
}
export async function appendConnectorEvidence(p: ConnectorPrincipal, evidence: Omit<SourceEvidence, 'sourceId'>, expiresAt: string,
  overrides: Partial<EvidenceServices> = {}) {
  // Snapshot before asynchronous authorization so callers cannot mutate the checked record.
  evidence = JSON.parse(boundedJson(evidence)) as typeof evidence;
  const services = { ...evidenceServices, ...overrides };
  await assertEvidence(p, evidence, services);
  if (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now() || Date.parse(expiresAt) > Date.now() + 7 * 86400_000) {
    throw new HostedConnectorError('INVALID_EVIDENCE_RECORD', 400);
  }
  const sourceId = randomUUID();
  const record = { ...evidence, sourceId };
  const db = await services.getDb();
  await db.insertInto('connector_evidence').values({ id: sourceId, turn_id: evidence.turnId, owner_id: p.userId,
    organization_id: p.organizationId, record: boundedJson(record), expires_at: expiresAt }).execute();
  return record;
}
export async function getConnectorEvidence(p: ConnectorPrincipal, sourceId: string, overrides: Partial<EvidenceServices> = {}) {
  guard(p);
  const services = { ...evidenceServices, ...overrides };
  const db = await services.getDb();
  const row = await db.selectFrom('connector_evidence').selectAll().where('id', '=', sourceId)
    .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
  if (!row || !Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at) <= Date.now()) throw new HostedConnectorError('EVIDENCE_NOT_FOUND', 404);
  const evidence = JSON.parse(row.record) as SourceEvidence;
  if (evidence.sourceId !== row.id || evidence.turnId !== row.turn_id) throw new HostedConnectorError('INVALID_EVIDENCE_RECORD', 400);
  await assertEvidence(p, evidence, services);
  return evidence;
}
/** Read-only settlement surfaces reserved for Phase 2; no grant/claim/write dispatcher yet. */
export async function getConnectorTaskAuthorization(p: ConnectorPrincipal, id: string) {
  guard(p);
  const db = await getDb();
  return await db.selectFrom('connector_task_authorizations').selectAll().where('id', '=', id)
    .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
}
export async function getConnectorMutation(p: ConnectorPrincipal, id: string) {
  guard(p);
  const db = await getDb();
  return await db.selectFrom('connector_mutations').selectAll().where('id', '=', id)
    .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
}
