import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { NextRequest } from 'next/server';
import { handleOAuthCallback } from './oauth-callback';

const previousUrl = process.env.NEXTAUTH_URL;
const query = 'code=secret-code&state=secret-state';
const state = '__Secure-next-auth.state=secret-cookie';
const google = state + '; __Secure-next-auth.pkce.code_verifier=secret-verifier';
const logs: unknown[] = [];

beforeEach(() => {
  process.env.NEXTAUTH_URL = 'https://app.test';
  logs.length = 0;
  mock.method(console, 'info', (...args: unknown[]) => logs.push(args));
});
afterEach(() => {
  mock.restoreAll();
  if (previousUrl === undefined) delete process.env.NEXTAUTH_URL;
  else process.env.NEXTAUTH_URL = previousUrl;
  assert.doesNotMatch(JSON.stringify(logs), /secret-|app\.test|callbackUrl/);
});

function request(search: string, cookie = '', body?: string) {
  return new NextRequest('http://internal.test/api/auth/callback/google?' + search, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { cookie, 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    body,
  });
}

const stop = async (): Promise<Response> => assert.fail('Unexpected NextAuth call');
const path = ['callback', 'google'];

test('empty, ambiguous and malformed callbacks stop without consuming cookies', async () => {
  for (const search of ['', 'state=s', 'code=%20', query + '&code=x', query + '&state=x',
    query + '&error=secret-error', 'error=&error=x']) {
    const response = await handleOAuthCallback(request(search, google), path, stop);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(response.headers.get('location'), null);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
  }
  assert.equal((await handleOAuthCallback(request(query, google, query), path, stop)).status, 400);
  assert.equal((await handleOAuthCallback(request(query, google), [...path, 'extra'], stop)).status, 400);
});

test('missing state, consumed cookies and missing Google PKCE always restart locally', async () => {
  for (const [search, cookie] of [
    [query + '&callbackUrl=https://secret-site.test', ''], ['code=secret-code', google],
    [query, state], [query, google.replaceAll('__Secure-', '')], [query, google.replace('secret-cookie', '')],
  ]) {
    const response = await handleOAuthCallback(request(search, cookie), path, stop);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/auth/signin?error=OAuthSessionExpired');
    assert.equal(response.headers.get('set-cookie'), null);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  }
  assert.deepEqual(logs[0], ['[OAuth callback]', {
    provider: 'google', method: 'GET', hasCode: true, hasState: true, hasError: false,
    hasStateCookie: false, hasPkceCookie: false, outcome: 'incomplete',
  }]);
});

test('provider errors have their own recovery and no untrusted error text', async () => {
  const error = 'error=secret-error&error_description=secret-message';
  for (const req of [request(error), request('', '', error)]) {
    const response = await handleOAuthCallback(req, path, stop);
    assert.equal(response.headers.get('location'), '/auth/signin?error=OAuthProviderError');
  }
});

test('Google and Microsoft delegate verification and preserve NextAuth responses', async () => {
  for (const [provider, cookie] of [['google', google], ['azure-ad', state]]) {
    const route = ['callback', provider];
    assert.equal((await handleOAuthCallback(request(query), route, stop)).status, 303);
    for (const location of ['/chat', '/api/auth/error?error=OAuthCallback', '/auth/error?error=AccessDenied']) {
      const expected = new Response(null, { status: 302, headers: { location, 'set-cookie': 'test=secret-cookie' } });
      const result = await handleOAuthCallback(request(query, cookie), route, async () => expected);
      assert.equal(result, expected);
      assert.match(JSON.stringify(logs.at(-1)), location === '/chat' ? /forwarded/ : /auth_error/);
    }
  }
});

test('form_post leaves the body intact for NextAuth and local HTTP uses plain cookie names', async () => {
  process.env.NEXTAUTH_URL = 'http://localhost:3000';
  const req = request('', google.replaceAll('__Secure-', ''), query);
  const response = await handleOAuthCallback(req, path, async () => new Response(await req.text()));
  assert.equal(await response.text(), query);
});

test('credentials, sign-in, session, CSRF and other providers bypass callback handling', async () => {
  for (const route of [['callback', 'credentials'], ['signin', 'google'], ['session'], ['csrf'],
    ['callback', 'another'], ['providers'], ['signout']]) {
    const req = request('', '', 'password=secret-password');
    const response = await handleOAuthCallback(req, route, async () => new Response(await req.text()));
    assert.equal(await response.text(), 'password=secret-password');
  }
  assert.deepEqual(logs, []);
});
