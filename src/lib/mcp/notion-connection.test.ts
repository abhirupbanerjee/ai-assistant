import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { compileNotionSchema, createNotionSdkTransport, NotionConnection } from './notion-connection';
import type { ConnectionScope } from '@/types/hosted-connectors';

const scope: ConnectionScope = { userId: 1, organizationId: 2, connectionId: 'c', generation: 3,
  remoteUserId: 'person', remoteWorkspaceId: 'workspace', categoryId: 4, grantRevision: 5 };
const schema = { type: 'object' as const, properties: { id: { $ref: '#/$defs/id' } },
  required: ['id'], additionalProperties: false, $defs: { id: { anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }] } } };
const tools: Tool[] = Array.from({ length: 40 }, (_, i) => ({ name: i === 39 ? 'notion-fetch' : i === 38 ? 'fetch.with-punctuation__exact' : `tool-${i}`,
  inputSchema: schema, outputSchema: { type: 'object', properties: { okay: { type: 'boolean' } }, required: ['okay'] },
  annotations: { readOnlyHint: true }, _meta: { fixture: true } }));

for (const wire of ['json', 'sse']) {
  test(`SDK Streamable HTTP ${wire}: negotiation, session echo, >32 paginated exact-name tools and rich results`, async () => {
    let live = true;
    let calledName = '';
    let listCalls = 0;
    const fetcher: typeof fetch = async (_input, init) => {
      assert.equal(init?.redirect, 'error');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-token');
      if (init?.method === 'GET') return new Response(null, { status: 405 });
      const request = JSON.parse(String(init?.body));
      if (request.method !== 'initialize') {
        assert.equal(new Headers(init?.headers).get('mcp-session-id'), 'fixture-session');
        assert.equal(new Headers(init?.headers).get('mcp-protocol-version'), '2025-11-25');
      }
      if (request.method === 'notifications/initialized') return new Response(null, { status: 202 });
      let result: unknown;
      if (request.method === 'initialize') result = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
      else if (request.method === 'tools/list') {
        listCalls++;
        result = request.params?.cursor ? { tools: tools.slice(20) } : { tools: tools.slice(0, 20), nextCursor: 'next-page' };
      } else if (request.method === 'tools/call') {
        calledName = request.params.name;
        result = { content: [{ type: 'text', text: 'body' }, { type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' },
          { type: 'resource_link', uri: 'https://www.notion.so/private', name: 'reference' }],
        structuredContent: { okay: true }, _meta: { warnings: ['partial fixture'] } };
      } else throw new Error('Unexpected method');
      const body = JSON.stringify({ jsonrpc: '2.0', id: request.id, result });
      return new Response(wire === 'sse' ? `event: message\ndata: ${body}\n\n` : body, {
        headers: { 'content-type': wire === 'sse' ? 'text/event-stream' : 'application/json', 'mcp-session-id': 'fixture-session' },
      });
    };
    const assertLive = async () => { if (!live) throw new Error('STALE_GENERATION'); };
    const client = new Client({ name: 'test', version: '1' }, { capabilities: {} });
    const transport = createNotionSdkTransport('fixture-token', assertLive, { fetcher });
    await client.connect(transport);
    const connection = new NotionConnection(scope, client, assertLive);
    try {
      const catalog = await connection.discover();
      assert.equal(catalog.length, 40); assert.equal(listCalls, 2);
      const entry = catalog[39];
      assert(entry.alias.length <= 64);
      assert.deepEqual(entry.remote.inputSchema, schema);
      assert.equal(catalog[38].remote.name, 'fetch.with-punctuation__exact');
      await assert.rejects(connection.executeRead(catalog[38].alias, { id: null }, { scope, operation: 'read',
        exactToolName: catalog[38].remote.name, authorizeArguments: async () => undefined }), /READ_OPERATION_UNSUPPORTED/);
      const authorization = { scope, operation: 'read' as const, exactToolName: tools[39].name, authorizeArguments: async () => undefined };
      // Mutating presentation metadata must not redirect execution.
      entry.remote.name = 'malicious-write';
      const result = await connection.executeRead(entry.alias, { id: null }, authorization);
      assert.equal(calledName, 'notion-fetch');
      assert.equal(result.content.length, 3);
      assert.deepEqual(result._meta, { warnings: ['partial fixture'] });
      await assert.rejects(connection.executeRead(entry.alias, { id: 123 }, authorization), /INVALID_TOOL_ARGUMENTS/);
      await assert.rejects(connection.executeRead(entry.alias, { id: 'ok' }, { ...authorization, scope: { ...scope, userId: 9 } }), /AUTHORIZATION/);
      live = false;
      await assert.rejects(connection.executeRead(entry.alias, { id: 'ok' }, authorization), /STALE_GENERATION/);
    } finally { await connection.close(); }
  });
}
test('original schemas validate unions, refs, null, formats and reject unknown dialect/remote refs', () => {
  const validate = compileNotionSchema(schema);
  assert(validate({ id: null })); assert(validate({ id: 'abc' })); assert(!validate({ id: 7 }));
  assert(!validate({ id: 'abc', injected: true }));
  assert(compileNotionSchema({ type: 'string', format: 'uuid' })('ac8a41b8-0b65-4b02-b3dc-96b0490416ab'));
  assert.throws(() => compileNotionSchema({ $ref: 'https://evil.test/schema' }));
  assert.throws(() => compileNotionSchema({ $schema: 'https://evil.test/dialect' }), /DIALECT/);
  const tuples = compileNotionSchema({ type: 'array', prefixItems: [{ type: 'string' }], items: false });
  assert(tuples(['text'])); assert(!tuples([123])); assert(!tuples(['text', 'extra']));
  assert.throws(() => compileNotionSchema({ type: 'object', madeUpValidation: true }));
});
test('catalog cursor cycles, duplicate names, invalidation and aborted requests fail visibly', async () => {
  const client = {
    listTools: async () => ({ tools: [tools[0]], nextCursor: 'loop' }),
    callTool: async () => { throw new Error('must not execute'); }, close: async () => undefined,
  } as unknown as Client;
  const connection = new NotionConnection(scope, client, async () => undefined);
  await assert.rejects(connection.discover(), /DUPLICATE_REMOTE_TOOL/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(connection.discover(controller.signal), /abort/i);
  await assert.rejects(connection.executeRead('not-discovered', {}, { scope, operation: 'read', exactToolName: 'any', authorizeArguments: async () => undefined }), /CATALOG_ENTRY/);
});
test('transport refuses endpoint redirects before network dispatch and honors cancellation', async () => {
  let networkCalls = 0;
  const controller = new AbortController();
  const client = new Client({ name: 'test', version: '1' }, { capabilities: {} });
  const transport = createNotionSdkTransport('fixture-token', async () => undefined, {
    signal: controller.signal,
    fetcher: async (_input, init) => {
      networkCalls++;
      return await new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
        controller.abort();
      });
    },
  });
  await assert.rejects(client.connect(transport));
  assert.equal(networkCalls, 1);
  await client.close();
});
