import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesHostedOrigin } from './notion-mcp-routes';
import { NextRequest } from 'next/server';
import { driveBindingsRoute, driveBindingRouteServices, threadSourcesRoute, threadSourceRouteServices, sourceAvailabilityRoute, sourceAvailabilityServices } from './knowledge-routes';
import { HostedConnectorError } from './hosted-policy';
import { readBinding } from './knowledge-test-fixtures';
import type { DriveBinding } from '@/lib/db/drive-bindings-types';

const binding: DriveBinding = { id: 'drive-binding', revision: 2, provider: 'google_drive', categoryId: 7,
  resourceIds: ['abcdefghijk'], accountId: 'real-connected-account', accountFingerprint: 'PRIVATE-FINGERPRINT' };
const capabilities = { hosted: true, authoritativeReads: true, taskWrites: false };
const principal = { userId: 1, organizationId: 1 };
const body = { provider: 'google_drive', categoryId: 7, accountId: 'real-connected-account', resourceIds: ['https://docs.google.com/document/d/abcdefghijk/edit'], expectedRevision: 0, confirmReadGrant: true };
function request(method = 'POST', data: unknown = body, headers: Record<string, string> = {}) {
  return new NextRequest('https://app.example.test/api/knowledge/drive-bindings', { method,
    headers: { cookie: 'next-auth.session-token=session', origin: 'https://app.example.test', 'Content-Type': 'application/json', ...headers },
    ...(method === 'GET' ? {} : { body: JSON.stringify(data) }) });
}
function services(): typeof driveBindingRouteServices {
  return { ...driveBindingRouteServices, knowledgeRequestPrincipal: async () => principal,
    hostedCapabilities: () => capabilities, listDriveBindings: async () => [binding], listDriveBindingAccounts: async () => [{ id: binding.accountId, provider: binding.provider, label: 'My Google account' }],
    listKnowledgeCategories: async () => [{ id: 7, name: 'Managed category' }], assertDriveBindingLive: async () => binding, saveDriveBinding: async () => binding };
}
test('source settings accept the internal Next listener only for the configured same-origin site', () => {
  const origin='https://app.example.test';
  const proxy = (headers:Record<string,string>={}) => new NextRequest('http://0.0.0.0:3000/api/threads/a/sources', {
    headers:{host:'app.example.test','sec-fetch-site':'same-origin',...headers}
  });
  assert.equal(matchesHostedOrigin(proxy(),origin),true);
  assert.equal(matchesHostedOrigin(proxy({host:'evil.test','x-forwarded-host':'app.example.test'}),origin),false);
  assert.equal(matchesHostedOrigin(proxy({'sec-fetch-site':'cross-site'}),origin),false);
  assert.equal(matchesHostedOrigin(new NextRequest('https://evil.test/'),origin),false);
});

test('Drive route normalizes exact resources, uses real account IDs, and strips fingerprints', async () => {
  const s = services(); let saved = false;
  s.saveDriveBinding = async (_p, input, id, revision) => {
    assert.deepEqual(input.resourceIds, ['abcdefghijk']); assert.equal(input.accountId, binding.accountId);
    assert.equal(id, undefined); assert.equal(revision, undefined); saved = true; return binding;
  };
  const response = await driveBindingsRoute(request(), s);
  assert.equal(response.status, 200); assert(saved);
  const raw = await response.text(); assert(!raw.includes('Fingerprint')); assert(!raw.includes('PRIVATE'));
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
});
test('Drive route exposes stale bindings for explicit CAS rebind without private account state', async () => {
  const s = services(); s.assertDriveBindingLive = async () => { throw new HostedConnectorError('DRIVE_REBIND_REQUIRED'); };
  const response = await driveBindingsRoute(request('GET'), s);
  const data = await response.json(); assert.equal(data.bindings[0].live, false); assert.equal(data.bindings[0].accountFingerprint, undefined);
  s.saveDriveBinding = async (_p, _input, id, revision) => { assert.equal(id, binding.id); assert.equal(revision, 2); return binding; };
  assert.equal((await driveBindingsRoute(request('PUT', { ...body, bindingId: binding.id, expectedRevision: 2 }), s)).status, 200);
});
test('Drive route rejects missing confirmation, oversized grants, duplicate IDs, bad URLs and missing CAS', async () => {
  for (const invalid of [{ ...body, confirmReadGrant: false }, { ...body, resourceIds: [] }, { ...body, resourceIds: Array(13).fill('abcdefghijk') },
    { ...body, resourceIds: ['abcdefghijk', 'https://docs.google.com/document/d/abcdefghijk/edit'] },
    { ...body, resourceIds: ['https://evil.test/document/d/abcdefghijk'] }, { ...body, accountId: 123 }, { ...body, expectedRevision: undefined }]) {
    assert.equal((await driveBindingsRoute(request('POST', invalid), services())).status, 400);
  }
  assert.equal((await driveBindingsRoute(request('PUT', { ...body, bindingId: binding.id }), services())).status, 400);
  const s = services(); s.hostedCapabilities = () => ({ ...capabilities, authoritativeReads: false });
  assert.equal((await driveBindingsRoute(request(), s)).status, 422);
});
test('real Drive route guards reject agent/workspace headers before authentication or DB access', async () => {
  for (const header of ['x-agent-bot-api-key', 'x-workspace-slug']) {
    const response = await driveBindingsRoute(request('GET', undefined, { [header]: '' }));
    assert.equal(response.status, 403); assert.equal((await response.json()).code, 'USER_SURFACE_REQUIRED');
  }
});
test('real Drive route rejects absent session cookies, cross-site mutations and mismatched app origins before DB access', async () => {
  const env = { ...process.env };
  Object.assign(process.env, { NEXTAUTH_URL: 'https://app.example.test', HOSTED_KB_ENABLED: 'true', MCP_ENABLED: 'true', DATABASE_PROVIDER: 'postgres' });
  try {
    for (const [headers, code, status] of [
      [{ cookie: '' }, 'SESSION_REQUIRED', 401],
      [{ origin: 'https://evil.test' }, 'CSRF_REJECTED', 403],
      [{ 'sec-fetch-site': 'cross-site' }, 'CSRF_REJECTED', 403],
    ] as const) {
      const response = await driveBindingsRoute(request('POST', body, headers));
      assert.equal(response.status, status); assert.equal((await response.json()).code, code);
    }
    const response = await driveBindingsRoute(new NextRequest('https://evil.test/api/knowledge/drive-bindings'));
    assert.equal(response.status, 403); assert.equal((await response.json()).code, 'APP_ORIGIN_MISMATCH');
  } finally { process.env = env; }
});
test('availability merges only live provider-tagged public bindings and hides account/connection details', async () => {
  const s: typeof sourceAvailabilityServices = { ...sourceAvailabilityServices, knowledgeRequestPrincipal: async () => principal,
    hostedCapabilities: () => capabilities, listKnowledgeBindings: async () => [{ id: 'notion', revision: 1, contract: readBinding }],
    assertKnowledgeBindingLive: async () => ({ id: 'notion', revision: 1, contract: readBinding }) as Awaited<ReturnType<typeof sourceAvailabilityServices.assertKnowledgeBindingLive>>,
    listDriveBindings: async () => [binding, { ...binding, id: 'stale' }],
    assertDriveBindingLive: async (_p, id) => { if (id === 'stale') throw new HostedConnectorError('DRIVE_REBIND_REQUIRED'); return binding; } };
  let response = await sourceAvailabilityRoute(request('GET'), s);
  const data = await response.json();
  assert.deepEqual(data.bindings.map((b: { provider: string }) => b.provider), ['notion', 'google_drive']);
  assert.equal(data.providers.find((p: { id: string }) => p.id === 'onedrive').available, false);
  const raw = JSON.stringify(data); for (const forbidden of ['Fingerprint', 'accountId', 'connectionId', 'remoteWorkspace', 'PRIVATE']) assert(!raw.includes(forbidden));
  s.hostedCapabilities = () => ({ ...capabilities, authoritativeReads: false });
  s.listDriveBindings = async () => { assert.fail('No binding access with authority disabled'); };
  response = await sourceAvailabilityRoute(request('GET'), s);
  assert.deepEqual((await response.json()).bindings, []);
});
test('thread route preserves provider map, Notion alias and policy CAS, and retains Auto after authority kill switch', async () => {
  const env = { ...process.env }; process.env.NEXTAUTH_URL = 'https://app.example.test';
  try {
    const policy = { version: 1 as const, mode: 'selected' as const, sources: ['notion', 'google_drive'] as const, webEnabled: false as const };
    const providerBindings = { notion: 'notion-binding', google_drive: binding.id };
    const s: typeof threadSourceRouteServices = { ...threadSourceRouteServices, getCurrentUser: async () => ({ email: 'owner@example.test' }) as Awaited<ReturnType<typeof threadSourceRouteServices.getCurrentUser>>,
      resolveSourcePolicyPrincipal: async () => principal, hostedCapabilities: () => capabilities,
      saveThreadSourcePolicy: async (_p, _thread, savedPolicy, legacy, revision, map) => {
        assert.equal(revision, 4); assert.equal(legacy, 'notion-binding'); assert.deepEqual(map, providerBindings);
        return { policy: savedPolicy, revision: 5, bindingId: legacy, providerBindings: map! };
      } };
    let response = await threadSourcesRoute(request('PUT', { policy, providerBindings, expectedRevision: 4 }), 'thread', s);
    assert.equal(response.status, 200); assert.deepEqual((await response.json()).providerBindings, providerBindings);
    s.hostedCapabilities = () => ({ ...capabilities, authoritativeReads: false });
    response = await threadSourcesRoute(request('PUT', { policy, providerBindings, expectedRevision: 4 }), 'thread', s);
    assert.equal(response.status, 422);
    s.saveThreadSourcePolicy = async (_p, _thread, savedPolicy, legacy, revision, map) => {
      assert.equal(savedPolicy.mode, 'auto'); assert.equal(legacy, null); assert.deepEqual(map, {});
      return { policy: savedPolicy, revision: revision + 1, bindingId: null, providerBindings: {} };
    };
    response = await threadSourcesRoute(request('PUT', { policy: { version: 1, mode: 'auto', webEnabled: true }, expectedRevision: 4 }), 'thread', s);
    assert.equal(response.status, 200);
    response = await threadSourcesRoute(request('PUT', {}, { origin: 'https://evil.test' }), 'thread', s);
    assert.equal(response.status, 403);
  } finally { process.env = env; }
});
