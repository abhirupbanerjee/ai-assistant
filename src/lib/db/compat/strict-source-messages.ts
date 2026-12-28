import type { Kysely, Transaction } from 'kysely';
import type { DB } from '../db-types';
import { getReadyDb } from '../kysely';
import type { Message } from '@/types';
import type { ConnectorPrincipal, ProviderBindingSelection, SourcePolicy } from '@/types/hosted-connectors';
import { assertPrincipal, connectorDigest, HostedConnectorError, requireHostedStorage, validateSourcePolicy } from '@/lib/connectors/hosted-policy';
import { selectedProviderBindings, storedProviderBindings } from '@/lib/connectors/knowledge-policy';
import { assertCurrentHostedActor, assertHostedCategoryAccess } from './hosted-authorization';

export interface StrictSourceMessageGuard {
  principal: ConnectorPrincipal;
  commitTurn?: import('../../chat-runs/store').CommitTurn;
  checkpoint?: { turnId: string; requestDigest: string; output: import('./knowledge-read').StrictTurnOutput };
  revision: number;
  policy: SourcePolicy;
  providerBindings: ProviderBindingSelection;
  /** Recheck the captured exact binding revisions/scopes, categories, flags and cancellation.
   * Read-only: the callback must not try to update rows locked by this transaction. */
  assertLive: () => Promise<void>;
}

/** Lazy database injection keeps unit tests isolated from startup migrations and live storage. */
export function createStrictSourceMessageRepository(database: () => Promise<Kysely<DB>> = getReadyDb) {
  async function lockSnapshot(trx: Transaction<DB>, threadId: string, guard: StrictSourceMessageGuard) {
    const p = guard.principal;
    // Same serialization point as saveThreadSourcePolicy and claimStrictSourceTurn.
    const thread = await trx.selectFrom('threads').select('id').where('id', '=', threadId)
      .where('user_id', '=', p.userId).where('organization_id', '=', p.organizationId).forUpdate().executeTakeFirst();
    if (!thread) throw new HostedConnectorError('THREAD_NOT_FOUND', 404);
    const actor = await assertCurrentHostedActor(trx, p, true);
    const row = await trx.selectFrom('thread_source_policies').selectAll().where('thread_id', '=', threadId)
      .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).forShare().executeTakeFirst();
    if (!row || row.revision !== guard.revision || connectorDigest(JSON.parse(row.policy)) !== connectorDigest(guard.policy)) {
      throw new HostedConnectorError('SOURCE_POLICY_STALE');
    }
    const selected = selectedProviderBindings(guard.policy, guard.providerBindings);
    if (connectorDigest(storedProviderBindings(guard.policy, row.provider_bindings, row.binding_id)) !== connectorDigest(selected)) {
      throw new HostedConnectorError('SOURCE_POLICY_STALE');
    }
    // Freeze credentials and bindings through the final callback/commit. Read them again
    // after locking: a revocation that won the race must be observed by assertLive.
    for (const provider of Object.keys(selected).sort() as (keyof ProviderBindingSelection)[]) {
      const id = selected[provider]!;
      let categoryId: number;
      if (provider === 'notion') {
        const hint = await trx.selectFrom('knowledge_bindings').select('connection_id').where('id', '=', id)
          .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).executeTakeFirst();
        if (!hint) throw new HostedConnectorError('BINDING_NOT_FOUND', 404);
        // Match saveReadKnowledgeBinding's connection-before-binding lock order.
        const connection = await trx.selectFrom('mcp_connections').select('id').where('id', '=', hint.connection_id)
          .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).forShare().executeTakeFirst();
        const binding = await trx.selectFrom('knowledge_bindings').select(['connection_id', 'contract']).where('id', '=', id)
          .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).forShare().executeTakeFirst();
        if (!connection || !binding || binding.connection_id !== hint.connection_id) throw new HostedConnectorError('BINDING_SCOPE_CHANGED');
        categoryId = JSON.parse(binding.contract).scope.categoryId;
      } else {
        const binding = await trx.selectFrom('drive_bindings').select(['account_id', 'category_id', 'provider']).where('id', '=', id)
          .where('owner_id', '=', p.userId).where('organization_id', '=', p.organizationId).forShare().executeTakeFirst();
        if (!binding) throw new HostedConnectorError('DRIVE_BINDING_NOT_FOUND', 404);
        if (binding.provider !== provider) throw new HostedConnectorError('BINDING_PROVIDER_MISMATCH', 403);
        const account = await trx.selectFrom('user_connected_accounts').select('id').where('id', '=', binding.account_id)
          .where('user_email', '=', actor.email).where('provider', '=', provider === 'google_drive' ? 'google' : 'microsoft')
          .forShare().executeTakeFirst();
        if (!account) throw new HostedConnectorError('DRIVE_RECONNECT_REQUIRED');
        categoryId = binding.category_id;
      }
      const category = await trx.selectFrom('thread_categories').select('category_id').where('thread_id', '=', threadId)
        .where('category_id', '=', categoryId).forShare().executeTakeFirst();
      if (!category) throw new HostedConnectorError('THREAD_CATEGORY_MISMATCH', 403);
      await assertHostedCategoryAccess(trx, p, categoryId, 'read', true);
    }
    await guard.assertLive();
  }

  async function guardedTransaction<T>(threadId: string, guard: StrictSourceMessageGuard, work: (trx: Transaction<DB>) => Promise<T>) {
    requireHostedStorage(); assertPrincipal(guard.principal); validateSourcePolicy(guard.policy);
    if (guard.policy.mode !== 'selected' || !Number.isSafeInteger(guard.revision) || guard.revision <= 0) {
      throw new HostedConnectorError('SOURCE_POLICY_STALE');
    }
    return await (await database()).transaction().execute(async trx => {
      await lockSnapshot(trx, threadId, guard);
      const result = await work(trx);
      // An insertion/deletion is still private here. A late stale error rolls back
      // the message AND output detachment; no compensating delete/visible window.
      await guard.assertLive();
      return result;
    });
  }

  async function deleteStrictSourceMessagesFromPoint(threadId: string, fromMessageId: string, guard: StrictSourceMessageGuard): Promise<number> {
    return await guardedTransaction(threadId, guard, async trx => {
      const ordered = await trx.selectFrom('messages').select('id').where('thread_id', '=', threadId)
        .orderBy('created_at', 'asc').orderBy('id', 'asc').execute();
      const anchorIndex = ordered.findIndex(row => row.id === fromMessageId);
      if (anchorIndex === -1) return 0;
      const ids = ordered.slice(anchorIndex).map(row => row.id);
      await trx.updateTable('thread_outputs').set({ message_id: null }).where('thread_id', '=', threadId)
        .where('message_id', 'in', ids).execute();
      const result = await trx.deleteFrom('messages').where('thread_id', '=', threadId).where('id', 'in', ids).executeTakeFirst();
      return Number(result.numDeletedRows ?? 0);
    });
  }

  async function addStrictSourceAssistantMessage(threadId: string, message: Message, guard: StrictSourceMessageGuard): Promise<void> {
    if (message.role !== 'assistant') throw new HostedConnectorError('ASSISTANT_MESSAGE_REQUIRED', 400);
    await guardedTransaction(threadId, guard, async trx => {
      await trx.insertInto('messages').values({ id: message.id, thread_id: threadId, role: 'assistant', content: message.content,
        sources_json: message.sources ? JSON.stringify(message.sources) : null,
        metadata_json: message.metadata ? JSON.stringify(message.metadata) : null }).execute();
      await guard.commitTurn?.(trx,message.id);
      if (guard.checkpoint) {
        const c = guard.checkpoint;
        const updated = await trx.updateTable('chat_source_turns').set({ output_checkpoint: JSON.stringify(c.output) })
          .where('id', '=', c.turnId).where('thread_id', '=', threadId).where('owner_id', '=', guard.principal.userId)
          .where('organization_id', '=', guard.principal.organizationId).where('request_digest', '=', c.requestDigest)
          .where('output_checkpoint', 'is', null).returning('id').executeTakeFirst();
        if (!updated) throw new HostedConnectorError('SOURCE_SUBMISSION_CHECKPOINT_CONFLICT');
      }
    });
  }

  return { deleteStrictSourceMessagesFromPoint, addStrictSourceAssistantMessage };
}

export const { deleteStrictSourceMessagesFromPoint, addStrictSourceAssistantMessage } = createStrictSourceMessageRepository();
