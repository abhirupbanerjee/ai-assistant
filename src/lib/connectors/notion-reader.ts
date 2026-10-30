import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { openNotionConnection, type CatalogEntry, type NotionConnection } from '@/lib/mcp/notion-connection';
import type { ConnectionScope, ConnectorPrincipal } from '@/types/hosted-connectors';
import { connectorDigest, HostedConnectorError } from './hosted-policy';
import { notionPageId, notionPageUrl } from './knowledge-policy';

/** Reviewed exact operation, not annotations or substring-based tool classification. */
export function resolveNotionFetch(catalog: readonly CatalogEntry[]) {
  const entry = catalog.find(e => e.remote.name === 'notion-fetch');
  const schema = entry?.remote.inputSchema;
  const properties = schema?.properties as Record<string, { type?: string }> | undefined;
  if (!entry || schema?.type !== 'object' || properties?.id?.type !== 'string' ||
      !Array.isArray(schema.required) || !schema.required.includes('id') || schema.required.some(k => k !== 'id')) {
    throw new HostedConnectorError('NOTION_FETCH_CAPABILITY_UNSUPPORTED', 422);
  }
  return entry;
}
export interface NotionPageRead { resourceId: string; location: string; body: string; contentHash: string; partial: boolean; linkedPages: string[] }
/** Known fetch page envelope only. Search titles, errors and arbitrary tool text are not body evidence. */
export function parseNotionPage(result: CallToolResult, requestedId: string): NotionPageRead {
  if (result.isError || Buffer.byteLength(JSON.stringify(result)) > 256_000) throw new HostedConnectorError('NOTION_READ_FAILED', 502);
  let payload: unknown = result.structuredContent;
  if (!payload) {
    const texts = result.content.filter(c => c.type === 'text');
    if (texts.length !== 1 || texts[0].type !== 'text') throw new HostedConnectorError('NOTION_FETCH_FORMAT_UNSUPPORTED', 422);
    try { payload = JSON.parse(texts[0].text); } catch { throw new HostedConnectorError('NOTION_FETCH_FORMAT_UNSUPPORTED', 422); }
  }
  const p = payload as { metadata?: { type?: string }; url?: string; text?: string };
  if (p?.metadata?.type !== 'page' || !p.url || notionPageId(p.url) !== requestedId || typeof p.text !== 'string') {
    throw new HostedConnectorError('NOTION_FETCH_FORMAT_UNSUPPORTED', 422);
  }
  const content = p.text.match(/<content>\n?([\s\S]*?)\n?<\/content>/);
  if (!content?.[1]?.trim()) throw new HostedConnectorError('NOTION_BODY_UNAVAILABLE', 422);
  const body = content[1].slice(0, 20_000);
  const linkedPages = [...new Set([...body.matchAll(/https:\/\/(?:www\.)?notion\.so\/[\w-]+/g)].flatMap(m => {
    try { return [notionPageId(m[0])]; } catch { return []; }
  }))].filter(id => id !== requestedId).slice(0, 30);
  return { resourceId: requestedId, location: notionPageUrl(requestedId), body, contentHash: connectorDigest(body),
    partial: content[1].length > body.length || /<truncated|<unknown|<unavailable/i.test(body), linkedPages };
}
export async function readExplicitNotionPage(handle: NotionConnection, entry: CatalogEntry, id: string,
  assertGranted: (id: string) => Promise<void>, signal?: AbortSignal) {
  const resourceId = notionPageId(id);
  const args = { id: notionPageUrl(resourceId) };
  const result = await handle.executeRead(entry.alias, args, { scope: handle.scope, exactToolName: entry.remote.name,
    operation: 'read', authorizeArguments: async supplied => {
      if (connectorDigest(supplied) !== connectorDigest(args)) throw new HostedConnectorError('READ_ARGUMENTS_CHANGED', 403);
      await assertGranted(resourceId);
    } }, signal);
  await assertGranted(resourceId); // Fence result release as well as dispatch.
  return parseNotionPage(result, resourceId);
}
export async function withNotionReader<T>(p: ConnectorPrincipal, scope: ConnectionScope,
  operation: (handle: NotionConnection, entry: CatalogEntry) => Promise<T>, signal?: AbortSignal) {
  const handle = await openNotionConnection(p, scope, { signal });
  try { return await operation(handle, resolveNotionFetch(await handle.discover(signal))); }
  finally { await handle.close(); }
}
