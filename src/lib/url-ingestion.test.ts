// Node's test runner isolates each file. Exercise the real route and ingestion
// functions with async credentials, without loading accounts or contacting providers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

function stub(id: string, exports: object = {}) {
  const filename = require.resolve(id);
  require.cache[filename] = { id: filename, filename, loaded: true, exports } as NodeModule;
}

let signedIn = true;
let web = false;
let youtube = false;
let reads = 0;
stub('./auth', { getCurrentUser: async () => signedIn ? { id: 1, email: 'test@example.test', isAdmin: true } : null });
stub('./users', { getUserRole: async () => 'superuser', getUserId: async () => 1 });
stub('./threads', { getThread: async () => ({ id: 't' }), getThreadUploadCount: async () => 0 });
stub('./db/compat', {
  getUploadLimits: async () => ({ maxFilesPerThread: 5 }),
  getSuperUserWithAssignments: async () => ({ assignedCategories: [{ categoryId: 2 }] }),
  getCategoryById: async () => ({ id: 2 }),
});
stub('./tools/tavily', { isTavilyConfigured: async () => { reads++; return web; } });
stub('./youtube', { isYouTubeApiConfigured: async () => youtube, isYouTubeUrl: () => false });
for (const id of ['./openai', './vector-store', './storage', './db/compat/config', './db/compat/documents',
  './db/compat/categories', './document-extractor', './tools/youtube', './chunking/semantic-chunker']) stub(id);

const admin: typeof import('../app/api/admin/documents/url/route') = require('../app/api/admin/documents/url/route');
const superuser: typeof import('../app/api/superuser/documents/url/route') = require('../app/api/superuser/documents/url/route');
const upload: typeof import('../app/api/threads/[threadId]/upload/route') = require('../app/api/threads/[threadId]/upload/route');
const ingest: typeof import('./ingest') = require('./ingest');
const url = 'https://example.test/article';
const request = (data: object) => new NextRequest('https://app.example.test/', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ categoryId: 2, ...data }),
});

test('URL status awaits both credentials and keeps web and YouTube availability independent', async () => {
  for (const route of [admin, superuser]) {
    signedIn = false;
    reads = 0;
    assert.equal((await route.GET()).status, 401);
    assert.equal(reads, 0);
    signedIn = true;
    for (web of [true, false]) for (youtube of [true, false]) {
      reads = 0;
      const response = await route.GET();
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.equal(data.webEnabled, web);
      assert.equal(data.crawlEnabled, web);
      assert.equal(data.youtubeSupadataEnabled, youtube);
      assert.equal(reads, 1);
    }
  }
});

test('missing Tavily credentials stop uploads, URL batches and crawls before extraction', async () => {
  web = false;
  for (const route of [admin, superuser]) {
    for (const input of [{ urls: [url] }, { crawlUrl: url }]) {
      const response = await route.POST(request(input));
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /Tavily|not available/);
    }
  }
  const preview = await admin.POST(request({ entries: [{ url, mode: 'page' }], dryRun: true }));
  assert.equal((await preview.json()).code, 'NOT_CONFIGURED');
  const result = await upload.POST(request({ url, type: 'web' }), { params: Promise.resolve({ threadId: 't' }) });
  assert.equal(result.status, 400);
  assert.equal((await result.json()).code, 'NOT_CONFIGURED');
  await assert.rejects(ingest.ingestWebUrls([url], 'test'), /Tavily/);
  assert.match((await ingest.ingestCrawledSite(url, 'test')).error ?? '', /Tavily/);
});
