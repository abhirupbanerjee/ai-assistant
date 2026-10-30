import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Tool, CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import type { ValidateFunction } from 'ajv';
import type { ConnectionScope, ConnectorPrincipal } from '@/types/hosted-connectors';
import { connectorDigest, HostedConnectorError, NOTION_MCP_RESOURCE, officialNotionUrl, requireHostedStorage } from '@/lib/connectors/hosted-policy';
import { ensureNotionGrant } from './notion-oauth';

export interface CatalogEntry {
  readonly alias: string;
  readonly remote: Tool;
}
interface ValidatedCatalogEntry extends CatalogEntry {
  readonly inputValidator: ValidateFunction;
  readonly outputValidator?: ValidateFunction;
}
/** No remote schema loading, mutation/coercion/default insertion or weakened schemas. */
export function compileNotionSchema(schema: object) {
  const dialect = (schema as { $schema?: string }).$schema;
  if (dialect && !['https://json-schema.org/draft/2020-12/schema', 'http://json-schema.org/draft-07/schema#'].includes(dialect)) {
    throw new HostedConnectorError('UNSUPPORTED_SCHEMA_DIALECT', 502);
  }
  const options = { allErrors: true, strict: false, strictSchema: true, validateFormats: true, coerceTypes: false, useDefaults: false, removeAdditional: false } as const;
  // Unknown formats fail schema compilation rather than silently passing validation.
  // MCP schemas default to 2020-12; an explicitly older schema uses its own dialect.
  const ajv = dialect?.includes('draft-07') ? new Ajv(options) : new Ajv2020(options);
  addFormats(ajv);
  return ajv.compile(schema);
}
export interface NotionSdkClient {
  listTools: Client['listTools'];
  callTool: Client['callTool'];
  close(): Promise<void>;
}
export interface HostedReadAuthorization {
  /** Must be derived by the later server-side binding/policy executor, never request JSON. */
  scope: ConnectionScope;
  exactToolName: string;
  operation: 'read';
  authorizeArguments(args: Readonly<Record<string, unknown>>): Promise<void>;
}
/** Internal executor proof, never deserialized from user/model JSON. The callback must durably
 * fence/claim this exact manifest before dispatch; an operation name or boolean is not a grant. */
export interface HostedAuthorizedWrite {
  scope: ConnectionScope;
  operationId: string;
  manifestDigest: string;
  exactToolName: 'notion-create-pages' | 'notion-update-page';
  operation: 'draft_create' | 'draft_append';
  claimDispatch(args: Readonly<Record<string, unknown>>): Promise<void>;
}
/** Per-operation handle: intentionally no global client/token/catalog cache. */
export class NotionConnection {
  private catalog = new Map<string, ValidatedCatalogEntry>();
  readonly scope: ConnectionScope;
  constructor(scope: ConnectionScope, private client: NotionSdkClient,
    private assertLive: () => Promise<void>) { this.scope = Object.freeze({ ...scope }); }

  async discover(signal?: AbortSignal): Promise<readonly CatalogEntry[]> {
    this.catalog.clear();
    const entries = new Map<string, ValidatedCatalogEntry>();
    const names = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let bytes = 0;
    for (let page = 0; page < 32; page++) {
      signal?.throwIfAborted();
      await this.assertLive();
      const result = await this.client.listTools(cursor ? { cursor } : {}, { signal, timeout: 15_000 });
      bytes += Buffer.byteLength(JSON.stringify(result));
      if (bytes > 2_000_000 || entries.size + result.tools.length > 512) throw new HostedConnectorError('CATALOG_BUDGET_EXCEEDED', 502);
      for (const tool of result.tools) {
        if (names.has(tool.name)) throw new HostedConnectorError('DUPLICATE_REMOTE_TOOL', 502);
        names.add(tool.name);
        // Clone to retain exact original JSON schemas/metadata, without sharing mutable SDK values.
        const remote = structuredClone(tool);
        const alias = `notion_${connectorDigest({ scope: this.scope, name: remote.name }).slice(0, 56)}`;
        if (entries.has(alias)) throw new HostedConnectorError('CATALOG_ALIAS_COLLISION', 502);
        entries.set(alias, { alias, remote, inputValidator: compileNotionSchema(remote.inputSchema),
          outputValidator: remote.outputSchema ? compileNotionSchema(remote.outputSchema) : undefined });
      }
      if (!result.nextCursor) {
        await this.assertLive();
        this.catalog = entries;
        return [...entries.values()].map(entry => ({ alias: entry.alias, remote: structuredClone(entry.remote) }));
      }
      if (cursors.has(result.nextCursor)) throw new HostedConnectorError('CATALOG_CURSOR_CYCLE', 502);
      cursors.add(result.nextCursor);
      cursor = result.nextCursor;
    }
    throw new HostedConnectorError('CATALOG_BUDGET_EXCEEDED', 502);
  }

  /** Foundation read dispatch only: no writes, retries, REST fallback or arbitrary URI reads. */
  async executeRead(alias: string, args: Record<string, unknown>, authorization: HostedReadAuthorization,
    signal?: AbortSignal): Promise<CallToolResult> {
    const entry = this.catalog.get(alias);
    if (!entry) throw new HostedConnectorError('CATALOG_ENTRY_REQUIRED');
    if (!['notion-fetch', 'notion-get-self', 'notion-get-tool-access', 'notion-get-async-task'].includes(entry.remote.name)) {
      throw new HostedConnectorError('READ_OPERATION_UNSUPPORTED', 403);
    }
    if (authorization.operation !== 'read' || authorization.exactToolName !== entry.remote.name ||
        connectorDigest(authorization.scope) !== connectorDigest(this.scope)) throw new HostedConnectorError('READ_AUTHORIZATION_REQUIRED', 403);
    // Snapshot prevents caller changes while asynchronous authorization is in progress.
    const payload = structuredClone(args);
    if (!entry.inputValidator(payload)) throw new HostedConnectorError('INVALID_TOOL_ARGUMENTS', 400);
    await authorization.authorizeArguments(structuredClone(payload));
    signal?.throwIfAborted();
    await this.assertLive();
    const result = await this.client.callTool({ name: entry.remote.name, arguments: payload }, undefined,
      { signal, timeout: 30_000 });
    await this.assertLive();
    if (result.isError) return result as CallToolResult;
    if (entry.outputValidator && (result.structuredContent === undefined || !entry.outputValidator(result.structuredContent))) {
      throw new HostedConnectorError('INVALID_TOOL_RESULT', 502);
    }
    // Structured content, images, resources, warnings, _meta and isError remain intact.
    return result as CallToolResult;
  }
  /** No retry/fallback. Claim is the last authorization boundary before the SDK call. Once
   * claimed, even transport/output-validation failures must settle as possibly side-effecting. */
  async authorizedWrite(alias: string, args: Record<string, unknown>, proof: HostedAuthorizedWrite,
    signal?: AbortSignal): Promise<CallToolResult> {
    const entry = this.catalog.get(alias);
    const expected = proof.operation === 'draft_create' ? 'notion-create-pages' : proof.operation === 'draft_append' ? 'notion-update-page' : null;
    if (!entry || !expected || entry.remote.name !== expected || proof.exactToolName !== expected ||
        !proof.operationId || connectorDigest(proof.scope) !== connectorDigest(this.scope)) throw new HostedConnectorError('WRITE_AUTHORIZATION_REQUIRED', 403);
    const payload = structuredClone(args);
    if (!entry.inputValidator(payload) || connectorDigest({ name: expected, args: payload, scope: this.scope }) !== proof.manifestDigest) {
      throw new HostedConnectorError('WRITE_MANIFEST_MISMATCH', 403);
    }
    signal?.throwIfAborted();
    await this.assertLive();
    await proof.claimDispatch(structuredClone(payload));
    const result = await this.client.callTool({ name: expected, arguments: payload }, undefined, { signal, timeout: 30_000 });
    await this.assertLive();
    if (!result.isError && entry.outputValidator && (result.structuredContent === undefined || !entry.outputValidator(result.structuredContent))) {
      throw new HostedConnectorError('INVALID_TOOL_RESULT', 502);
    }
    return result as CallToolResult;
  }
  async close() { this.catalog.clear(); await this.client.close(); }
}

export async function openNotionConnection(p: ConnectorPrincipal, scope: ConnectionScope, options: {
  signal?: AbortSignal; fetcher?: typeof fetch;
} = {}): Promise<NotionConnection> {
  requireHostedStorage();
  if (p.userId !== scope.userId || p.organizationId !== scope.organizationId) throw new HostedConnectorError('PRINCIPAL_MISMATCH', 403);
  const { connection, grant } = await ensureNotionGrant(p, scope.connectionId, { signal: options.signal });
  if (connection.status !== 'connected' || connection.generation !== scope.generation ||
      connection.remote_user_id !== scope.remoteUserId || connection.remote_workspace_id !== scope.remoteWorkspaceId) {
    throw new HostedConnectorError('CONNECTION_SCOPE_CHANGED');
  }
  const assertLive = async () => {
    requireHostedStorage();
    const { getMcpConnection } = await import('@/lib/db/compat');
    const current = await getMcpConnection(p, scope.connectionId);
    if (current.status !== 'connected' || current.generation !== scope.generation || current.refresh_lease ||
        !current.expires_at || Date.parse(current.expires_at) <= Date.now() ||
        current.remote_user_id !== scope.remoteUserId || current.remote_workspace_id !== scope.remoteWorkspaceId) {
      throw new HostedConnectorError('CONNECTION_SCOPE_CHANGED');
    }
  };
  const transport = createNotionSdkTransport(grant.tokens.access_token, assertLive, options);
  // No sampling/elicitation/roots handlers: the remote server cannot request local/network actions.
  const client = new Client({ name: 'ai-assistant-notion', version: '1.0.0' }, { capabilities: {} });
  try {
    await client.connect(transport, { signal: options.signal, timeout: 15_000 });
    return new NotionConnection(Object.freeze({ ...scope }), client, assertLive);
  } catch {
    await client.close().catch(() => undefined);
    throw new HostedConnectorError('MCP_CONNECTION_FAILED', 502);
  }
}

/** Internal transport seam, also used by mocked wire-format tests. Never expose tokens in an API. */
export function createNotionSdkTransport(accessToken: string, assertLive: () => Promise<void>, options: {
  signal?: AbortSignal; fetcher?: typeof fetch;
} = {}) {
  const fetcher = options.fetcher ?? fetch;
  return new StreamableHTTPClientTransport(new URL(NOTION_MCP_RESOURCE), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` }, redirect: 'error' },
    fetch: async (input, init) => {
      const url = officialNotionUrl(input instanceof Request ? input.url : String(input));
      if (url.toString() !== NOTION_MCP_RESOURCE) throw new HostedConnectorError('UNEXPECTED_MCP_ENDPOINT', 502);
      await assertLive();
      return await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.any([
        AbortSignal.timeout(30_000), ...(init?.signal ? [init.signal] : []), ...(options.signal ? [options.signal] : []),
      ]) });
    },
    reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 },
  });
}
