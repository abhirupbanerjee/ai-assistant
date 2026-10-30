import { randomBytes, randomUUID } from 'node:crypto';
import { discoverOAuthServerInfo, exchangeAuthorization, refreshAuthorization, registerClient, startAuthorization } from '@modelcontextprotocol/sdk/client/auth.js';
import type { AuthorizationServerMetadata, OAuthClientInformationFull, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { ConnectorPrincipal } from '@/types/hosted-connectors';
import { assertPrincipal, connectorDigest, hostedCallbackUrl, HostedConnectorError, NOTION_MCP_ISSUER, NOTION_MCP_RESOURCE,
  officialNotionUrl, openConnectorSecret, requireHostedStorage, sealConnectorSecret } from '@/lib/connectors/hosted-policy';
import type { McpConnection } from '@/lib/db/compat/mcp-connections';
import { readHostedBody } from '@/lib/connectors/hosted-http';

export interface NotionOAuthContext {
  metadata: AuthorizationServerMetadata;
  registration: OAuthClientInformationFull;
  verifier: string;
  redirectUri: string;
}
export interface NotionGrant {
  tokens: OAuthTokens;
  metadata: AuthorizationServerMetadata;
  identity: { userId: string; workspaceId: string } | null;
}
export function validateNotionMetadata(metadata: AuthorizationServerMetadata) {
  if (metadata.issuer !== NOTION_MCP_ISSUER || !metadata.code_challenge_methods_supported?.includes('S256') ||
      !metadata.response_types_supported.includes('code') ||
      (metadata.grant_types_supported && !metadata.grant_types_supported.includes('authorization_code'))) {
    throw new HostedConnectorError('UNSUPPORTED_OAUTH_METADATA', 502);
  }
  for (const endpoint of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.registration_endpoint]) {
    if (!endpoint) throw new HostedConnectorError('INCOMPLETE_OAUTH_METADATA', 502);
    officialNotionUrl(endpoint);
  }
}
/** Restricts SDK discovery, registration and token requests before sending any bytes. */
export function notionOAuthFetch(fetcher: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const url = officialNotionUrl(input instanceof Request ? input.url : String(input));
    const signal = AbortSignal.any([AbortSignal.timeout(15_000), ...(init?.signal ? [init.signal] : [])]);
    const response = await fetcher(url, { ...init, redirect: 'error', cache: 'no-store', signal });
    // Bound JSON metadata/token responses without echoing provider errors or credentials.
    const text = await readHostedBody(response.body, 256_000);
    return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}
export async function discoverNotionOAuth(fetcher: typeof fetch = fetch) {
  const info = await discoverOAuthServerInfo(NOTION_MCP_RESOURCE, { fetchFn: notionOAuthFetch(fetcher) });
  if (info.authorizationServerUrl !== NOTION_MCP_ISSUER || info.resourceMetadata?.resource !== NOTION_MCP_RESOURCE ||
      !info.resourceMetadata.authorization_servers?.includes(NOTION_MCP_ISSUER) || !info.authorizationServerMetadata) {
    throw new HostedConnectorError('OAUTH_RESOURCE_MISMATCH', 502);
  }
  validateNotionMetadata(info.authorizationServerMetadata);
  return info.authorizationServerMetadata;
}
export function validateNotionTokens(tokens: OAuthTokens, raw: Record<string, unknown>) {
  if (!tokens.access_token || tokens.token_type.toLowerCase() !== 'bearer' ||
      (tokens.expires_in !== undefined && (!Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0)) ||
      (raw.iss !== undefined && raw.iss !== NOTION_MCP_ISSUER) ||
      (raw.aud !== undefined && !(raw.aud === NOTION_MCP_RESOURCE || (Array.isArray(raw.aud) && raw.aud.includes(NOTION_MCP_RESOURCE))))) {
    throw new HostedConnectorError('INVALID_TOKEN_RESPONSE', 502);
  }
  const userId = raw.user_id;
  const workspaceId = raw.workspace_id;
  if ((userId === undefined) !== (workspaceId === undefined)) throw new HostedConnectorError('INVALID_REMOTE_IDENTITY', 502);
  if (userId !== undefined && (typeof userId !== 'string' || !userId || typeof workspaceId !== 'string' || !workspaceId)) {
    throw new HostedConnectorError('INVALID_REMOTE_IDENTITY', 502);
  }
  return typeof userId === 'string' && typeof workspaceId === 'string' ? { userId, workspaceId } : null;
}
export function tokenExpiresAt(tokens: OAuthTokens, now = Date.now()) {
  return tokens.expires_in === undefined ? null : new Date(now + tokens.expires_in * 1000).toISOString();
}
/** SDK strips extension fields: capture only the authenticated token response, never log it. */
function captureTokenResponse(metadata: AuthorizationServerMetadata, capture: (value: Record<string, unknown>) => void, fetcher = fetch) {
  const guarded = notionOAuthFetch(fetcher);
  return async (input: string | URL | Request, init?: RequestInit) => {
    const response = await guarded(input, init);
    const url = input instanceof Request ? input.url : String(input);
    if (url === metadata.token_endpoint && response.ok) capture(await response.clone().json() as Record<string, unknown>);
    return response;
  };
}
type OAuthCompat = typeof import('@/lib/db/compat/mcp-connections');
export type NotionOAuthStore = Pick<OAuthCompat, 'beginMcpConnection' | 'getMcpConnection' |
  'consumeMcpPending' | 'persistMcpGrant' | 'connectionSecretContext'>;
export async function startNotionOAuth(p: ConnectorPrincipal, sessionHash: string, connectionId?: string,
  options: { store?: NotionOAuthStore; fetcher?: typeof fetch } = {}) {
  requireHostedStorage(); assertPrincipal(p);
  if (!sessionHash || typeof sessionHash !== 'string') throw new HostedConnectorError('INVALID_OAUTH_SESSION', 400);
  // Preflight key and callback before reserving a connection or making a provider request.
  sealConnectorSecret({}, 'preflight');
  const redirectUri = hostedCallbackUrl();
  const store = options.store ?? await import('@/lib/db/compat');
  const connection = connectionId ? await store.getMcpConnection(p, connectionId) : undefined;
  const metadata = await discoverNotionOAuth(options.fetcher);
  const registration = connection?.registration_ciphertext
    ? openConnectorSecret<OAuthClientInformationFull>(connection.registration_ciphertext, store.connectionSecretContext(p, connection.id, 'registration'))
    : await registerClient(NOTION_MCP_ISSUER, { metadata, clientMetadata: {
      client_name: 'AI Assistant — Notion MCP', redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
    }, fetchFn: notionOAuthFetch(options.fetcher) });
  if (!registration.redirect_uris.includes(redirectUri) || registration.token_endpoint_auth_method !== 'none') {
    throw new HostedConnectorError('CLIENT_CONFIGURATION_CHANGED');
  }
  const state = randomBytes(32).toString('base64url');
  const { authorizationUrl, codeVerifier } = await startAuthorization(NOTION_MCP_ISSUER, {
    metadata, clientInformation: registration, redirectUrl: redirectUri, state, resource: NOTION_MCP_RESOURCE,
  });
  officialNotionUrl(authorizationUrl.toString());
  const pending = await store.beginMcpConnection(p, { existing: connection, registration,
    stateHash: connectorDigest(state), sessionHash,
    context: { metadata, registration, verifier: codeVerifier, redirectUri } satisfies NotionOAuthContext });
  return { connectionId: pending.id, authorizationUrl: authorizationUrl.toString() };
}
export async function finishNotionOAuth(p: ConnectorPrincipal, sessionHash: string, state: string, code: string | null,
  options: { store?: NotionOAuthStore; fetcher?: typeof fetch } = {}) {
  requireHostedStorage();
  const store = options.store ?? await import('@/lib/db/compat');
  const { connection, context } = await store.consumeMcpPending<NotionOAuthContext>(p, connectorDigest(state), sessionHash);
  if (!code) throw new HostedConnectorError('OAUTH_DENIED', 400);
  if (context.redirectUri !== hostedCallbackUrl()) throw new HostedConnectorError('CLIENT_CONFIGURATION_CHANGED');
  validateNotionMetadata(context.metadata);
  let raw: Record<string, unknown> = {};
  const tokens = await exchangeAuthorization(NOTION_MCP_ISSUER, { metadata: context.metadata,
    clientInformation: context.registration, authorizationCode: code, codeVerifier: context.verifier,
    redirectUri: context.redirectUri, resource: NOTION_MCP_RESOURCE,
    fetchFn: captureTokenResponse(context.metadata, value => { raw = value; }, options.fetcher),
  });
  const identity = validateNotionTokens(tokens, raw);
  // No expiry is not treated as a permanent token; status may connect but execution refuses it.
  const row = await store.persistMcpGrant(p, connection, { tokens, metadata: context.metadata, identity } satisfies NotionGrant,
    identity, tokenExpiresAt(tokens));
  return { id: row.id, status: row.status, identityResolved: Boolean(identity), expiryKnown: row.expires_at !== null };
}

/** Injectable store/network boundary for concurrent-refresh tests; default uses only compat. */
export interface NotionRefreshStore {
  get(p: ConnectorPrincipal, id: string): Promise<McpConnection>;
  claim(p: ConnectorPrincipal, row: McpConnection, lease: string): Promise<McpConnection | undefined>;
  persist(p: ConnectorPrincipal, row: McpConnection, grant: NotionGrant, identity: NotionGrant['identity'], expires: string | null, lease: string): Promise<McpConnection>;
  invalidate(p: ConnectorPrincipal, id: string, status: 'reconnect_required', generation: number): Promise<void>;
  context(p: ConnectorPrincipal, id: string, purpose: string): string;
}
export async function ensureNotionGrant(p: ConnectorPrincipal, id: string, options: {
  store?: NotionRefreshStore; fetcher?: typeof fetch; signal?: AbortSignal;
} = {}): Promise<{ connection: McpConnection; grant: NotionGrant }> {
  requireHostedStorage();
  const compat = options.store ? null : await import('@/lib/db/compat');
  const store: NotionRefreshStore = options.store ?? {
    get: compat!.getMcpConnection, claim: compat!.claimMcpRefresh, persist: compat!.persistMcpGrant,
    invalidate: compat!.invalidateMcpConnection, context: compat!.connectionSecretContext,
  };
  for (let attempt = 0; attempt < 100; attempt++) {
    options.signal?.throwIfAborted();
    const row = await store.get(p, id);
    if (!['connected', 'identity_unresolved'].includes(row.status) || !row.grant_ciphertext) throw new HostedConnectorError('RECONNECT_REQUIRED');
    if (row.refresh_lease) {
      if (!row.refresh_lease_until || Date.parse(row.refresh_lease_until) <= Date.now()) {
        await store.invalidate(p, id, 'reconnect_required', row.generation);
        throw new HostedConnectorError('REFRESH_UNCERTAIN_RECONNECT');
      }
      await new Promise(resolve => setTimeout(resolve, 50));
      continue;
    }
    const grant = openConnectorSecret<NotionGrant>(row.grant_ciphertext, store.context(p, id, 'grant'));
    if (row.expires_at && Date.parse(row.expires_at) > Date.now() + 60_000) return { connection: row, grant };
    // Unknown expiry is never inferred from token format or provider documentation.
    if (!row.expires_at || !grant.tokens.refresh_token) throw new HostedConnectorError('TOKEN_EXPIRY_OR_REFRESH_UNAVAILABLE');
    const lease = randomUUID();
    if (!await store.claim(p, row, lease)) continue;
    try {
      validateNotionMetadata(grant.metadata);
      const registration = openConnectorSecret<OAuthClientInformationFull>(row.registration_ciphertext!, store.context(p, id, 'registration'));
      let raw: Record<string, unknown> = {};
      const tokens = await refreshAuthorization(NOTION_MCP_ISSUER, { metadata: grant.metadata,
        clientInformation: registration, refreshToken: grant.tokens.refresh_token, resource: NOTION_MCP_RESOURCE,
        fetchFn: captureTokenResponse(grant.metadata, value => { raw = value; }, options.fetcher),
      });
      const refreshedIdentity = validateNotionTokens(tokens, raw);
      if (!raw.refresh_token || !tokens.expires_in || (refreshedIdentity &&
          (refreshedIdentity.userId !== grant.identity?.userId || refreshedIdentity.workspaceId !== grant.identity?.workspaceId))) {
        throw new HostedConnectorError('INVALID_ROTATION_RESPONSE');
      }
      const next = { ...grant, tokens };
      const connection = await store.persist(p, row, next, grant.identity, tokenExpiresAt(tokens), lease);
      // Rotation is durably persisted before any consumer gets the new credential.
      return { connection, grant: next };
    } catch {
      // Includes invalid_grant, timeout, DB failure and malformed rotation. Never replay.
      await store.invalidate(p, id, 'reconnect_required', row.generation);
      throw new HostedConnectorError('REFRESH_FAILED_RECONNECT');
    }
  }
  throw new HostedConnectorError('REFRESH_BUSY', 503);
}
