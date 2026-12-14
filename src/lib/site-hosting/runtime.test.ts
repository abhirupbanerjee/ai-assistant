import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { NextRequest } from 'next/server';
import { serveSite } from './runtime';
import { saveSiteBuild } from './store';
import { makePreviewToken } from './tokens';
import { initializeSiteDatabase, provisionSiteUser, readSiteRecords } from '../db/compat/site-runtime';
import { readSiteHits } from '../db/compat/site-runtime';

test('runtime serves isolated sites/preview, optional login and user-scoped SQLite without assistant access', async () => {
  const original = { ...process.env };
  const root = await mkdtemp(join(tmpdir(), 'site-http-test-'));
  Object.assign(process.env, { DATA_DIR: root, SITE_HOSTING_ENABLED: 'true', SITE_BASE_URL: 'https://ai.example.test', NEXTAUTH_URL: 'https://ai.example.test', SITE_SIGNING_SECRET: 'z'.repeat(64) });
  const id = randomUUID();
  const project = { id, subdomain: 'inspire', paused: false, draft_revision: null as string | null, live_revision: null as string | null };
  const lookup = async () => project;
  function request(host: string, path: string, options: { method?: string; cookie?: string; body?: unknown; origin?: string; token?: string } = {}) {
    const url = new URL(`https://${host}/api/site-runtime/inspire`);
    if (options.token) url.searchParams.set('__preview', options.token);
    return new NextRequest(url, { method: options.method || 'GET', headers: { host, 'x-hosted-site-path': path, ...(options.cookie ? { cookie: options.cookie } : {}), ...(options.origin ? { origin: options.origin } : {}), 'Content-Type': 'application/json' }, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  }
  const liveHost = 'inspire.ai.example.test', previewHost = 'preview--inspire.ai.example.test';
  const call = (path: string, options: Parameters<typeof request>[2] = {}) => serveSite(request(liveHost, path, options), 'inspire', lookup);
  try {
    const first = await saveSiteBuild(id, { files: { 'index.html': '<h1>Live Home</h1>', 'about.html': '<h1>About</h1>' }, collections: [{ name: 'quotes', access: 'public-read', seed: [{ text: 'Persisted quote' }] }] });
    initializeSiteDatabase(id, first.manifest);
    project.live_revision = first.revision;
    assert.equal((await serveSite(request('ai.example.test', '/'), 'inspire', lookup)).status, 404);
    const missingPath = new NextRequest('https://inspire.ai.example.test/api/site-runtime/inspire?__site_path=/', { headers: { host: liveHost } });
    assert.equal((await serveSite(missingPath, 'inspire', lookup)).status, 404);
    for (const path of ['about', '//other.example.test/page', '/a//b', '/a/../b', '/a/./b', '/%2f', '/a\\b', '/a?b', '/a#b', '/one, /two']) {
      const rejected = await call(path);
      assert.equal(rejected.status, 404, path);
      assert.equal((await rejected.json()).code, 'SITE_NOT_FOUND');
    }
    const home = await call('/');
    assert.equal(home.status, 200); assert.match(await home.text(), /Live Home/);
    assert.match(home.headers.get('content-security-policy')!, /worker-src 'none'/);
    assert.ok(!home.headers.get('content-security-policy')!.includes('sandbox'), 'sandbox must not block page navigation');
    assert.equal(home.headers.get('x-frame-options'), 'DENY');
    if (process.env.NODE_ENV === 'production') {
      assert.equal(home.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
    } else {
      assert.ok(!home.headers.has('strict-transport-security'), 'HSTS header is production-only');
    }
    assert.ok(home.headers.get('etag')!.includes(first.revision), 'immutable ETag');
    // Revalidation: same ETag returns 304 without a body.
    const etag = home.headers.get('etag')!;
    const revalidated = await serveSite(new NextRequest(new URL('https://inspire.ai.example.test/api/site-runtime/inspire'), { headers: { host: liveHost, 'x-hosted-site-path': '/', 'if-none-match': etag } }), 'inspire', lookup);
    assert.equal(revalidated.status, 304);
    assert.equal((await call('/about')).status, 200);
    // Hit analytics: live HTML views counted, non-HTML paths and the API never are.
    assert.ok(readSiteHits(id).some(h => h.path === 'index.html' && h.count >= 1), 'index.html views counted');
    const aboutHits = () => readSiteHits(id).find(h => h.path === 'about.html')?.count ?? 0;
    assert.equal(aboutHits(), 1, 'about.html counted exactly once for one view');
    await call('/about');
    assert.equal(aboutHits(), 2, 'second view increments the same row');
    assert.ok(readSiteHits(id).every(h => !h.path.startsWith('/__site/') && !h.path.startsWith('sw')), 'data API and app assets never counted');
    assert.equal((await call('/api/auth/session')).status, 404);
    assert.equal((await call('/sw.js')).status, 404);
    const quotes = await (await call('/__site/data/quotes')).json();
    assert.equal(quotes.records[0].data.text, 'Persisted quote');
    assert.equal((await call('/__site/data/quotes', { method: 'POST', origin: `https://${liveHost}`, body: { data: { text: 'spam' } } })).status, 403);
    project.paused = true; assert.equal((await call('/')).status, 404); project.paused = false;
    const second = await saveSiteBuild(id, { login: true, files: { 'index.html': '<h1>Private Home</h1>' }, collections: [{ name: 'notes', access: 'private', seed: [] }, { name: 'quotes', access: 'public-read', seed: [] }] });
    initializeSiteDatabase(id, second.manifest, second.revision);
    project.draft_revision = second.revision;
    assert.equal((await serveSite(request(previewHost, '/'), 'inspire', lookup)).status, 403);
    const capability = makePreviewToken(id, second.revision);
    const exchange = await serveSite(request(previewHost, '/', { token: capability }), 'inspire', lookup);
    assert.equal(exchange.status, 307); assert.equal(exchange.headers.get('location'), `https://${previewHost}/`);
    const previewCookie = exchange.headers.get('set-cookie')!.split(';')[0];
    // Login-enabled preview mirrors live auth: anonymous gets the login page, not content.
    const previewAnonymous = await serveSite(request(previewHost, '/', { cookie: previewCookie }), 'inspire', lookup);
    assert.equal(previewAnonymous.status, 401); assert.match(await previewAnonymous.text(), /Sign in to this website/);
    // Real sign-in flow against the preview database.
    await provisionSiteUser(id, 'preview-user', 'preview-password-123', second.revision);
    const previewLogin = await serveSite(request(previewHost, '/__site/login', { method: 'POST', cookie: previewCookie, origin: `https://${previewHost}`, body: { username: 'preview-user', password: 'preview-password-123' } }), 'inspire', lookup);
    assert.equal(previewLogin.status, 200);
    const previewSessionCookie = previewLogin.headers.get('set-cookie')!.split(';')[0];
    const preview = await serveSite(request(previewHost, '/', { cookie: `${previewCookie}; ${previewSessionCookie}` }), 'inspire', lookup);
    assert.equal(preview.status, 200); assert.match(await preview.text(), /Private Home/);
    assert.match(await (await call('/')).text(), /Live Home/); // preview did not change live release
    const writePreview = await serveSite(request(previewHost, '/__site/data/notes', { method: 'POST', cookie: `${previewCookie}; ${previewSessionCookie}`, origin: `https://${previewHost}`, body: { data: { note: 'Preview only' } } }), 'inspire', lookup);
    assert.equal(writePreview.status, 200);
    const previewRecord = await (await serveSite(request(previewHost, '/__site/data/notes', { cookie: `${previewCookie}; ${previewSessionCookie}` }), 'inspire', lookup)).json();
    // Preview delete: the signed-in preview visitor can remove their own record.
    const deletePreview = await serveSite(request(previewHost, `/__site/data/notes/${previewRecord.records[0].id}`, { method: 'DELETE', cookie: `${previewCookie}; ${previewSessionCookie}`, origin: `https://${previewHost}` }), 'inspire', lookup);
    assert.equal(deletePreview.status, 200);
    assert.equal(readSiteRecords(id, 'notes', 'preview-user', second.revision).length, 0);
    assert.equal(readSiteRecords(id, 'notes', '__preview__').length, 0);
    initializeSiteDatabase(id, second.manifest);
    project.live_revision = second.revision;
    assert.equal((await call('/')).status, 401);
    assert.equal((await call('/__site/data/notes')).status, 401);
    await provisionSiteUser(id, 'visitor', 'some-valid-password');
    const credentials = { username: 'visitor', password: 'some-valid-password' };
    assert.equal((await call('/__site/login', { method: 'POST', body: credentials, origin: 'https://evil.example.test' })).status, 403);
    const login = await call('/__site/login', { method: 'POST', body: credentials, origin: `https://${liveHost}` });
    assert.equal(login.status, 200);
    const sessionCookie = login.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await call('/', { cookie: sessionCookie })).status, 200);
    assert.equal((await call('/__site/data/notes', { method: 'POST', cookie: sessionCookie, origin: `https://${liveHost}`, body: { data: { note: 'Live note' } } })).status, 200);
    const liveNotes = await (await call('/__site/data/notes', { cookie: sessionCookie })).json();
    assert.equal(liveNotes.records.length, 1); assert.equal(liveNotes.records[0].data.note, 'Live note');
    // Live delete: visitor removes own record; public collection stays read-only.
    assert.equal((await call('/__site/data/quotes/some-id', { method: 'DELETE', cookie: sessionCookie, origin: `https://${liveHost}` })).status, 403);
    // Anonymous deletes on the login-enabled release demand a session first.
    assert.equal((await call('/__site/data/quotes/some-id', { method: 'DELETE', origin: `https://${liveHost}` })).status, 401);
    const deleted = await call(`/__site/data/notes/${liveNotes.records[0].id}`, { method: 'DELETE', cookie: sessionCookie, origin: `https://${liveHost}` });
    assert.equal(deleted.status, 200);
    assert.equal((await (await call('/__site/data/notes', { cookie: sessionCookie })).json()).records.length, 0);
    project.draft_revision = first.revision;
    assert.equal((await serveSite(request(previewHost, '/', { cookie: previewCookie }), 'inspire', lookup)).status, 403);
  } finally { for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original); await rm(root, { recursive: true, force: true }); }
});
