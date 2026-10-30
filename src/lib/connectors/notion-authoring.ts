import type { ConnectorPrincipal, KnowledgeBindingContract } from '@/types/hosted-connectors';
import type { NotionDraftEnvelope, NotionDraftIntent, NotionDraftReceipt, NotionDraftRecord, NotionWriteGrant } from '@/types/notion-authoring';
import { openNotionConnection, type NotionConnection } from '@/lib/mcp/notion-connection';
import { buildDraftMutation, fetchAuthoringPage, notionResultObject, type AuthoringPage } from './notion-authoring-adapter';
import { connectorDigest, HostedConnectorError } from './hosted-policy';
import { parseDraftIntent, requireNotionWrites } from './notion-authoring-policy';
import { notionPageId, notionPageUrl } from './knowledge-policy';

export interface DraftAuthority { binding: KnowledgeBindingContract; grant: NotionWriteGrant; draft?: NotionDraftRecord }
/** Repository methods are trusted server ports. No remote/model implementation of these ports. */
export interface NotionAuthoringRepository {
  lookup(p: ConnectorPrincipal, intent: NotionDraftIntent): Promise<NotionDraftReceipt | null>;
  authority(p: ConnectorPrincipal, intent: NotionDraftIntent): Promise<DraftAuthority>;
  assertLive(p: ConnectorPrincipal, envelope: NotionDraftEnvelope): Promise<void>;
  claim(p: ConnectorPrincipal, envelope: NotionDraftEnvelope): Promise<{ claimed: boolean; receipt: NotionDraftReceipt }>;
  dispatch(p: ConnectorPrincipal, envelope: NotionDraftEnvelope, manifest: object, digest: string): Promise<void>;
  checkpoint(p: ConnectorPrincipal, envelope: NotionDraftEnvelope, receipt: NotionDraftReceipt): Promise<void>;
  settle(p: ConnectorPrincipal, envelope: NotionDraftEnvelope, receipt: NotionDraftReceipt, draft?: NotionDraftRecord): Promise<NotionDraftReceipt>;
}
function baseReceipt(intent: NotionDraftIntent): NotionDraftReceipt {
  return { version: 1, operationId: intent.operationId, outcome: 'prepared', saved: false, warnings: [] };
}
/** Authenticated UI task only. One exact payload, one durable claim, no global task-prompt grant. */
export async function runNotionDraftTask(p: ConnectorPrincipal, raw: unknown, repo: NotionAuthoringRepository,
  options: { signal?: AbortSignal; open?: typeof openNotionConnection } = {}): Promise<NotionDraftReceipt> {
  const intent = parseDraftIntent(raw);
  // Replays return the original operation even after disconnect, expiry, or a kill switch.
  // Repository still checks principal membership, digest and ownership, and never re-dispatches.
  const existing = await repo.lookup(p, intent);
  if (existing) return existing;
  requireNotionWrites();
  const authority = await repo.authority(p, intent);
  const envelope: NotionDraftEnvelope = { version: 1, scope: authority.binding.scope, intent,
    bindingDigest: connectorDigest(authority.binding), requestDigest: connectorDigest(intent), grantRevision: authority.grant.revision,
    operations: [intent.action], maxOperations: 1, maxBytes: 20000, expiresAt: new Date(Date.now() + 120_000).toISOString() };
  const claim = await repo.claim(p, envelope);
  if (!claim.claimed) return claim.receipt;
  const receipt = baseReceipt(intent);
  let handle: NotionConnection | undefined;
  let dispatched = false;
  try {
    const live = async () => { options.signal?.throwIfAborted(); requireNotionWrites(); await repo.assertLive(p, envelope); };
    await live();
    handle = await (options.open ?? openNotionConnection)(p, envelope.scope, { signal: options.signal });
    const catalog = await handle.discover(options.signal);
    await live();
    // Independently validate the root as a provider page, not a database/title/search result.
    await fetchAuthoringPage(handle, catalog, intent.rootId, live, options.signal);
    let before: AuthoringPage | undefined;
    if (intent.action === 'draft_append') {
      const draft = authority.draft;
      if (!draft || draft.pageId !== intent.pageId || draft.rootId !== intent.rootId || draft.bodyHash !== intent.expectedBodyHash) {
        throw new HostedConnectorError('APP_DRAFT_REQUIRED', 403);
      }
      before = await fetchAuthoringPage(handle, catalog, intent.pageId, live, options.signal);
      if (before.title !== draft.title) throw new HostedConnectorError('DRAFT_CHANGED');
    }
    const { entry, args, expectedBody } = buildDraftMutation(catalog, intent, before);
    const digest = connectorDigest({ name: entry.remote.name, args, scope: envelope.scope });
    const result = await handle.authorizedWrite(entry.alias, args, { scope: envelope.scope, operationId: intent.operationId,
      operation: intent.action, exactToolName: entry.remote.name as 'notion-create-pages' | 'notion-update-page', manifestDigest: digest,
      claimDispatch: async supplied => {
        await live();
        if (connectorDigest(args) !== connectorDigest(supplied)) throw new HostedConnectorError('WRITE_MANIFEST_MISMATCH', 403);
        await repo.dispatch(p, envelope, { name: entry.remote.name, args: supplied, scope: envelope.scope,
          before: before ? { title: before.title, body: before.body, parentId: before.parentId } : null }, digest);
        dispatched = true;
      } }, options.signal);
    receipt.outcome = 'accepted_unverified';
    const data = notionResultObject(result);
    if (result.isError) {
      // Provider errors (including timeout) do not establish rollback/no-side-effect.
      receipt.outcome = 'uncertain'; receipt.warnings.push('PROVIDER_REPORTED_ERROR_CHECK_NOTION');
      return await repo.settle(p, envelope, receipt);
    }
    // Async results are retained and never retried. No arbitrary status_url is fetched.
    const task = (data.object === 'async_task' ? data : data.async_task) as Record<string, unknown> | undefined;
    if (task && typeof task.id === 'string' && /^[\w-]{1,200}$/.test(task.id)) {
      receipt.providerTaskId = task.id; receipt.outcome = 'queued';
      receipt.warnings.push('ASYNC_WRITE_PENDING_NO_AUTOMATIC_RETRY');
      await repo.checkpoint(p, envelope, receipt); // Durable task handle BEFORE polling/waiting.
      const operation = task.operation as { surface?: string; name?: string } | undefined;
      if (operation?.surface !== 'mcp' || operation.name !== (intent.action === 'draft_create' ? 'create_pages' : 'update_page')) {
        receipt.outcome = 'uncertain'; receipt.warnings.push('ASYNC_OPERATION_UNVERIFIABLE');
        return await repo.settle(p, envelope, receipt);
      }
      // Poll only the discovered, exact read-only schema, with this provider task ID.
      const poll = catalog.find(e => e.remote.name === 'notion-get-async-task');
      if (poll) {
        const { compileNotionSchema } = await import('@/lib/mcp/notion-connection');
        const pollArgs = { task_id: task.id };
        const props = poll.remote.inputSchema.properties as Record<string, { type?: string }> | undefined;
        if (props?.task_id?.type === 'string' && poll.remote.inputSchema.required?.includes('task_id') && compileNotionSchema(poll.remote.inputSchema)(pollArgs)) {
          for (let i = 0; i < 2; i++) {
            const seconds = Number(task.poll_after_seconds ?? 2);
            if (!Number.isFinite(seconds) || seconds < 0 || seconds > 3) break;
            await new Promise(resolve => setTimeout(resolve, Math.max(1, seconds) * 1000));
            await live();
            const status = notionResultObject(await handle.executeRead(poll.alias, pollArgs, { scope: envelope.scope,
              exactToolName: poll.remote.name, operation: 'read', authorizeArguments: async supplied => {
                if (connectorDigest(supplied) !== connectorDigest(pollArgs)) throw new HostedConnectorError('ASYNC_TASK_MISMATCH', 403);
                await live();
              } }, options.signal));
            if (status.status === 'succeeded' && status.result && typeof status.result === 'object') {
              Object.assign(data, status.result); delete data.object; delete data.async_task; receipt.outcome = 'accepted_unverified'; break;
            }
            if (status.status === 'failed') { receipt.outcome = 'uncertain'; break; }
            if (!['queued', 'running', 'retrying'].includes(String(status.status))) break;
          }
        }
      }
      if (receipt.outcome !== 'accepted_unverified') return await repo.settle(p, envelope, receipt);
    }
    const providerWarnings = data.warnings ?? result._meta?.warnings;
    if (providerWarnings !== undefined) {
      if (!Array.isArray(providerWarnings) || providerWarnings.length) {
        receipt.warnings.push('PROVIDER_CHANGED_OR_IGNORED_INPUT'); receipt.outcome = 'partial';
      }
    }
    let id: string;
    if (intent.action === 'draft_create') {
      const pages = data.pages as { id?: unknown; url?: unknown }[] | undefined;
      if (!Array.isArray(pages) || pages.length !== 1 || typeof pages[0].id !== 'string') throw new HostedConnectorError('CREATED_ID_UNVERIFIABLE', 422);
      id = notionPageId(pages[0].id);
      if (id === intent.rootId || authority.binding.readResources.includes(id)) throw new HostedConnectorError('CREATED_ID_UNVERIFIABLE', 422);
    } else {
      if (typeof data.page_id !== 'string' || notionPageId(data.page_id) !== intent.pageId) throw new HostedConnectorError('UPDATED_ID_UNVERIFIABLE', 422);
      id = intent.pageId;
    }
    receipt.resourceId = id; receipt.location = notionPageUrl(id);
    // A create-result ID is a provisional readback target only, not an expanded read/write grant.
    const after = await fetchAuthoringPage(handle, catalog, id, live, options.signal);
    const title = intent.action === 'draft_create' ? intent.title : before!.title;
    if (after.parentId !== intent.rootId || after.title !== title || after.body !== expectedBody) {
      receipt.warnings.push('MATERIAL_READBACK_MISMATCH');
      return await repo.settle(p, envelope, receipt);
    }
    receipt.bodyHash = after.bodyHash;
    if (receipt.outcome === 'partial') return await repo.settle(p, envelope, receipt);
    await live();
    receipt.saved = true; receipt.outcome = 'succeeded'; receipt.warnings = [];
    return await repo.settle(p, envelope, receipt, { pageId: id, rootId: intent.rootId, bodyHash: after.bodyHash, title, bindingId: intent.bindingId });
  } catch (e) {
    receipt.saved = false;
    if (dispatched) {
      if (receipt.outcome === 'prepared') receipt.outcome = 'uncertain';
      receipt.warnings.push('WRITE_NOT_VERIFIED_DO_NOT_RESUBMIT');
    } else {
      receipt.outcome = options.signal?.aborted ? 'canceled_before_dispatch' : 'failed_no_side_effect';
      receipt.warnings.push(e instanceof HostedConnectorError ? e.code : 'DRAFT_PREFLIGHT_FAILED');
    }
    return await repo.settle(p, envelope, receipt);
  } finally { await handle?.close().catch(() => undefined); }
}
