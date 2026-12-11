import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { hostedSessionHash, notionMcpRoute, type NotionRouteServices } from './notion-mcp-routes';
import { HostedConnectorError } from './hosted-policy';
import { GET as statusGET } from '@/app/api/connectors/notion-mcp/status/route';
import { POST as startPOST } from '@/app/api/connectors/notion-mcp/start/route';

function request(path: string, options: { method?: string; body?: string; headers?: Record<string, string> } = {}) {
  return new NextRequest(`https://app.example.test/api/connectors/notion-mcp/${path}`, {
    method: options.method || 'GET', body: options.body,
    headers: { cookie: '__Secure-next-auth.session-token=session-one', origin: 'https://app.example.test', ...options.headers },
  });
}
function configure() {
  const env = { ...process.env };
  Object.assign(process.env, { HOSTED_KB_ENABLED: 'true', MCP_ENABLED: 'true', DATABASE_PROVIDER: 'postgres', NEXTAUTH_URL: 'https://app.example.test' });
  return () => { process.env = env; };
}
function services(): NotionRouteServices {
  return { currentUser: async () => ({ email: 'signed-in@example.test' }), principal: async () => ({ userId: 1, organizationId: 2 }),
    list: async () => [], get: async () => { throw new HostedConnectorError('CONNECTION_NOT_FOUND', 404); },
    invalidate: async () => undefined,
    start: async () => ({ connectionId: 'connection', authorizationUrl: 'https://mcp.notion.com/authorize' }),
    finish: async () => ({ id: 'connection', status: 'connected', identityResolved: true, expiryKnown: true }) };
}
test('actual route entry points refuse disabled and agent/workspace surfaces without auth or provider access', async () => {
  const restore = configure();
  try {
    process.env.HOSTED_KB_ENABLED = 'false';
    const disabled = await statusGET(request('status'));
    assert.equal(disabled.status, 503); assert.equal((await disabled.json()).code, 'HOSTED_DISABLED');
    process.env.HOSTED_KB_ENABLED = 'true';
    const blocked = await startPOST(request('start', { method: 'POST', body: '{}', headers: { 'x-agent-bot-api-key': '' } }));
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).code, 'USER_SURFACE_REQUIRED');
    const workspace = await statusGET(request('status', { headers: { 'x-workspace-slug': 'workspace' } }));
    assert.equal(workspace.status, 403);
  } finally { restore(); }
});
test('routes enforce session, same-origin CSRF, bounded JSON, active principal and ownership', async () => {
  const restore = configure();
  try {
    const svc = services();
    assert.equal((await notionMcpRoute('start', request('start', { method: 'POST', body: '{}', headers: { origin: 'https://evil.test' } }), svc)).status, 403);
    assert.equal((await notionMcpRoute('status', request('status', { headers: { cookie: '' } }), svc)).status, 401);
    assert.equal((await notionMcpRoute('start', request('start', { method: 'POST', body: '{' }), svc)).status, 400);
    assert.equal((await notionMcpRoute('start', request('start', { method: 'POST', body: JSON.stringify({ token: 'must-not-accept' }) }), svc)).status, 400);
    svc.currentUser = async () => null;
    assert.equal((await notionMcpRoute('status', request('status'), svc)).status, 401);
    svc.currentUser = async () => ({ email: 'signed-in@example.test' });
    assert.equal((await notionMcpRoute('disconnect', request('disconnect', { method: 'POST', body: '{"connectionId":"00000000-0000-0000-0000-000000000000"}' }), svc)).status, 404);
  } finally { restore(); }
});
test('session binding changes across logins, status is private, callback has no open redirect or secret reflection', async () => {
  const restore = configure();
  try {
    assert.notEqual(hostedSessionHash(request('status')), hostedSessionHash(request('status', { headers: { cookie: '__Secure-next-auth.session-token=another-login' } })));
    const hostCookie = '__Host-next-auth.session-token=host-session';
    assert.equal(hostedSessionHash(request('status', { headers: { cookie: hostCookie } })), hostedSessionHash(request('status', { headers: { cookie: `${hostCookie}; __Secure-next-auth.session-token=untrusted-parent-cookie` } })));
    const svc = services();
    const status = await notionMcpRoute('status', request('status'), svc);
    assert.equal(status.headers.get('cache-control'), 'private, no-store');
    assert.equal((await status.json()).executionAvailable, false);
    const state = 'a'.repeat(43);
    const callback = await notionMcpRoute('callback', request(`callback?state=${state}&code=secret-code&redirect=https://evil.test`), svc);
    assert.equal(callback.status, 303);
    assert.equal(callback.headers.get('location'), 'https://app.example.test/profile?notion_mcp=authorized');
    svc.finish = async () => { throw new Error('provider returned access_token=never-reflect-me'); };
    const failed = await notionMcpRoute('callback', request(`callback?state=${state}&code=secret-code`), svc);
    const body = await failed.text();
    assert(!body.includes('never-reflect-me')); assert(!body.includes('secret-code'));
    assert.equal(failed.status, 502);
  } finally { restore(); }
});
