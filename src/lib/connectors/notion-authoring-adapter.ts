import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { CatalogEntry, NotionConnection } from '@/lib/mcp/notion-connection';
import { compileNotionSchema } from '@/lib/mcp/notion-connection';
import { HostedConnectorError, connectorDigest } from './hosted-policy';
import { notionPageId, notionPageUrl } from './knowledge-policy';
import { resolveNotionFetch } from './notion-reader';
import { simpleDraftText } from './notion-authoring-policy';
import type { NotionDraftIntent } from '@/types/notion-authoring';

export function notionResultObject(result: CallToolResult): Record<string, unknown> {
  if (Buffer.byteLength(JSON.stringify(result)) > 256_000) throw new HostedConnectorError('NOTION_RESULT_TOO_LARGE', 502);
  let data: unknown = result.structuredContent;
  if (data === undefined) {
    const text = result.content.filter(c => c.type === 'text');
    if (text.length !== 1 || text[0].type !== 'text') throw new HostedConnectorError('NOTION_RESULT_UNSUPPORTED', 422);
    try { data = JSON.parse(text[0].text); } catch { throw new HostedConnectorError('NOTION_RESULT_UNSUPPORTED', 422); }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HostedConnectorError('NOTION_RESULT_UNSUPPORTED', 422);
  return data as Record<string, unknown>;
}
export interface AuthoringPage { id: string; title: string; body: string; parentId?: string; bodyHash: string; draftEditable: boolean }
/** Parent must be the immediate provider-reported parent, never inferred from arbitrary linked text.
 * Unknown envelopes fail closed; no heuristic approval/status detector. */
export function parseAuthoringPage(result: CallToolResult, id: string): AuthoringPage {
  if (result.isError) throw new HostedConnectorError('NOTION_READ_FAILED', 502);
  const p = notionResultObject(result);
  const metadata = p.metadata as Record<string, unknown> | undefined;
  if (metadata?.type !== 'page' || typeof p.url !== 'string' || notionPageId(p.url) !== id ||
      typeof p.text !== 'string' || p.truncated === true || Number(p.unknown_block_count || 0) > 0 ||
      p.is_archived === true || p.in_trash === true || metadata.is_archived === true) throw new HostedConnectorError('NOTION_PAGE_UNVERIFIABLE', 422);
  const content = p.text.match(/<content>\n?([\s\S]*?)\n?<\/content>/);
  const properties = p.text.match(/<properties>\s*([\s\S]*?)\s*<\/properties>/);
  let title: unknown = p.title;
  let pageProperties: Record<string, unknown> | undefined;
  if (properties) {
    try { pageProperties = JSON.parse(properties[1]); } catch { /* No trustworthy property schema. */ }
  }
  if (title === undefined && properties) {
    title = pageProperties?.title;
  }
  if (!content || typeof title !== 'string' || Buffer.byteLength(content[1]) > 16000 || /<unknown|<truncated|<unavailable/i.test(content[1])) {
    throw new HostedConnectorError('NOTION_PAGE_UNVERIFIABLE', 422);
  }
  const parent = (p.parent ?? metadata.parent) as { type?: string; page_id?: string } | undefined;
  let parentId: string | undefined;
  if (parent?.page_id && (!parent.type || parent.type === 'page_id')) parentId = notionPageId(parent.page_id);
  // Do not assume ordering of a multi-ancestor path. Only a single explicit parent-page
  // entry is unambiguous without a structured immediate-parent field.
  if (!parentId) {
    const path = p.text.match(/<ancestor-path>\s*<parent-page\s+url="([^"]+)"[^<>]*\/>\s*<\/ancestor-path>/);
    if (path) parentId = notionPageId(path[1]);
  }
  const verification = (p.verification ?? metadata.verification) as { state?: string } | undefined;
  const draftEditable = !!pageProperties && Object.keys(pageProperties).every(k => ['title', 'url'].includes(k)) &&
    (!verification || verification.state === 'unverified' || verification.state === 'none');
  return { id, title, body: content[1], parentId, bodyHash: connectorDigest(content[1]), draftEditable };
}

/** Exact reviewed operation/signature + original live AJV schema; no stale SQL or defaults. */
export function buildDraftMutation(catalog: readonly CatalogEntry[], intent: NotionDraftIntent, before?: AuthoringPage) {
  const name = intent.action === 'draft_create' ? 'notion-create-pages' : 'notion-update-page';
  const entry = catalog.find(e => e.remote.name === name);
  if (!entry) throw new HostedConnectorError('NOTION_WRITE_CAPABILITY_UNSUPPORTED', 422);
  let args: Record<string, unknown>;
  let expectedBody = intent.body;
  if (intent.action === 'draft_create') {
    args = { parent: { page_id: intent.rootId }, pages: [{ properties: { title: intent.title }, content: intent.body }], allow_async: false };
  } else {
    if (!before || !before.draftEditable || before.id !== intent.pageId || before.parentId !== intent.rootId || before.bodyHash !== intent.expectedBodyHash) {
      throw new HostedConnectorError('DRAFT_CHANGED', 409);
    }
    simpleDraftText(before.body, 16000);
    // Append after one exact terminal line, never replace the body or unsupported structures.
    if (!before.body.endsWith(intent.anchor) || before.body.split(intent.anchor).length !== 2) throw new HostedConnectorError('UNSAFE_DRAFT_PATCH', 422);
    expectedBody = `${before.body}\n\n${intent.body}`;
    args = { page_id: intent.pageId, command: 'update_content', content_updates: [
      { old_str: intent.anchor, new_str: `${intent.anchor}\n\n${intent.body}` },
    ], allow_async: false };
  }
  const props = entry.remote.inputSchema.properties as Record<string, unknown> | undefined;
  if (!props || Object.keys(args).some(k => !(k in props)) || !compileNotionSchema(entry.remote.inputSchema)(args)) {
    throw new HostedConnectorError('NOTION_WRITE_SCHEMA_UNSUPPORTED', 422);
  }
  return { entry, args, expectedBody };
}
export async function fetchAuthoringPage(handle: NotionConnection, catalog: readonly CatalogEntry[], id: string,
  assertGranted: () => Promise<void>, signal?: AbortSignal) {
  const entry = resolveNotionFetch(catalog);
  const args = { id: notionPageUrl(id) };
  const result = await handle.executeRead(entry.alias, args, { scope: handle.scope, exactToolName: entry.remote.name,
    operation: 'read', authorizeArguments: async supplied => {
      if (connectorDigest(supplied) !== connectorDigest(args)) throw new HostedConnectorError('READ_ARGUMENTS_CHANGED', 403);
      await assertGranted();
    } }, signal);
  await assertGranted();
  return parseAuthoringPage(result, id);
}
