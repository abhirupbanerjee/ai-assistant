import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { checkPages, previewAllowed, reviewViewports, siteSmoke } from './site-smoke';

const job = { id: randomUUID(), revision: randomUUID(), run: randomUUID(), origin: 'https://preview--notes.example.test', prefix: '' as const,
  preview: 'synthetic-preview', session: 'a'.repeat(64), pages: ['index.html', 'about.html'], collections: ['notes'] };

test('denied worker allowlist returns only nonsecret identity/status; no browser launch', async () => {
  assert.deepEqual(await siteSmoke(job, []), { id: job.id, revision: job.revision, run: job.run, status: 'not_run', reason: 'host' });
});

test('the hosted preview grant is exact, HTTPS only and separate from general browsing', () => {
  const base = 'https://example.test';
  assert.ok(previewAllowed(new URL(job.origin), [], base));
  assert.ok(previewAllowed(new URL(job.origin), ['*.example.test']));
  for (const origin of ['http://preview--notes.example.test', 'https://notes.example.test',
    'https://preview--notes.other.example.test', 'https://preview--notes.example.test.evil.test',
    'https://preview--notes.example.test:8080', 'https://preview--abc--def.example.test']) {
    assert.equal(previewAllowed(new URL(origin), ['*.example.test'], base), false);
  }
  assert.equal(previewAllowed(new URL(job.origin), [], 'bad base'), false);
  assert.equal(previewAllowed(new URL('https://preview--notes.localhost'), [], 'https://localhost'), false);
});

// Scripted Playwright interface; tests the evidence predicates, not browser availability.
test('document identity, rendered main, clicked navigation and authenticated runtime JSON are all necessary', async () => {
  for (const fault of ['', 'login', 'redirect', 'wrongRevision', 'hidden', 'noLink', 'brokenNav', 'anonymous', 'live', 'badJSON', 'badRecord']) {
    let path = '/', clicks = 0;
    const visited: string[] = [];
    const response = (p: string) => ({ url: () => job.origin + p, status: () => fault === 'login' ? 401 : fault === 'redirect' ? 302 : 200,
      headers: () => ({ etag: `"${job.id}:${fault === 'wrongRevision' ? randomUUID() : job.revision}:${p === '/' ? 'index' : 'about'}.html"`,
        'content-type': p.startsWith('/__site') && fault !== 'badJSON' ? 'application/json' : 'text/html' }),
      json: () => p.endsWith('/me') ? { authenticated: fault !== 'anonymous', preview: fault !== 'live' } : { records: fault === 'badRecord' ? [{}] : [] } });
    const page = { url: () => job.origin + path, goto: (url: string) => { path = new URL(url).pathname; visited.push(path); return response(path); },
      waitForLoadState: () => undefined, waitForNavigation: () => response('/about'), locator: (selector: string) => selector.startsWith('main')
        ? { count: () => 1, isVisible: () => fault !== 'hidden', innerText: () => 'Synthetic content' }
        : { count: () => fault === 'noLink' ? 0 : 1, nth: () => ({ getAttribute: () => '/about', isVisible: () => true, click: () => { clicks++; if (fault !== 'brokenNav') path = '/about'; } }) } };
    const run = checkPages(page as unknown as Page, job);
    if (fault) await assert.rejects(run, /Smoke check failed/, fault);
    else { await run; assert.equal(clicks, 1); assert.deepEqual(visited, ['/', '/__site/me', '/__site/data/notes']); }
  }
});

const executablePath = process.env.TEST_CHROMIUM_PATH || chromium.executablePath();
test('Chromium follows a preview link and checks the session and collection against the same origin',
  {skip: !existsSync(executablePath)}, async t => {
    const browser = await chromium.launch({executablePath, headless:true});
    t.after(() => browser.close());
    const page = await browser.newPage();
    const visited: string[] = [];
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, job.origin);
      visited.push(url.pathname);
      if (url.pathname === '/__site/me') return route.fulfill({json:{authenticated:true,preview:true}});
      if (url.pathname === '/__site/data/notes') return route.fulfill({json:{records:[]}});
      const file = url.pathname === '/' ? 'index.html' : 'about.html';
      return route.fulfill({contentType:'text/html',headers:{etag:'"'+job.id+':'+job.revision+':'+file+'"'},
        body:'<main>Notes <a href="/about">About</a></main>'});
    });
    await checkPages(page,job);
    assert.deepEqual(visited,['/','/about','/__site/me','/__site/data/notes']);
  });

test('layout review measures all viewports and reports missing page links without exporting their URLs',
  {skip: !existsSync(executablePath)}, async t => {
    const browser = await chromium.launch({executablePath, headless:true});
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.route('**/*', route => route.fulfill({contentType:'text/html',
      headers:{etag:'"' + job.id + ':' + job.revision + ':index.html"'},
      body:'<main style="width:600px">Preview <a href="/about">About</a><a href="/gone.html?private=1">Missing</a></main>'}));
    const views = await reviewViewports(page, job, 'index.html');
    assert.deepEqual(views.map(v => [v.width, v.overflow, v.brokenLinks]), [[390,true,1],[768,false,1],[1440,false,1]]);
    assert.ok(views.every(v => v.jpeg.startsWith('/9j/')));
    assert.doesNotMatch(JSON.stringify(views), /gone.html|private=1/);
  });

test('rejects attempts to supply a URL or unlisted file for review',async () => {
  for (const reviewPage of ['https://outside.test', 'unknown.html', '../index.html'])
    await assert.rejects(siteSmoke({...job,reviewPage},[]));
});
