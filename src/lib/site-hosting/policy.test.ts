import test from 'node:test';
import assert from 'node:assert/strict';
import { hostingConfig, resolveSiteHost, safeFilePath, validateBuild, validateSubdomain, SiteError } from './policy';
import { transitionSite, type LifecycleState } from './lifecycle-policy';
import { requireSameOrigin, readBoundedJson } from './http';

const env = { SITE_HOSTING_ENABLED: 'true', SITE_BASE_URL: 'https://ai.example.test', NEXTAUTH_URL: 'https://ai.example.test', SITE_SIGNING_SECRET: 'x'.repeat(64), NODE_ENV: 'production' } as NodeJS.ProcessEnv;
test('hosting is opt-in and validates origins and signing key', () => {
  assert.throws(() => hostingConfig({ NODE_ENV: 'test' }), SiteError);
  assert.throws(() => hostingConfig({ ...env, SITE_SIGNING_SECRET: '' }), SiteError);
  for (const url of ['https://u:p@ai.test', 'https://ai.test/anything', 'http://ai.test', 'https://ai.test?foo']) assert.throws(() => hostingConfig({ ...env, SITE_BASE_URL: url }), SiteError);
  assert.equal(hostingConfig(env).base.host, 'ai.example.test');
});
test('site host resolution only accepts exactly one valid tenant label', () => {
  const base = hostingConfig(env).base;
  assert.deepEqual(resolveSiteHost('inspire.ai.example.test', base), { subdomain: 'inspire', preview: false });
  assert.deepEqual(resolveSiteHost('preview--inspire.ai.example.test', base), { subdomain: 'inspire', preview: true });
  for (const host of ['ai.example.test', 'evil.ai.example.test.evil.test', 'a.b.ai.example.test', 'inspire.ai.example.test:999', 'admin.ai.example.test', 'preview--preview--inspire.ai.example.test']) assert.equal(resolveSiteHost(host, base), null);
  for (const name of ['www', 'admin', 'aa', '-test', 'test-', 'a--b', 'A-Test', '../secret']) assert.throws(() => validateSubdomain(name), SiteError);
});
test('file traversal, hidden files, backend code and unsafe collection policies are rejected', () => {
  for (const path of ['../secret.txt', '/index.html', 'a/../secret.txt', 'a//b.html', '.env', 'a\\b.html', '%2e%2e/x.html', 'server.ts', 'data.sqlite']) assert.throws(() => safeFilePath(path), SiteError);
  assert.equal(safeFilePath('assets/main.js'), 'assets/main.js');
  assert.throws(() => validateBuild({ files: { 'about.html': 'hi' } }), SiteError);
  assert.throws(() => validateBuild({ files: { 'index.html': 'hi' }, collections: [{ name: 'private', access: 'private', seed: [] }] }), SiteError);
  assert.throws(() => validateBuild({ login: true, files: { 'index.html': 'hi' }, collections: [{ name: 'private', access: 'private', seed: [{ secret: true }] }] }), SiteError);
  assert.throws(() => validateBuild({ files: { 'index.html': 'a'.repeat(6 * 1024 * 1024) } }), SiteError);
  assert.equal(validateBuild({ files: { 'index.html': '<h1>Home</h1>', 'about.html': 'About' } }).manifest.files.length, 2);
});

test('binary assets must be well-formed base64 objects with a matching file signature', () => {
  // 1x1 RGBA PNG (70 bytes) with a valid signature, generated programmatically.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z9DwHwAGAAJ/IQJzOwAAAABJRU5ErkJggg==';
  const built = validateBuild({ files: { 'index.html': '<h1>Home</h1>', 'assets/logo.png': { base64: png } } });
  assert.deepEqual(built.files['assets/logo.png'], { base64: png });
  // Plain strings are not accepted where a binary object is required.
  assert.throws(() => validateBuild({ files: { 'index.html': 'ok', 'assets/logo.png': '\u0089PNG-not-really' } }), /INVALID_ASSET_ENCODING/);
  // Garbage payloads decode to bytes that match no signature, so they are
  // rejected just as firmly (Node's base64 decoder is lenient, but the
  // signature check catches whatever it produces).
  assert.throws(() => validateBuild({ files: { 'index.html': 'ok', 'assets/logo.png': { base64: 'not*valid*base64!' } } }), /ASSET_SIGNATURE_MISMATCH/);
  // A decodable payload with the wrong magic bytes is rejected so the served
  // Content-Type can never be spoofed by relabeled bytes.
  assert.throws(() => validateBuild({ files: { 'index.html': 'ok', 'assets/logo.png': { base64: Buffer.from('GIF89a fake png').toString('base64') } } }), /ASSET_SIGNATURE_MISMATCH/);
  // Encoded payloads on text extensions are rejected: source must be UTF-8 text.
  assert.throws(() => validateBuild({ files: { 'index.html': 'ok', 'assets/app.js': { base64: png } } }), /INVALID_SOURCE_FILE/);
  // A payload object without a base64 key is malformed.
  assert.throws(() => validateBuild({ files: { 'index.html': 'ok', 'assets/logo.png': { data: png } } }), /INVALID_ASSET_ENCODING/);
  // An empty payload decodes to zero bytes and matches no signature.
  assert.throws(() => validateBuild({ files: { 'index.html': 'ok', 'assets/logo.png': { base64: '' } } }), /ASSET_SIGNATURE_MISMATCH/);
});
test('every project follows plan/design/build/preview/deploy/maintain; live release survives edits', () => {
  let state: LifecycleState = { id: 'project1', history_json: '[]', stage: 'plan', draft_revision: null, live_revision: null, approved_revision: null };
  assert.throws(() => transitionSite(state, 'build', 'r1'), /INVALID_LIFECYCLE/);
  state = { ...state, ...transitionSite(state, 'plan') };
  assert.equal(state.stage, 'design');
  state = { ...state, ...transitionSite(state, 'design') };
  state = { ...state, ...transitionSite(state, 'build', 'r1') };
  assert.equal(state.stage, 'preview');
  assert.throws(() => transitionSite(state, 'deploy', undefined, true), /INVALID_LIFECYCLE/);
  assert.throws(() => transitionSite(state, 'approve', 'r1'), /EXPLICIT_OWNER_ACTION/);
  assert.throws(() => transitionSite(state, 'approve', 'stale', true), /REVISION_MISMATCH/);
  assert.throws(() => transitionSite(state, 'approve', 'r1', true), /PREVIEW_SMOKE_REQUIRED/);
  state.history_json = JSON.stringify([{ action: 'smoke_passed', revision: 'r1', note: state.id }]);
  state = { ...state, ...transitionSite(state, 'approve', 'r1', true) };
  assert.throws(() => transitionSite(state, 'deploy'), /EXPLICIT_OWNER_ACTION/);
  assert.throws(() => transitionSite({ ...state, approved_revision: 'stale' }, 'deploy', undefined, true), /PREVIEW_APPROVAL/);
  state = { ...state, ...transitionSite(state, 'deploy', undefined, true) };
  assert.equal(state.stage, 'maintain');
  assert.equal(state.live_revision, 'r1');
  state = { ...state, ...transitionSite(state, 'revise') };
  assert.equal(state.stage, 'plan');
  assert.equal(state.live_revision, 'r1');
  assert.equal(state.draft_revision, null);
  state = { ...state, ...transitionSite(state, 'plan'), ...transitionSite({ ...state, stage: 'design' }, 'design') };
  state = { ...state, ...transitionSite(state, 'build', 'r2') };
  assert.equal(state.approved_revision, null);
  assert.equal(state.live_revision, 'r1');
});
test('owner mutations require exact Origin and bounded object JSON', async () => {
  assert.throws(() => requireSameOrigin(new Request('https://ai.test', { headers: { origin: 'https://site.ai.test' } }), 'https://ai.test'), /ORIGIN_DENIED/);
  assert.throws(() => requireSameOrigin(new Request('https://ai.test'), 'https://ai.test'), /ORIGIN_DENIED/);
  const request = (body: string) => new Request('https://ai.test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  await assert.rejects(readBoundedJson(request('[]')), /INVALID_JSON/);
  await assert.rejects(readBoundedJson(request('{bad')), /INVALID_JSON/);
  await assert.rejects(readBoundedJson(request('{"value":"long"}'), 4), /REQUEST_TOO_LARGE/);
  assert.deepEqual(await readBoundedJson(request('{"value":1}')), { value: 1 });
});
