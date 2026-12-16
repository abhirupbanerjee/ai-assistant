import { NextRequest, NextResponse } from 'next/server';
import { connectorDigest, hostedCallbackUrl, hostedCapabilities, HostedConnectorError, requireHostedStorage } from './hosted-policy';
import { startNotionOAuth, finishNotionOAuth } from '@/lib/mcp/notion-oauth';
import { readHostedBody } from './hosted-http';
import type { ConnectorPrincipal } from '@/types/hosted-connectors';

const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
export function privateConnectorJson(value: unknown, status = 200) { return NextResponse.json(value, { status, headers }); }
/** Bind to the actual NextAuth session cookie (including chunked JWT cookies), not email alone. */
export function hostedSessionHash(request: NextRequest) {
  const all = request.cookies.getAll();
  const hostOnly = all.filter(c => /^__Host-next-auth\.session-token(?:\.\d+)?$/.test(c.name));
  const cookies = (hostOnly.length ? hostOnly : all.filter(c => /^(?:__Secure-)?next-auth\.session-token(?:\.\d+)?$/.test(c.name)))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!cookies.length) throw new HostedConnectorError('SESSION_REQUIRED', 401);
  return connectorDigest(cookies);
}
// Next standalone can construct the URL from its private listener behind TLS
// termination. Always pin public authority to NEXTAUTH_URL, never X-Forwarded-*.
export function matchesHostedOrigin(request: NextRequest, origin: string) {
  const url = new URL(request.url);
  const expected = new URL(origin);
  const host = request.headers.get('host')?.toLowerCase();
  if (host && host !== expected.host) return false;
  if (url.origin === expected.origin) return true;
  if (request.headers.get('sec-fetch-site') === 'cross-site') return false;
  return host === expected.host && expected.protocol === 'https:' &&
    ['localhost','127.0.0.1','[::1]','0.0.0.0','app'].includes(url.hostname) &&
    ['http:','https:'].includes(url.protocol) &&
    (request.headers.get('sec-fetch-site') === 'same-origin' || request.headers.get('origin') === expected.origin);
}
export function assertHostedRequest(request: NextRequest, mutation: boolean) {
  if (request.headers.has('x-agent-bot-api-key') || request.headers.has('x-workspace-slug')) throw new HostedConnectorError('USER_SURFACE_REQUIRED', 403);
  requireHostedStorage();
  const origin = new URL(hostedCallbackUrl()).origin;
  if (!matchesHostedOrigin(request,origin)) throw new HostedConnectorError('APP_ORIGIN_MISMATCH', 403);
  if (mutation && (request.headers.get('origin') !== origin || request.headers.get('sec-fetch-site') === 'cross-site')) {
    throw new HostedConnectorError('CSRF_REJECTED', 403);
  }
}
export interface NotionRouteServices {
  currentUser(): Promise<{ email: string } | null>;
  principal(email: string): Promise<ConnectorPrincipal>;
  list: typeof import('@/lib/db/compat/mcp-connections').listMcpConnections;
  get: typeof import('@/lib/db/compat/mcp-connections').getMcpConnection;
  invalidate: typeof import('@/lib/db/compat/mcp-connections').invalidateMcpConnection;
  start: typeof startNotionOAuth;
  finish: typeof finishNotionOAuth;
}
export async function notionMcpRoute(action: 'start' | 'callback' | 'status' | 'disconnect', request: NextRequest,
  services?: NotionRouteServices) {
  try {
    assertHostedRequest(request, action === 'start' || action === 'disconnect');
    const sessionHash = hostedSessionHash(request);
    if (!services) {
      const { getCurrentUser } = await import('@/lib/auth');
      const store = await import('@/lib/db/compat');
      services = { currentUser: getCurrentUser, principal: store.resolveHostedPrincipal,
        list: store.listMcpConnections, get: store.getMcpConnection, invalidate: store.invalidateMcpConnection,
        start: startNotionOAuth, finish: finishNotionOAuth };
    }
    const sessionUser = await services.currentUser();
    if (!sessionUser) throw new HostedConnectorError('AUTH_REQUIRED', 401);
    const principal = await services.principal(sessionUser.email);
    if (action === 'status') return privateConnectorJson({ provider: 'notion_mcp', capabilities: hostedCapabilities(),
      connections: await services.list(principal), executionAvailable: false });
    if (action === 'callback') {
      const params = request.nextUrl.searchParams;
      const state = params.get('state');
      if (!state || !/^[A-Za-z0-9_-]{43}$/.test(state) || params.getAll('state').length !== 1 || params.getAll('code').length > 1) {
        throw new HostedConnectorError('INVALID_OAUTH_STATE', 400);
      }
      const code = params.has('error') ? null : params.get('code');
      if (code && code.length > 4096) throw new HostedConnectorError('INVALID_OAUTH_CODE', 400);
      const result = await services.finish(principal, sessionHash, state, code);
      // Fixed destination: never reflect callback/error/provider URLs or user redirect parameters.
      const response = NextResponse.redirect(new URL('/profile?notion_mcp=authorized', hostedCallbackUrl()), { status: 303, headers });
      response.headers.set('X-Notion-MCP-Status', result.status);
      return response;
    }
    if (Number(request.headers.get('content-length') || 0) > 2048) throw new HostedConnectorError('REQUEST_TOO_LARGE', 413);
    let body: Record<string, unknown>;
    try { body = JSON.parse(await readHostedBody(request.body, 2048)) as Record<string, unknown>; }
    catch (error) {
      if (error instanceof HostedConnectorError) throw error;
      throw new HostedConnectorError('INVALID_REQUEST', 400);
    }
    if (!body || Array.isArray(body) || Object.keys(body).some(k => k !== 'connectionId') ||
        (body.connectionId !== undefined && (typeof body.connectionId !== 'string' || !/^[\da-f-]{36}$/i.test(body.connectionId)))) {
      throw new HostedConnectorError('INVALID_REQUEST', 400);
    }
    const id = body.connectionId as string | undefined;
    if (action === 'start') return privateConnectorJson(await services.start(principal, sessionHash, id));
    if (!id) throw new HostedConnectorError('CONNECTION_ID_REQUIRED', 400);
    // Ownership checked even though a missing-row UPDATE would otherwise be harmless.
    await services.get(principal, id);
    await services.invalidate(principal, id, 'disconnected');
    return privateConnectorJson({ provider: 'notion_mcp', disconnected: true, remoteRevocationConfirmed: false });
  } catch (error) {
    if (error instanceof HostedConnectorError) return privateConnectorJson({ error: error.code, code: error.code }, error.status);
    // Do not expose SDK errors (which may contain token endpoint bodies, codes or URLs).
    return privateConnectorJson({ error: 'Hosted connector request failed', code: 'HOSTED_CONNECTOR_FAILED' }, 502);
  }
}
