import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import middleware from '../../middleware';

test('middleware isolates every site path before app public-route exemptions and rejects cross-origin writes', async () => {
  const original = { ...process.env };
  Object.assign(process.env, { SITE_HOSTING_ENABLED: 'true', SITE_BASE_URL: 'https://ai.example.test', NEXTAUTH_URL: 'https://ai.example.test', SITE_SIGNING_SECRET: 'x'.repeat(64) });
  function request(host: string, path: string, method = 'GET', origin?: string) {
    return new NextRequest(`https://${host}${path}`, { method, headers: { host, ...(origin ? { origin } : {}), 'x-site-subdomain': 'attacker', 'x-hosted-site-path': '/incorrect' } });
  }
  try {
    for (const path of ['/', '/about.html', '/api/auth/session', '/api/user/sites', '/_next/static/x.js', '/sw.js', '/__site/data/quotes']) {
      const response = await middleware(request('inspire.ai.example.test', path));
      const rewritten = new URL(response.headers.get('x-middleware-rewrite')!);
      assert.equal(rewritten.pathname, '/api/site-runtime/inspire');
      assert.equal(response.headers.get('x-middleware-request-x-hosted-site-path'), path);
      assert.ok(response.headers.get('x-middleware-override-headers')?.split(',').map(h => h.trim()).includes('x-hosted-site-path'));
    }
    assert.equal((await middleware(request('ai.example.test', '/api/site-runtime/inspire'))).status, 404);
    assert.equal((await middleware(request('bad.deep.ai.example.test', '/api/auth/session'))).status, 404);
    assert.equal((await middleware(request('ai.example.test', '/api/user/sites', 'POST', 'https://inspire.ai.example.test'))).status, 403);
    assert.equal((await middleware(request('ai.example.test', '/api/user/sites', 'POST', 'null'))).status, 403);
    assert.equal((await middleware(request('ai.example.test', '/api/w/public/chat/stream', 'POST', 'https://external-portal.test'))).headers.get('x-middleware-next'), '1');
    assert.equal((await middleware(request('ai.example.test', '/api/agent-bots/public/invoke', 'POST', 'https://external-portal.test'))).headers.get('x-middleware-next'), '1');
    assert.equal((await middleware(request('ai.example.test', '/api/auth/callback/azure-ad', 'POST', 'https://login.microsoftonline.com'))).headers.get('x-middleware-next'), '1');
    assert.equal((await middleware(request('ai.example.test', '/api/auth/session'))).headers.get('x-middleware-next'), '1');
    const agent=(host:string)=>new NextRequest('https://'+host+'/api/dev/agent',
      {method:'POST',headers:{host,authorization:'Bearer '+'c'.repeat(64)}});
    assert.equal((await middleware(agent('ai.example.test'))).headers.get('x-middleware-next'),'1');
    assert.equal(new URL((await middleware(agent('inspire.ai.example.test'))).headers.get('x-middleware-rewrite')!).pathname,
      '/api/site-runtime/inspire');
    const preview = await middleware(request('preview--inspire.ai.example.test', '/?__preview=capability'));
    assert.equal(new URL(preview.headers.get('x-middleware-rewrite')!).pathname, '/api/site-runtime/inspire');
    assert.equal(new URL(preview.headers.get('x-middleware-rewrite')!).searchParams.get('__preview'), 'capability');
    delete process.env.SITE_SIGNING_SECRET;
    assert.equal((await middleware(request('inspire.ai.example.test', '/'))).status, 503);
    process.env.SITE_HOSTING_ENABLED = 'false';
    assert.equal((await middleware(request('ai.example.test', '/api/site-runtime/inspire'))).status, 404);
  } finally { for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original); }
});
