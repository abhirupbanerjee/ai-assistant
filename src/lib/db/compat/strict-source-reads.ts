import { randomUUID } from 'node:crypto';
import { getReadyDb } from '../kysely';
import type { StrictReadRunContract, StrictReadRunStatus, StrictReadRunSummary } from '../strict-source-reads-types';
import type { ConnectorPrincipal, ConnectorSource } from '@/types/hosted-connectors';
import { assertPrincipal, connectorDigest, HostedConnectorError, requireHostedStorage, validateSourcePolicy } from '@/lib/connectors/hosted-policy';
import { getChatSourceTurn } from './knowledge-foundation';
import { assertKnowledgeBindingLive, getThreadSourcePolicy, resolveSourcePolicyPrincipal } from './knowledge-read';
import { assertDriveBindingLive } from './drive-bindings';

export type { StrictReadRunContract, StrictReadRunStatus, StrictReadRunSummary } from '../strict-source-reads-types';
const runServices = { getReadyDb, getChatSourceTurn, getThreadSourcePolicy, assertKnowledgeBindingLive,
  assertDriveBindingLive, resolveSourcePolicyPrincipal };
type RunServices = typeof runServices;

/** Copy before any await: the caller cannot rewrite an authorization snapshot during validation. */
function snapshot(value: StrictReadRunContract): StrictReadRunContract {
  connectorDigest(value);
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json) > 256_000) throw new HostedConnectorError('CONTRACT_TOO_LARGE', 413);
  const contract = JSON.parse(json) as StrictReadRunContract;
  validateSourcePolicy(contract.policy);
  const policy = contract.policy;
  if (contract.version !== 1 || !contract.turnId || !contract.submissionId || contract.submissionId.length > 200 ||
      contract.policy.mode !== 'selected' || !Number.isFinite(Date.parse(contract.expiresAt)) ||
      !contract.bindings || typeof contract.bindings !== 'object' || Array.isArray(contract.bindings) ||
      !contract.budgets || contract.budgets.mutations !== 0 ||
      ![contract.budgets.requests, contract.budgets.bytes].every(n => Number.isSafeInteger(n) && n > 0) ||
      contract.policy.sources.some(provider => !contract.bindings[provider]) ||
      Object.keys(contract.bindings).some(provider => policy.mode !== 'selected' || !policy.sources.includes(provider as ConnectorSource)) ||
      Object.values(contract.bindings).some(binding => !binding || typeof binding.id !== 'string' ||
        !binding.id.trim() || binding.id !== binding.id.trim() || binding.id.length > 200 ||
        !Number.isSafeInteger(binding.revision) || binding.revision <= 0)) {
    throw new HostedConnectorError('INVALID_RUN_CONTRACT', 400);
  }
  return contract;
}

async function assertContractLive(p: ConnectorPrincipal, contract: StrictReadRunContract, services: RunServices, creating = false) {
  requireHostedStorage(); assertPrincipal(p);
  if (Date.parse(contract.expiresAt) <= Date.now()) throw new HostedConnectorError('STRICT_READ_RUN_EXPIRED');
  const db = await services.getReadyDb();
  const user = await db.selectFrom('users').select('email').where('id', '=', p.userId).executeTakeFirst();
  if (!user || connectorDigest(await services.resolveSourcePolicyPrincipal(user.email)) !== connectorDigest(p)) {
    throw new HostedConnectorError('ACTIVE_ORGANIZATION_REQUIRED', 403);
  }
  const turn = await services.getChatSourceTurn(p, contract.turnId);
  if (turn.submission_id !== contract.submissionId || connectorDigest(turn.policy) !== connectorDigest(contract.policy)) {
    throw new HostedConnectorError('TURN_CONTRACT_MISMATCH');
  }
  const thread = await db.selectFrom('threads').select('id').where('id', '=', turn.thread_id)
    .where('user_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
  if (!thread) throw new HostedConnectorError('THREAD_NOT_FOUND', 404);
  // Bind creation to the saved selection, not merely any bindings the owner happens to possess.
  if (creating) {
    const saved = await services.getThreadSourcePolicy(p, turn.thread_id);
    if (connectorDigest(saved.policy) !== connectorDigest(contract.policy) ||
        Object.entries(contract.bindings).some(([provider, binding]) => saved.providerBindings[provider as ConnectorSource] !== binding.id)) {
      throw new HostedConnectorError('SOURCE_POLICY_STALE');
    }
  }
  for (const [provider, binding] of Object.entries(contract.bindings)) {
    let categoryId: number;
    if (provider === 'notion') {
      categoryId = (await services.assertKnowledgeBindingLive(p, binding.id, binding.revision)).contract.scope.categoryId;
    } else {
      const live = await services.assertDriveBindingLive(p, binding.id, binding.revision);
      if (live.provider !== provider) throw new HostedConnectorError('BINDING_PROVIDER_MISMATCH', 403);
      categoryId = live.categoryId;
    }
    const category = await db.selectFrom('thread_categories').select('category_id').where('thread_id', '=', turn.thread_id)
      .where('category_id', '=', categoryId).executeTakeFirst();
    if (!category) throw new HostedConnectorError('THREAD_CATEGORY_MISMATCH', 403);
  }
}

export async function createStrictReadRun(p: ConnectorPrincipal, input: StrictReadRunContract, overrides: Partial<RunServices> = {}): Promise<string> {
  const contract = snapshot(input);
  const services = { ...runServices, ...overrides };
  await assertContractLive(p, contract, services, true);
  const db = await services.getReadyDb();
  const id = randomUUID();
  try {
    await db.insertInto('strict_source_read_runs').values({ id, turn_id: contract.turnId, owner_id: p.userId,
      organization_id: p.organizationId, submission_id: contract.submissionId, contract: JSON.stringify(contract), checkpoint: null }).execute();
  } catch (error) {
    if ((error as { code?: string }).code === '23505') throw new HostedConnectorError('SOURCE_SUBMISSION_REPLAY');
    throw error;
  }
  return id;
}

/** Checks the immutable turn and live binding revisions, not the mutable thread-policy revision.
 * The strict-chat executor must recheck its final submission-policy snapshot after provider I/O.
 */
export async function assertStrictReadRunLive(p: ConnectorPrincipal, id: string, overrides: Partial<RunServices> = {}) {
  requireHostedStorage(); assertPrincipal(p);
  const services = { ...runServices, ...overrides };
  const db = await services.getReadyDb();
  const row = await db.selectFrom('strict_source_read_runs').selectAll().where('id', '=', id)
    .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
  if (!row) throw new HostedConnectorError('RUN_NOT_FOUND', 404);
  if (!['created', 'active'].includes(row.status)) throw new HostedConnectorError('READ_RUN_TERMINAL');
  const contract = snapshot(JSON.parse(row.contract));
  if (contract.turnId !== row.turn_id || contract.submissionId !== row.submission_id) throw new HostedConnectorError('TURN_CONTRACT_MISMATCH');
  await assertContractLive(p, contract, services);
  return { ...row, contract };
}

/** Settlement remains available after flags, account authority or run expiry have changed. */
export async function setStrictReadRunState(p: ConnectorPrincipal, id: string, status: StrictReadRunStatus,
  summary: StrictReadRunSummary, overrides: Partial<RunServices> = {}) {
  assertPrincipal(p);
  if (!['active', 'succeeded', 'failed', 'canceled'].includes(status) ||
      ![summary.bodyReads, summary.failedReads].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 36) ||
      summary.bodyReads + summary.failedReads > 36) throw new HostedConnectorError('INVALID_READ_SUMMARY', 400);
  summary = { bodyReads: summary.bodyReads, failedReads: summary.failedReads };
  const services = { ...runServices, ...overrides };
  const db = await services.getReadyDb();
  await db.transaction().execute(async trx => {
    const row = await trx.selectFrom('strict_source_read_runs').select(['contract', 'status']).where('id', '=', id)
      .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).forUpdate().executeTakeFirst();
    if (!row || JSON.parse(row.contract).budgets?.mutations !== 0) throw new HostedConnectorError('READ_RUN_REQUIRED', 403);
    if (!['created', 'active'].includes(row.status)) return; // Never reopen or rewrite terminal rows.
    await trx.updateTable('strict_source_read_runs').set({ status, checkpoint: JSON.stringify({ version: 1, ...summary }) })
      .where('id', '=', id).where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).execute();
  });
}
