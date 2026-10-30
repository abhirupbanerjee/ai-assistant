import type { NotionDraftIntent, NotionWriteGrant } from '@/types/notion-authoring';
import type { KnowledgeBindingContract, SourcePolicy } from '@/types/hosted-connectors';
import { HostedConnectorError, hostedCapabilities, requireHostedStorage } from './hosted-policy';
import { notionPageId } from './knowledge-policy';

export function requireNotionWrites() {
  requireHostedStorage();
  const caps = hostedCapabilities();
  if (!caps.taskWrites || !caps.authoritativeReads) throw new HostedConnectorError('NOTION_WRITES_DISABLED', 503);
}
export function assertDraftGrant(binding: KnowledgeBindingContract, grant: NotionWriteGrant | null, intent: NotionDraftIntent) {
  if (!grant?.enabled || grant.bindingId !== intent.bindingId || grant.bindingRevision !== binding.revision ||
      intent.bindingRevision !== binding.revision || grant.revision !== intent.grantRevision ||
      !grant.rootIds.includes(intent.rootId) || !binding.readResources.includes(intent.rootId)) {
    throw new HostedConnectorError('DRAFT_WRITE_GRANT_REQUIRED', 403);
  }
}
export function assertDraftThreadPolicy(intent: NotionDraftIntent, saved: { revision: number; bindingId: string | null; policy: SourcePolicy } | null) {
  if (intent.threadId && (!saved || saved.revision !== intent.sourcePolicyRevision || saved.bindingId !== intent.bindingId ||
      saved.policy.mode !== 'selected' || !saved.policy.sources.includes('notion'))) throw new HostedConnectorError('NOTION_SOURCE_NOT_SELECTED', 403);
}
/** Deliberately small markdown subset: paragraphs, headings and simple unordered lists only.
 * No URLs, mentions, embeds, XML, templates, executable or unsupported block syntax. */
export function simpleDraftText(value: unknown, maxBytes = 8000): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() ||
      Buffer.byteLength(value) > maxBytes || /[<>\[\]{}|`\\\t\r\u0000-\u0008\u000b-\u001f]/.test(value) ||
      /(?:https?:|notion:|collection:|@|\.\.\.)/i.test(value) ||
      value.split('\n').some(line => /^\s+\S|^(?:>|\d+[.)] |\* |\+ |---|___|!)/.test(line) || line.length > 500)) {
    throw new HostedConnectorError('SIMPLE_DRAFT_TEXT_REQUIRED', 400);
  }
  return value;
}
export function parseDraftIntent(value: unknown): NotionDraftIntent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HostedConnectorError('INVALID_DRAFT_TASK', 400);
  const v = value as Record<string, unknown>;
  const common = ['version', 'operationId', 'bindingId', 'bindingRevision', 'grantRevision', 'taskText', 'rootId', 'threadId', 'sourcePolicyRevision', 'action', 'body'];
  const fields = v.action === 'draft_create' ? ['title'] : v.action === 'draft_append' ? ['pageId', 'expectedBodyHash', 'anchor'] : [];
  if (!fields.length || Object.keys(v).some(k => ![...common, ...fields].includes(k)) || v.version !== 1 ||
      typeof v.operationId !== 'string' || !/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(v.operationId) ||
      typeof v.bindingId !== 'string' || v.bindingId.length > 100 || !v.bindingId ||
      !Number.isSafeInteger(v.bindingRevision) || Number(v.bindingRevision) < 1 ||
      !Number.isSafeInteger(v.grantRevision) || Number(v.grantRevision) < 1 ||
      typeof v.taskText !== 'string' || v.taskText.trim().length < 8 || v.taskText.length > 1000 ||
      v.threadId !== undefined && (typeof v.threadId !== 'string' || !v.threadId || v.threadId.length > 100 || !Number.isSafeInteger(v.sourcePolicyRevision)) ||
      v.threadId === undefined && v.sourcePolicyRevision !== undefined) throw new HostedConnectorError('INVALID_DRAFT_TASK', 400);
  if (notionPageId(v.rootId) !== v.rootId) throw new HostedConnectorError('CANONICAL_ROOT_REQUIRED', 400);
  simpleDraftText(v.body);
  if (v.action === 'draft_create') {
    simpleDraftText(v.title, 200);
    if (String(v.title).includes('\n') || /^[#*-]/.test(String(v.title))) throw new HostedConnectorError('PLAIN_TITLE_REQUIRED', 400);
  } else {
    if (notionPageId(v.pageId) !== v.pageId || typeof v.expectedBodyHash !== 'string' || !/^[a-f\d]{64}$/.test(v.expectedBodyHash)) {
      throw new HostedConnectorError('DRAFT_TARGET_REQUIRED', 400);
    }
    simpleDraftText(v.anchor, 500);
    if (String(v.anchor).includes('\n')) throw new HostedConnectorError('SINGLE_LINE_ANCHOR_REQUIRED', 400);
  }
  return structuredClone(value) as NotionDraftIntent;
}
