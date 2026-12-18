// GBB_FILES must be a local folder containing the original private ZIP.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { adapt } = require('./gbb-preview.cjs');
const { join } = require('node:path');
const { checkSolution } = require('../services/browser-worker/src/site-smoke');
const { attachMetric } = require('../src/lib/projects/connected');
async function test() {
  const { files } = adapt(join(process.env.GBB_FILES, 'site-7245520ecc02129e-website.zip'));
  const metric = {
    alias: 'DEMO',
    version: 2,
    name: 'Synthetic test',
    unit: '%',
    values: [
      { period: 'Q1', value: 95 },
      { period: 'Q2', value: 96 },
    ],
  };
  const content = attachMetric(files, metric);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (route) => {
      const path = new URL(route.request().url()).pathname.slice(1) || 'index.html';
      return Object.hasOwn(content, path)
        ? route.fulfill({
            body: content[path],
            contentType: path.endsWith('.js')
              ? 'application/javascript'
              : path.endsWith('.css')
                ? 'text/css'
                : 'text/html',
          })
        : route.abort();
    });
    await page.goto('https://example.test/');
    assert.deepEqual(errors, []);
    const roles = await page.locator('#who option').evaluateAll((opts) => opts.map((o) => o.value));
    assert.equal(roles.length, 15);
    let count = 0;
    for (const role of roles) {
      await page.selectOption('#who', role);
      const menu = page.locator('#rail button[onclick^="page("]');
      const size = await menu.count();
      for (let n = 0; n < size; n++) {
        await menu.nth(n).click();
        assert.ok(await page.locator('main').innerText());
        assert.equal(await page.locator('#who').inputValue(), role);
        assert.equal(
          await page.locator('#ask').isVisible(),
          ['exec', 'analyst', 'lic', 'ins', 'fin'].includes(role),
        );
        count++;
      }
    }
    assert.equal(count, 47);
    await page.selectOption('#who', 'exec');
    assert.deepEqual(
      await page.evaluate(() => [measures().filed.length, measures().on, measures().tax.length]),
      [10, 7, 12],
    );
    await page.click('#ask');
    const ask = async (q) => {
      await page.fill('#question', q);
      await page.press('#question', 'Enter');
      return page.innerText('#reply');
    };
    assert.match(await ask('Which tax payments are unmatched?'), /4,000/);
    assert.match(await ask('What about casinos?'), /3,200/);
    assert.match(await ask('And gaming houses?'), /800/);
    assert.match(await ask('What about Nassau?'), /outside/);
    assert.match(await ask('What about Q3?'), /Q3/);
    await page.keyboard.press('Escape');
    await page.selectOption('#who', 'lic');
    await page.click('#ask');
    assert.match(await ask('What about casinos?'), /outside/);
    assert.match(await ask('Which tax payments are unmatched?'), /outside/);
    await page.keyboard.press('Escape');
    const result = await page.evaluate(() => {
      resetDemo();
      evidence('RS-41');
      const rejected = !record('res', 'RS-41').proof;
      switchTo('gh', 'res');
      evidence('RS-41');
      switchTo('acct', 'res');
      const review = record('res', 'RS-41').review;
      switchTo('ins', 'res');
      closeRes('RS-41');
      switchTo('board');
      const closed = measures().open;
      resetDemo();
      return [rejected, review, closed, measures().open, D.audit.length, Q, C, !!record('tax', 'TX-412')];
    });
    assert.deepEqual(result, [true, 100000, 0, 1, 0, 4, 'all', true]);
    assert.ok(!files['app.js'].includes('TX-415'));
    const report = await checkSolution(
      page,
      metric.values.map((v) => ({ scope: '@project-metric', question: v.period })),
    );
    assert.deepEqual(report.answers, ['Q1 · 95 %', 'Q2 · 96 %']);
    assert.deepEqual(
      report.views.map((v) => v.overflow),
      [false, false, false, false],
    );
    assert.deepEqual(errors, []);
    console.log(
      'GBB private preview passed',
      roles.length,
      'roles,',
      count,
      'destinations, handoff, scope reset, follow-ups, evidence, widget and four widths.',
    );
  } finally {
    await browser.close();
  }
}
test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
