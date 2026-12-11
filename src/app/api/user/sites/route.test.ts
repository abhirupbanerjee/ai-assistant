import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * Owner route surface-isolation test.
 *
 * The route module pulls in `@/lib/auth` → `@/lib/auth-options`, which starts a
 * DB initialization retry loop at import time unless Next.js signals a build
 * phase. Setting NEXT_PHASE before import keeps the test database-free. With
 * AUTH_DISABLED the dev user short-circuits next-auth, and every assertion
 * below exercises a guard (surface isolation, same-origin CSRF) that runs
 * before any auth or DB work.
 */
process.env.NEXT_PHASE = 'phase-production-build';
process.env.AUTH_DISABLED = 'true';
process.env.SITE_HOSTING_ENABLED = 'true';
process.env.SITE_BASE_URL = 'https://ai.example.test';
process.env.NEXTAUTH_URL = 'https://ai.example.test';
process.env.SITE_SIGNING_SECRET = 'z'.repeat(64);

test('owner site routes reject bot/workspace headers and cross-origin writes before any auth work', async () => {
  const { GET, POST } = await import('./route');
  const base = 'https://ai.example.test/api/user/sites';
  const surfaces: Array<Record<string, string>> = [
    { 'x-agent-bot-api-key': 'any-value' },
    { 'x-workspace-slug': 'any-workspace' },
  ];
  for (const header of surfaces) {
    const get = await GET(new Request(base, { headers: header }));
    assert.equal(get.status, 403, `GET with ${Object.keys(header)[0]} must be rejected`);
    assert.deepEqual(await get.json(), { error: 'ACCESS_DENIED', code: 'ACCESS_DENIED' });
    const post = await POST(new Request(base, { method: 'POST', headers: { origin: 'https://ai.example.test', 'content-type': 'application/json', ...header }, body: '{}' }));
    assert.equal(post.status, 403, `POST with ${Object.keys(header)[0]} must be rejected`);
    assert.deepEqual(await post.json(), { error: 'ACCESS_DENIED', code: 'ACCESS_DENIED' });
  }
  // Headerless but cross-origin: the CSRF guard fires before auth, deterministically.
  const crossOrigin = await POST(new Request(base, { method: 'POST', headers: { origin: 'https://evil.example.test', 'content-type': 'application/json' }, body: '{}' }));
  assert.equal(crossOrigin.status, 403);
  assert.deepEqual(await crossOrigin.json(), { error: 'ORIGIN_DENIED', code: 'ORIGIN_DENIED' });
  const missingOrigin = await POST(new Request(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  assert.equal(missingOrigin.status, 403);
});
