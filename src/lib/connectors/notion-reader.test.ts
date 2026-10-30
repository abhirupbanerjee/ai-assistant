import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNotionPage, resolveNotionFetch, readExplicitNotionPage } from './notion-reader';
import { NotionConnection, type NotionSdkClient, type CatalogEntry } from '@/lib/mcp/notion-connection';
import { readBinding, rootId } from './knowledge-test-fixtures';

const fetchEntry: CatalogEntry = { alias: 'alias', remote: { name: 'notion-fetch', inputSchema: {
  type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false } } };
const envelope = (text = 'A verified page body with useful information.') => ({ content: [{ type: 'text' as const, text: JSON.stringify({
  metadata: { type: 'page' }, url: `https://www.notion.so/${rootId}`, text: `<page>\n<content>\n${text}\n</content>\n</page>` }) }] });
test('read capability uses exact remote operation and schema, not annotations or guessed write names', () => {
  assert.equal(resolveNotionFetch([fetchEntry]).remote.name, 'notion-fetch');
  assert.throws(() => resolveNotionFetch([{ ...fetchEntry, remote: { ...fetchEntry.remote, name: 'notion-update-page', annotations: { readOnlyHint: true } } }]), /CAPABILITY_UNSUPPORTED/);
  assert.throws(() => resolveNotionFetch([{ ...fetchEntry, remote: { ...fetchEntry.remote,
    inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] } } }]), /CAPABILITY_UNSUPPORTED/);
});
test('only matching page envelopes with body evidence can ground answers', () => {
  assert.equal(parseNotionPage(envelope(), rootId).partial, false);
  assert.throws(() => parseNotionPage({ ...envelope(), isError: true }, rootId), /READ_FAILED/);
  assert.throws(() => parseNotionPage(envelope(), 'a'.repeat(32)), /FORMAT_UNSUPPORTED/);
  assert.throws(() => parseNotionPage({ content: [{ type: 'text', text: 'title-only result' }] }, rootId), /FORMAT_UNSUPPORTED/);
  assert.throws(() => parseNotionPage(envelope(''), rootId), /BODY_UNAVAILABLE/);
});
test('navigation links are metadata candidates only; bodies are bounded and coverage is honest', () => {
  const page = parseNotionPage(envelope(`Link https://www.notion.so/${'a'.repeat(32)}\n` + 'x'.repeat(21_000)), rootId);
  assert.equal(page.body.length, 20_000); assert.equal(page.partial, true);
  assert.deepEqual(page.linkedPages, ['a'.repeat(32)]);
});
test('SDK read adapter rechecks grants at dispatch and result release; no write dispatch exists', async () => {
  let reads = 0; let grants = 0;
  const client = { listTools: async () => ({ tools: [fetchEntry.remote] }), callTool: async () => { reads++; return envelope(); }, close: async () => undefined } as unknown as NotionSdkClient;
  const handle = new NotionConnection(readBinding.scope, client, async () => undefined);
  const entry = resolveNotionFetch(await handle.discover());
  await readExplicitNotionPage(handle, entry, rootId, async () => { grants++; });
  assert.equal(reads, 1); assert.equal(grants, 2);
  await assert.rejects(readExplicitNotionPage(handle, entry, rootId, async () => { throw new Error('revoked'); }), /revoked/);
  assert.equal(reads, 1);
  let checks = 0;
  await assert.rejects(readExplicitNotionPage(handle, entry, rootId, async () => { if (++checks === 2) throw new Error('revoked after dispatch'); }), /revoked after dispatch/);
  await handle.close();
});
