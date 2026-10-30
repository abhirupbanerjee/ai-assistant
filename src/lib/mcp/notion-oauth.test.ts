import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverNotionOAuth, ensureNotionGrant, finishNotionOAuth, startNotionOAuth, tokenExpiresAt,
  validateNotionMetadata, validateNotionTokens, type NotionGrant, type NotionOAuthContext, type NotionOAuthStore, type NotionRefreshStore } from './notion-oauth';
import { connectorDigest, NOTION_MCP_ISSUER as issuer, NOTION_MCP_RESOURCE as resource, openConnectorSecret, sealConnectorSecret } from '../connectors/hosted-policy';
import type { McpConnection } from '../db/compat/mcp-connections';
import type { AuthorizationServerMetadata } from '@modelcontextprotocol/sdk/shared/auth.js';

const p = { userId: 11, organizationId: 22 };
const metadata: AuthorizationServerMetadata = { issuer, authorization_endpoint: `${issuer}/authorize`,
  token_endpoint: `${issuer}/token`, registration_endpoint: `${issuer}/register`, response_types_supported: ['code'],
  code_challenge_methods_supported: ['S256'], grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['none'] };
const registration = { client_id: 'registered-client', redirect_uris: ['https://app.example.test/api/connectors/notion-mcp/callback'],
  token_endpoint_auth_method: 'none' as const };
function configure() {
  const env = { ...process.env };
  Object.assign(process.env, { HOSTED_KB_ENABLED: 'true', MCP_ENABLED: 'true', DATABASE_PROVIDER: 'postgres',
    DATA_SOURCE_ENCRYPTION_KEY: '12'.repeat(32), NEXTAUTH_URL: 'https://app.example.test' });
  return () => { process.env = env; };
}
function connection(): McpConnection {
  return { id: 'connection', owner_id: 11, organization_id: 22, provider: 'notion_mcp', resource, issuer,
    status: 'connected', remote_user_id: 'remote-user', remote_workspace_id: 'workspace', generation: 2, token_revision: 1,
    registration_ciphertext: null, grant_ciphertext: null, expires_at: new Date(Date.now() - 1000).toISOString(),
    refresh_lease: null, refresh_lease_until: null, oauth_started_at: null, created_at: '2026-01-01', updated_at: '2026-01-01' };
}
function provider(overrides: Partial<Record<string, unknown>> = {}): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    assert.equal(init?.redirect, 'error');
    if (url.includes('oauth-protected-resource')) return Response.json({ resource, authorization_servers: [issuer] });
    if (url.includes('oauth-authorization-server')) return Response.json({ ...metadata, ...overrides });
    if (url.endsWith('/register')) return Response.json(registration);
    if (url.endsWith('/token')) return Response.json({ access_token: 'new-access', refresh_token: 'new-refresh',
      token_type: 'Bearer', expires_in: 3600, user_id: 'remote-user', workspace_id: 'workspace', ...overrides });
    throw new Error(`Unexpected mock request ${url}`);
  };
}
test('SDK discovery requires official resource/issuer and advertised S256', async () => {
  assert.equal((await discoverNotionOAuth(provider())).issuer, issuer);
  await assert.rejects(discoverNotionOAuth(provider({ code_challenge_methods_supported: ['plain'] })), /UNSUPPORTED_OAUTH/);
  await assert.rejects(discoverNotionOAuth(provider({ token_endpoint: 'https://evil.test/token' })), /UNTRUSTED/);
  assert.throws(() => validateNotionMetadata({ ...metadata, issuer: 'https://evil.test' }), /UNSUPPORTED/);
  const foreign: typeof fetch = async () => Response.json({ resource, authorization_servers: ['https://127.0.0.1'] });
  await assert.rejects(discoverNotionOAuth(foreign));
});
test('token identity is paired, audience checked and expiry is returned metadata only', () => {
  const tokens = { access_token: 'opaque', token_type: 'Bearer' };
  assert.equal(validateNotionTokens(tokens, {}), null);
  assert.equal(tokenExpiresAt(tokens), null);
  assert.throws(() => validateNotionTokens(tokens, { user_id: 'only-one' }), /INVALID_REMOTE/);
  assert.throws(() => validateNotionTokens(tokens, { aud: 'notion-rest' }), /INVALID_TOKEN/);
  assert.throws(() => validateNotionTokens({ ...tokens, expires_in: -1 }, {}), /INVALID_TOKEN/);
  assert.equal(tokenExpiresAt({ ...tokens, expires_in: 60 }, 0), '1970-01-01T00:01:00.000Z');
});
test('reconnect discovery and registration failures leave the working grant unchanged; foreign ID fails before discovery', async () => {
  const restore = configure();
  try {
    for (const failure of ['metadata', 'registration', 'foreign', 'pending-save', 'disconnect'] as const) {
      const row = { ...connection(), grant_ciphertext: 'working-encrypted-grant' };
      const before = structuredClone(row);
      let commits = 0;
      let network = 0;
      const store = {
        getMcpConnection: async () => {
          if (failure === 'foreign') throw new Error('CONNECTION_NOT_FOUND');
          return structuredClone(row);
        },
        connectionSecretContext: () => 'context',
        beginMcpConnection: async (_p: unknown, prepared: { existing?: McpConnection }) => {
          commits++;
          assert.equal(prepared.existing?.generation, before.generation);
          if (failure === 'disconnect') {
            row.generation++; row.status = 'disconnected'; row.grant_ciphertext = '';
            throw new Error('CONNECTION_BUSY_OR_MISSING');
          }
          // Atomic store failure must not expose an intermediate grant reset.
          throw new Error('PENDING_SAVE_FAILED');
        },
      } as unknown as NotionOAuthStore;
      const fetcher: typeof fetch = async (input, init) => {
        network++;
        if (failure === 'metadata') return Response.json({ resource: 'wrong' });
        if (failure === 'registration' && String(input).endsWith('/register')) return new Response(null, { status: 503 });
        return await provider()(input, init);
      };
      await assert.rejects(startNotionOAuth(p, 'session-one', row.id, { store, fetcher }));
      if (failure !== 'disconnect') assert.deepEqual(row, before);
      else assert.equal(row.status, 'disconnected');
      assert.equal(commits, failure === 'pending-save' || failure === 'disconnect' ? 1 : 0);
      if (failure === 'foreign') assert.equal(network, 0);
    }
  } finally { restore(); }
});
test('OAuth start validates actor/session before discovery or connection creation', async () => {
  const restore = configure();
  try {
    let calls = 0;
    const fetcher: typeof fetch = async () => { calls++; throw new Error('must not request'); };
    await assert.rejects(startNotionOAuth({ userId: 0, organizationId: 22 }, 'session', undefined, { fetcher }));
    await assert.rejects(startNotionOAuth(p, '', undefined, { fetcher }), /INVALID_OAUTH_SESSION/);
    assert.equal(calls, 0);
  } finally { restore(); }
});
test('SDK PKCE flow persists context and consumes state once for the exact session before exchange', async () => {
  const restore = configure();
  try {
    let pending: { state: string; session: string; context: NotionOAuthContext } | undefined;
    let persisted: NotionGrant | undefined;
    let row = { ...connection(), status: 'pending' as const };
    const store: NotionOAuthStore = {
      getMcpConnection: async () => row,
      beginMcpConnection: async (_p, prepared) => {
        pending = { state: prepared.stateHash, session: prepared.sessionHash, context: prepared.context as NotionOAuthContext };
        return row;
      },
      connectionSecretContext: () => 'context',
      consumeMcpPending: async <T>(_p: unknown, state: string, session: string) => {
        if (!pending || pending.state !== state || pending.session !== session) throw new Error('INVALID_OAUTH_STATE');
        const context = pending.context;
        pending = undefined;
        return { connection: row, context: context as T };
      },
      persistMcpGrant: async (_p, _r, value, identity) => {
        persisted = value as NotionGrant;
        row = { ...row, remote_user_id: identity!.userId };
        return { ...row, status: 'connected' };
      },
    };
    const started = await startNotionOAuth(p, 'session-one', undefined, { store, fetcher: provider() });
    const url = new URL(started.authorizationUrl);
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('resource'), resource);
    assert.equal(url.searchParams.get('client_id'), 'registered-client');
    const state = url.searchParams.get('state')!;
    assert.equal(connectorDigest(state), pending!.state);
    assert(pending!.context.verifier.length >= 43);
    await assert.rejects(finishNotionOAuth(p, 'wrong-session', state, 'code', { store, fetcher: provider() }), /STATE/);
    const result = await finishNotionOAuth(p, 'session-one', state, 'code', { store, fetcher: provider() });
    assert.equal(result.identityResolved, true);
    assert.equal(persisted!.identity!.workspaceId, 'workspace'); // extension fields survived SDK parsing
    await assert.rejects(finishNotionOAuth(p, 'session-one', state, 'code', { store, fetcher: provider() }), /STATE/);
  } finally { restore(); }
});
function refreshFixture() {
  let row = connection();
  const context = () => 'secret-context';
  const grant: NotionGrant = { metadata, tokens: { access_token: 'old', refresh_token: 'old-refresh', token_type: 'Bearer' },
    identity: { userId: 'remote-user', workspaceId: 'workspace' } };
  row.grant_ciphertext = sealConnectorSecret(grant, context());
  row.registration_ciphertext = sealConnectorSecret(registration, context());
  let writes = 0;
  const store: NotionRefreshStore = {
    context, get: async () => ({ ...row }),
    claim: async (_p, previous, lease) => {
      if (row.refresh_lease || row.generation !== previous.generation) return;
      row = { ...row, refresh_lease: lease, refresh_lease_until: new Date(Date.now() + 45_000).toISOString() };
      return { ...row };
    },
    persist: async (_p, previous, next, _identity, expires, lease) => {
      assert.equal(row.refresh_lease, lease);
      assert.equal(row.generation, previous.generation);
      writes++;
      row = { ...row, generation: row.generation + 1, token_revision: row.token_revision + 1,
        expires_at: expires, grant_ciphertext: sealConnectorSecret(next, context()), refresh_lease: null, refresh_lease_until: null };
      return { ...row };
    },
    invalidate: async (_p, _id, status, generation) => {
      if (row.generation === generation) row = { ...row, status, grant_ciphertext: null, generation: generation + 1 };
    },
  };
  return { store, get: () => row, writes: () => writes };
}
test('concurrent workers refresh once; rotated credentials persist before either consumer receives them', async () => {
  const restore = configure();
  try {
    const fixture = refreshFixture();
    let calls = 0;
    const fetcher: typeof fetch = async (input, init) => {
      calls++;
      assert(String(init?.body).includes('refresh_token=old-refresh'));
      await new Promise(resolve => setTimeout(resolve, 20));
      return await provider()(input, init);
    };
    const [a, b] = await Promise.all([ensureNotionGrant(p, 'connection', { store: fixture.store, fetcher }),
      ensureNotionGrant(p, 'connection', { store: fixture.store, fetcher })]);
    assert.equal(calls, 1); assert.equal(fixture.writes(), 1);
    assert.equal(a.connection.generation, b.connection.generation);
    assert.equal(a.grant.tokens.access_token, 'new-access');
    assert.equal(openConnectorSecret<NotionGrant>(fixture.get().grant_ciphertext!, 'secret-context').tokens.refresh_token, 'new-refresh');
  } finally { restore(); }
});
for (const failure of ['invalid_grant', 'timeout', 'persistence', 'missing_rotation']) {
  test(`refresh ${failure} fails closed without replay`, async () => {
    const restore = configure();
    try {
      const fixture = refreshFixture();
      if (failure === 'persistence') fixture.store.persist = async () => { throw new Error('DB unavailable'); };
      let calls = 0;
      const fetcher: typeof fetch = async (input, init) => {
        calls++;
        if (failure === 'invalid_grant') return Response.json({ error: 'invalid_grant' }, { status: 400 });
        if (failure === 'timeout') throw new DOMException('Timed out', 'TimeoutError');
        return await provider(failure === 'missing_rotation' ? { refresh_token: undefined } : {})(input, init);
      };
      await assert.rejects(ensureNotionGrant(p, 'connection', { store: fixture.store, fetcher }), /REFRESH_FAILED_RECONNECT/);
      assert.equal(fixture.get().status, 'reconnect_required');
      assert.equal(fixture.get().grant_ciphertext, null);
      await assert.rejects(ensureNotionGrant(p, 'connection', { store: fixture.store, fetcher }), /RECONNECT_REQUIRED/);
      assert.equal(calls, 1);
    } finally { restore(); }
  });
}
test('expired refresh lease is never reclaimed after a crashed worker', async () => {
  const restore = configure();
  try {
    const fixture = refreshFixture();
    const row = fixture.get();
    row.refresh_lease = 'crashed-worker'; row.refresh_lease_until = '2000-01-01';
    await assert.rejects(ensureNotionGrant(p, 'connection', { store: fixture.store, fetcher: async () => { throw new Error('must not fetch'); } }), /REFRESH_UNCERTAIN_RECONNECT/);
    assert.equal(fixture.get().status, 'reconnect_required');
  } finally { restore(); }
});
