import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { encode } from 'next-auth/jwt';
import { sessionTokenCookieName } from '../auth-cookie';
import proxy from '../../proxy';

test('proxy isolates every site path before app public-route exemptions and rejects cross-origin writes', async () => {
  const original = { ...process.env };
  Object.assign(process.env, { SITE_HOSTING_ENABLED: 'true', SITE_BASE_URL: 'https://ai.example.test', NEXTAUTH_URL: 'https://ai.example.test', SITE_SIGNING_SECRET: 'x'.repeat(64) });
  function request(host: string, path: string, method = 'GET', origin?: string) {
    return new NextRequest(`https://${host}${path}`, { method, headers: { host, ...(origin ? { origin } : {}), 'x-site-subdomain': 'attacker', 'x-hosted-site-path': '/incorrect' } });
  }
  try {
    for (const path of ['/', '/about.html', '/api/auth/session', '/api/user/sites', '/_next/static/x.js', '/sw.js', '/__site/data/quotes']) {
      const response = await proxy(request('inspire.ai.example.test', path));
      const rewritten = new URL(response.headers.get('x-middleware-rewrite')!);
      assert.equal(rewritten.pathname, '/api/site-runtime/inspire');
      assert.equal(response.headers.get('x-middleware-request-x-hosted-site-path'), path);
      assert.ok(response.headers.get('x-middleware-override-headers')?.split(',').map(h => h.trim()).includes('x-hosted-site-path'));
    }
    assert.equal((await proxy(request('ai.example.test', '/api/site-runtime/inspire'))).status, 404);
    assert.equal((await proxy(request('bad.deep.ai.example.test', '/api/auth/session'))).status, 404);
    assert.equal((await proxy(request('ai.example.test', '/api/user/sites', 'POST', 'https://inspire.ai.example.test'))).status, 403);
    assert.equal((await proxy(request('ai.example.test', '/api/user/sites', 'POST', 'null'))).status, 403);
    assert.equal((await proxy(request('ai.example.test', '/api/w/public/chat/stream', 'POST', 'https://external-portal.test'))).headers.get('x-middleware-next'), '1');
    assert.equal((await proxy(request('ai.example.test', '/api/agent-bots/public/invoke', 'POST', 'https://external-portal.test'))).headers.get('x-middleware-next'), '1');
    assert.equal((await proxy(request('ai.example.test', '/api/auth/callback/azure-ad', 'POST', 'https://login.microsoftonline.com'))).headers.get('x-middleware-next'), '1');
    assert.equal((await proxy(request('ai.example.test', '/api/auth/session'))).headers.get('x-middleware-next'), '1');
    for (const path of ['/api/ready', '/api/branding', '/api/settings/display', '/api/settings/autonomous',
      '/api/share-target', '/api/connectors/google/start', '/api/csp-report', '/auth/signin', '/auth/error',
      '/privacy-policy', '/service-terms', '/_next/static/app.js', '/favicon.ico', '/manifest.webmanifest',
      '/sw.js', '/icons/icon.png', '/e/widget']) {
      assert.equal((await proxy(request('ai.example.test', path))).headers.get('x-middleware-next'), '1', path);
    }
    for (const path of ['/admin', '/api/admin/documents', '/api/settings', '/chat', '/api/user/sites']) {
      assert.equal((await proxy(request('ai.example.test', path))).status, 307, path);
    }
    assert.equal((await proxy(request('ai.example.test', '/api/ready', 'POST'))).status, 307);
    const agent=(host:string)=>new NextRequest('https://'+host+'/api/dev/agent',
      {method:'POST',headers:{host,authorization:'Bearer '+'c'.repeat(64)}});
    assert.equal((await proxy(agent('ai.example.test'))).headers.get('x-middleware-next'),'1');
    assert.equal(new URL((await proxy(agent('inspire.ai.example.test'))).headers.get('x-middleware-rewrite')!).pathname,
      '/api/site-runtime/inspire');
    const preview = await proxy(request('preview--inspire.ai.example.test', '/?__preview=capability'));
    assert.equal(new URL(preview.headers.get('x-middleware-rewrite')!).pathname, '/api/site-runtime/inspire');
    assert.equal(new URL(preview.headers.get('x-middleware-rewrite')!).searchParams.get('__preview'), 'capability');
    delete process.env.SITE_SIGNING_SECRET;
    assert.equal((await proxy(request('inspire.ai.example.test', '/'))).status, 503);
    process.env.SITE_HOSTING_ENABLED = 'false';
    assert.equal((await proxy(request('ai.example.test', '/api/site-runtime/inspire'))).status, 404);
  } finally { for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original); }
});

test('proxy preserves NextAuth session routing and the original callback query', async (t) => {
  const original = { ...process.env };
  t.after(() => {
    for (const key of ['NEXTAUTH_SECRET', 'SITE_HOSTING_ENABLED']) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });
  process.env.SITE_HOSTING_ENABLED = 'false';
  const secret = crypto.randomUUID();
  process.env.NEXTAUTH_SECRET = secret;
  const site = 'https://ai.example.test';
  const token = await encode({ token: { sub: 'test-user' }, secret });
  const headers = { cookie: sessionTokenCookieName + '=' + token };
  const path = '/chat?project=brief&view=files';
  const login = await proxy(new NextRequest(site + path));
  assert.equal(login.status, 307);
  const redirect = new URL(login.headers.get('location')!);
  assert.equal(redirect.origin + redirect.pathname, site + '/auth/signin');
  assert.equal(redirect.searchParams.get('callbackUrl'), path);
  assert.equal((await proxy(new NextRequest(site))).headers.get('x-middleware-next'), '1');
  assert.equal((await proxy(new NextRequest(site, { headers }))).headers.get('location'), site + '/chat');
  assert.equal((await proxy(new NextRequest(site + path, { headers }))).headers.get('x-middleware-next'), '1');
});

test('proxy allows only the companion POST from the extension origin', async (t) => {
  const enabled = process.env.SITE_HOSTING_ENABLED;
  t.after(() => {
    if (enabled === undefined) delete process.env.SITE_HOSTING_ENABLED;
    else process.env.SITE_HOSTING_ENABLED = enabled;
  });
  process.env.SITE_HOSTING_ENABLED = 'false';
  const endpoint = 'https://ai.example.test/api/browser-sessions/companion';
  const headers = { origin: 'chrome-extension://' + 'a'.repeat(32) };
  const post = await proxy(new NextRequest(endpoint, { method: 'POST', headers }));
  assert.equal(post.headers.get('x-middleware-next'), '1');
  assert.equal((await proxy(new NextRequest(endpoint, { headers }))).status, 307);
  assert.equal((await proxy(new NextRequest(endpoint, { method: 'POST' }))).status, 307);
  assert.equal((await proxy(new NextRequest(endpoint + '/other', { method: 'POST', headers }))).status, 307);
});
