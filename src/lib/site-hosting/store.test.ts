import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { forkSource } from './review';
import { saveSiteBuild, readSiteFile, readSiteManifest, siteDiskUsage, listRevisionFiles, witnessSiteCleanupBatch, removeSiteRevision } from './store';
import { makePreviewToken, checkPreviewToken } from './tokens';
import { assembleHostedPages } from './assemble';

test('immutable multi-page builds serve only allowlisted files; revisions stay separate', async () => {
  const root = await mkdtemp(join(tmpdir(), 'site-store-test-'));
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = root;
  try {
    const id = randomUUID();
    // 1x1 RGBA PNG (70 bytes) with a valid signature, generated programmatically.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z9DwHwAGAAJ/IQJzOwAAAABJRU5ErkJggg==';
    const first = await saveSiteBuild(id, { files: { 'index.html': 'first', 'about.html': 'about', 'assets/main.js': 'console.log(1)', 'assets/logo.png': { base64: png } } });
    const second = await saveSiteBuild(id, { files: { 'index.html': 'second' } });
    assert.equal((await readSiteFile(id, first.revision, '/')).content.toString(), 'first');
    assert.equal((await readSiteFile(id, first.revision, '/about')).content.toString(), 'about');
    assert.equal((await readSiteFile(id, second.revision, '/')).content.toString(), 'second');
    const asset = await readSiteFile(id, first.revision, '/assets/logo.png');
    assert.equal(asset.contentType, 'image/png');
    assert.ok(Buffer.isBuffer(asset.content), 'binary assets round-trip as buffers');
    assert.equal(asset.content.subarray(0, 4).toString('hex'), '89504e47', 'PNG magic bytes preserved');
    assert.equal(asset.content.length, 70, 'decoded payload size');
    const fork = await forkSource(id, first.revision, 'about.html');
    assert.equal(fork.files['about.html'], 'about');
    assert.equal(fork.files['index.html'], 'first');
    assert.deepEqual(fork.files['assets/logo.png'], {base64:png});
    await assert.rejects(forkSource(id, first.revision, '../index.html'));
    assert.equal((await readSiteFile(id, first.revision, '/about')).content.toString(), 'about');
    const listed = await listRevisionFiles(id, first.revision);
    assert.deepEqual(listed.map(e => e.path).sort(), ['about.html', 'assets/logo.png', 'assets/main.js', 'index.html']);
    const usage = await siteDiskUsage(id);
    assert.ok(usage > asset.content.length, 'disk usage counts every revision byte');
    assert.equal((await readSiteFile(id, first.revision, '/assets/logo.png')).content.length, asset.content.length, 'usage measurement did not mutate files');
    await assert.rejects(readSiteFile(id, first.revision, '/../manifest.json'));
    await assert.rejects(readSiteFile(id, first.revision, '/manifest.json'), /PAGE_NOT_FOUND/);
    assert.equal((await readSiteManifest(id, first.revision)).files.length, 4);
    const html = assembleHostedPages('Inspire', 'blog', [{ slug: 'index', title: 'Home', content: '<h1>Real content</h1>' }, { slug: 'about', title: 'About', content: '<p>About</p>' }]);
    assert.match(html['index.html'] as string, /Real content/);
    assert.match(html['index.html'] as string, /about.html/);
    assert.ok(Object.values(html).every(v => typeof v === 'string'), 'assembler output stays text-only');
  } finally { if (previous === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previous; await rm(root, { force: true, recursive: true }); }
});
test('cleanup retry evidence identifies the exact previously observed revision', async () => {
  const root = await mkdtemp(join(tmpdir(), 'site-cleanup-test-'));
  const previous = process.env.DATA_DIR;
  process.env.DATA_DIR = root;
  try {
    const id = randomUUID();
    const { revision } = await saveSiteBuild(id, { files: { 'index.html': 'draft' } });
    assert.equal((await witnessSiteCleanupBatch(id, [revision])).length, 1);
    await removeSiteRevision(id, revision); // interrupted before registry commit
    assert.equal((await witnessSiteCleanupBatch(id, [revision])).length, 1);
    assert.equal((await witnessSiteCleanupBatch(id, [randomUUID()])).length, 0);
  } finally {
    if (previous === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previous;
    await rm(root, { force: true, recursive: true });
  }
});
test('preview capabilities are bound to site/revision, expire and reject tampering', () => {
  const original = { ...process.env };
  Object.assign(process.env, { SITE_HOSTING_ENABLED: 'true', SITE_BASE_URL: 'https://ai.test', NEXTAUTH_URL: 'https://ai.test', SITE_SIGNING_SECRET: 'x'.repeat(64) });
  try {
    const now = Date.now();
    const token = makePreviewToken('site-one', 'r1', now);
    assert.equal(checkPreviewToken(token, 'site-one', 'r1', now), true);
    assert.equal(checkPreviewToken(token, 'site-two', 'r1', now), false);
    assert.equal(checkPreviewToken(token, 'site-one', 'r2', now), false);
    assert.equal(checkPreviewToken(token, 'site-one', 'r1', now + 31 * 60000), false);
    assert.equal(checkPreviewToken(`${token}x`, 'site-one', 'r1', now), false);
    assert.equal(checkPreviewToken(`${token}.extra`, 'site-one', 'r1', now), false);
  } finally { for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original); }
});
