// node --import tsx scripts/test-oauth-flow.cjs
// Run in its own process. Exercise the route and installed NextAuth/OpenID
// state checks with local provider and database doubles, without live accounts.
const assert = require('node:assert/strict');
const { randomBytes, createHash } = require('node:crypto');
const { NextRequest } = require('next/server');
const { Issuer } = require('openid-client');
const Google = require('next-auth/providers/google').default;
const Microsoft = require('next-auth/providers/azure-ad').default;

const origin = 'https://app.test';
process.env.NEXTAUTH_URL = origin;
process.env.NEXTAUTH_SECRET = randomBytes(32).toString('hex');
const jar = new Map();
const client = { clientId: 'fixture', clientSecret: 'fixture' };
const stateName = '__Secure-next-auth.state';
const verifierName = '__Secure-next-auth.pkce.code_verifier';
const sessionName = '__Secure-next-auth.session-token';
let exchanges = 0;
let challenge;
const issuer = new Issuer({
  issuer: 'https://id.test',
  authorization_endpoint: 'https://id.test/authorize',
  token_endpoint: 'https://id.test/token',
});
Issuer.discover = async () => issuer;
issuer.Client.prototype.grant = async params => {
  exchanges++;
  assert.equal(params.code, 'test-code');
  if (challenge) {
    assert.equal(createHash('sha256').update(params.code_verifier).digest('base64url'), challenge);
  }
  return { claims: () => ({ sub: '123', name: 'Test', email: 'test@example.invalid' }) };
};
// Only the token response is synthetic. The client itself compares state.
issuer.Client.prototype.validateIdToken = async () => {};
issuer.Client.prototype.decryptIdToken = async () => {};
global.fetch = async () => new Response(null, { status: 404 }); // Microsoft profile photo

function fixture(name, exports) {
  const id = require.resolve(name);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
fixture('next/headers', {
  headers: async () => new Headers(),
  cookies: async () => ({ getAll: () => Array.from(jar, ([name, value]) => ({ name, value })) }),
});
fixture('../src/lib/auth-options', {
  getAuthOptions: async () => ({ providers: [Google(client), Microsoft(client)] }),
});
const route = require('../src/app/api/auth/[...nextauth]/route');
async function request(path, body) {
  const url = new URL('/api/auth/' + path, origin);
  const method = body ? 'POST' : 'GET';
  const cookie = Array.from(jar, ([key, value]) => key + '=' + encodeURIComponent(value)).join('; ');
  const req = new NextRequest(url, { method, headers: { cookie }, body });
  const params = Promise.resolve({ nextauth: url.pathname.slice('/api/auth/'.length).split('/') });
  const res = await route[method](req, { params });
  for (const header of res.headers.getSetCookie()) {
    const [key, value] = header.split(';')[0].split('=');
    if (value) jar.set(key, decodeURIComponent(value));
    else jar.delete(key);
  }
  return res;
}

async function check(provider, form) {
  jar.clear();
  const logs = [];
  const original = { error: console.error, info: console.info };
  console.error = console.info = (...args) => logs.push(args);
  try {
    const before = exchanges;
    const { csrfToken } = await (await request('csrf')).json();
    const start = await request('signin/' + provider, new URLSearchParams({ csrfToken, callbackUrl: '/chat' }));
    const auth = new URL(start.headers.get('location'));
    assert.equal(auth.origin, 'https://id.test');
    const state = auth.searchParams.get('state');
    challenge = auth.searchParams.get('code_challenge');
    assert.ok(state && jar.has(stateName));
    assert.equal(!!challenge && jar.has(verifierName), provider === 'google');
    const complete = (id, returnedState) => {
      const fields = new URLSearchParams({ code: 'test-code', state: returnedState });
      const path = 'callback/' + id;
      return form ? request(path, fields) : request(path + '?' + fields);
    };
    const stateCookie = jar.get(stateName);
    jar.delete(stateName);
    assert.equal((await complete(provider, state)).status, 303);
    jar.set(stateName, stateCookie);
    assert.equal((await request('callback/' + provider)).status, 400);
    assert.equal((await complete(provider, 'wrong-state')).headers.get('location'),
      origin + '/api/auth/error?error=OAuthCallback');
    if (provider === 'google') {
      assert.equal((await complete('azure-ad', state)).headers.get('location'),
        origin + '/api/auth/error?error=OAuthCallback');
    }
    assert.equal(exchanges, before);
    assert.equal(jar.has(sessionName), false);
    assert.equal((await complete(provider, state)).headers.get('location'), origin + '/chat');
    assert.equal(jar.has(stateName) || jar.has(verifierName), false);
    assert.ok(jar.has(sessionName));
    assert.equal((await complete(provider, state)).status, 303);
    assert.equal(exchanges, before + 1);
    const output = JSON.stringify(logs);
    assert.match(output, /OAUTH_CALLBACK_ERROR/);
    for (const secret of [state, stateCookie, 'wrong-state', 'test-code', jar.get(sessionName)]) {
      assert.ok(!output.includes(secret), 'Sensitive data in logs');
    }
    console.log('PASS', provider, form ? 'POST' : 'GET', 'state, cookie, session, replay and log privacy');
  } finally {
    Object.assign(console, original);
  }
}

(async () => {
  for (const provider of ['google', 'azure-ad']) {
    await check(provider, false);
    await check(provider, true);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
