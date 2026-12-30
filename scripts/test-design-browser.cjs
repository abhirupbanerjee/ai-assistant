// Optional Chromium exercise against the actual super-admin handler in the disposable DB test.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { build } = require('esbuild');
module.exports = async function browserCheck({ run, revise }) {
  const { outputFiles } = await build({
    stdin: {
      contents: `import { createRoot } from 'react-dom/client';
 import Library from './src/components/admin/settings/DesignLibrary';
 createRoot(document.getElementById('root')).render(<Library/>);`,
      loader: 'tsx',
      resolveDir: process.cwd(),
    },
    bundle: true,
    jsx: 'automatic',
    platform: 'browser',
    write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const browser = await chromium.launch({ executablePath: process.env.TEST_CHROMIUM_PATH || undefined });
  try {
    const page = await browser.newPage({ acceptDownloads: true });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    let sent;
    await page.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== 'https://test.invalid') return route.abort();
      if (url.pathname === '/')
        return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
      if (url.search) return route.abort();
      const input = req.method() === 'POST' ? req.postDataJSON() : undefined;
      if (input) sent = input;
      const res = await run(input);
      return route.fulfill({ status: res.status, json: await res.json() });
    });
    await page.goto('https://test.invalid/');
    await page.addScriptTag({ content: outputFiles[0].text });
    await page.getByText('Design Library', { exact: true }).click();
    await page.getByLabel('Starting template').selectOption(revise.request.revise);
    const download = page.waitForEvent('download');
    await page.getByText('Export for ChatGPT or Claude').click();
    const packet = JSON.parse(require('node:fs').readFileSync(await (await download).path(), 'utf8'));
    assert.equal(packet.template.revision, 1);
    assert.equal(packet.template.revise, revise.request.revise);
    assert(!JSON.stringify(packet).includes('admin@example.org'));
    packet.template.draft.carry = 'owner';
    await page.getByLabel('Import a revised definition').check();
    const json = page.getByLabel('Revised template JSON');
    await json.fill('{}');
    await page.getByLabel('Design brief', { exact: true }).fill(revise.request.brief);
    await page.getByLabel('Keep the visual style').check();
    await page.getByLabel('This brief is generic').check();
    await page.getByText('Run CHAMP now').click();
    await page.getByText(/Invalid design/).waitFor();
    assert.equal(sent, undefined);
    await json.fill(JSON.stringify(packet.template));
    const response = page.waitForResponse((res) => res.request().method() === 'POST');
    await page.getByText('Run CHAMP now').click();
    assert.equal((await response).status(), 200);
    assert.deepEqual(sent, revise);
    assert.deepEqual(errors, []);
    console.log('PASS browser export, malformed input, import and manual enqueue via admin handler');
  } finally {
    await browser.close();
  }
};
