// Run with node scripts/test-offline-banner.cjs after installing Playwright Chromium.
require('tsx/cjs');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const test = require('node:test');
const { build } = require('esbuild');
const { chromium, devices } = require('playwright');
const { createElement } = require('react');
const { renderToString } = require('react-dom/server');
const { OfflineBanner } = require('../src/components/pwa/OfflineBanner');

test('the offline banner follows connectivity across hydration, reconnect and reload', async (t) => {
  const initial = renderToString(createElement(OfflineBanner));
  assert.equal(initial, '', 'server HTML must not report a disconnected device');
  const client = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import { hydrateRoot } from 'react-dom/client';
        import { useEffect } from 'react';
        import { OfflineBanner } from './src/components/pwa/OfflineBanner';
        function App() {
          useEffect(() => { document.body.dataset.ready = 'yes'; }, []);
          return <OfflineBanner />;
        }
        hydrateRoot(document.getElementById('root'), <App />, {
          onRecoverableError(error) { throw error; },
        });`,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const worker = readFileSync('public/sw.js');
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/sw.js') {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(worker);
    }
    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><body><div id="root">${initial}</div><script>${client.outputFiles[0].text}</script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const [device, options] of [['mobile', devices['Pixel 7']], ['desktop', { viewport: { width: 1440, height: 900 } }]]) {
    await t.test(device, { timeout: 45000 }, async (t) => {
      const context = await browser.newContext(options);
      t.after(() => context.close());
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const banner = page.getByText("You're offline. Some features may be unavailable.", { exact: true });
      async function check(offline) {
        await page.locator('body[data-ready="yes"]').waitFor({ state: 'attached' });
        await banner.waitFor({ state: offline ? 'visible' : 'detached' });
        assert.equal(await banner.count(), offline ? 1 : 0);
      }

      await page.goto(url);
      await check(false);
      await page.evaluate(async () => {
        await navigator.serviceWorker.register('/sw.js');
        await navigator.serviceWorker.ready;
      });
      await page.reload();
      await check(false);
      assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller));

      await context.setOffline(true);
      await check(true);
      await context.setOffline(false);
      await check(false);

      // Connectivity can drop after the HTML arrives but before React hydrates.
      await page.addInitScript(() => {
        if (location.search === '?disconnected') {
          Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
        }
      });
      await page.goto(url + '/?disconnected');
      await check(true);
      await page.goto(url);
      await check(false);

      // A suspended page can miss the online event. Resume must re-read navigator.onLine.
      for (const event of ['pageshow', 'focus', 'visibilitychange']) {
        await page.evaluate(() => {
          Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
          window.dispatchEvent(new Event('offline'));
        });
        await check(true);
        await page.evaluate(name => {
          delete navigator.onLine;
          const target = name === 'visibilitychange' ? document : window;
          target.dispatchEvent(new Event(name));
        }, event);
        await check(false);
      }

      // Offline navigation uses the real service worker fallback, which reloads on reconnect.
      await context.setOffline(true);
      await check(true);
      await page.reload();
      await page.getByRole('heading', { name: "You're offline" }).waitFor();
      await context.setOffline(false);
      await check(false);
      await page.reload();
      await check(false);
      assert.deepEqual(errors, []);
    });
  }
});
