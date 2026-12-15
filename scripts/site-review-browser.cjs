// Run inside test-site-routing.sh --browser. Use the real React review panel,
// with intercepted owner API fixtures and a disposable offline Chromium profile.
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const { chromium } = require('playwright');
const { randomUUID } = require('node:crypto');

(async () => {
  const current = randomUUID(), live = randomUUID(), id = randomUUID();
  const project = { id, version: 8, stage: 'preview', draft_revision: current, live_revision: live,
    revision_inventory: JSON.stringify({ [live]: true, [current]: false }) };
  const bundle = buildSync({
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: [
      "import { createRoot } from 'react-dom/client';",
      "import VisualReview from './src/app/sites/VisualReview';",
      "createRoot(document.querySelector('main')).render(<VisualReview initialPage='index.html' project={" + JSON.stringify(project) + "} />);",
    ].join('\n') },
    bundle: true, write: false, jsx: 'automatic', platform: 'browser',
  }).outputFiles[0].text;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, chromiumSandbox: true, headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    page.setDefaultTimeout(8000);
    let stale = true;
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://studio.test') {
        errors.push(url.origin);
        return route.abort();
      }
      if (url.pathname === '/sites') return route.fulfill({ contentType: 'text/html', body: '<main></main><script src="/studio.js"></script>' });
      if (url.pathname === '/studio.js') return route.fulfill({ contentType: 'application/javascript', body: bundle });
      if (url.pathname === '/chat') return route.fulfill({ contentType: 'text/html', body: 'Chat' });
      if (url.pathname !== '/api/user/sites') return route.abort();
      const { action, revision, path, version } = route.request().postDataJSON();
      assert.equal(version, project.version);
      if (action === 'source') return route.fulfill({ status: stale ? 409 : 200, json: {} });
      assert.equal(action, 'layout');
      return route.fulfill({ json: { revision, path, pages: ['index.html', 'about.html'],
        styles: { 'style.css': 'h1{color:blue}@media(max-width:500px){h1{color:red}}' }, assets: {},
        html: '<link rel="stylesheet" href="/style.css"><main><h1>' + (revision === current ? 'Current' : 'Earlier') +
          '</h1><img src="https://external.test/logo.png"><script>throw Error("site script ran")</script></main>' } });
    });
    await page.goto('https://studio.test/sites');
    const frame = page.frameLocator('iframe[title="Select a page region"]');
    const heading = frame.getByRole('heading', { name: 'Current' });
    await heading.waitFor();
    assert.equal(await heading.evaluate(n => getComputedStyle(n).color), 'rgb(0, 0, 255)');
    await page.getByRole('combobox', {name:'Page'}).selectOption('about.html');
    await page.getByRole('button', {name:'Mobile'}).click();
    await page.getByRole('combobox', {name:'Compare with'}).selectOption(live);
    await page.frameLocator('iframe[title="Comparison revision"]').getByText('Earlier').waitFor();
    assert.equal(await heading.evaluate(n => getComputedStyle(n).color), 'rgb(255, 0, 0)');
    await heading.click();
    await page.getByText(/h1:nth-of-type/).waitFor();
    await page.getByRole('textbox').fill('Reduce the title size.');
    await page.getByRole('button', { name: 'Edit in chat', exact: true }).click();
    await page.getByText(/project changed/).waitFor();
    stale = false;
    await page.getByRole('button', { name: 'Edit in chat', exact: true }).click();
    await page.waitForURL('https://studio.test/chat?siteEdit=*');
    const prompt = await page.evaluate(() => sessionStorage.getItem('site-edit:' + new URL(location.href).searchParams.get('siteEdit')));
    for (const part of [id, current, live, 'about.html', 'Mobile', 'h1:nth-of-type', 'Reduce the title size.']) assert.ok(prompt.includes(part), part);
    assert.doesNotMatch(page.url(), /about|Reduce|title/);
    assert.deepEqual(errors, []);
    console.log('PASS visual review: static isolation, breakpoint, page, comparison, selection, stale version and private chat draft');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
