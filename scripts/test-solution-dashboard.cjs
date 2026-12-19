// Run with tsx and Playwright's local Chromium installation. No external sources or credentials.
const { chromium } = require('playwright');
const { strict: assert } = require('node:assert');
const { mkdir, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { pilot, operations } = require('../src/lib/projects/pilot');
const { dashboard } = require('../src/lib/projects/dashboard');
const { scenarios } = require('../src/lib/projects/acceptance');
const { checkSolution } = require('../services/browser-worker/src/site-smoke');
const { workbook, importWorkbook } = require('../src/lib/projects/workbook');
const { hash } = require('../src/lib/artifact-preview/policy');
const out = process.env.SOLUTION_TEST_DIR;
async function save(name, data) {
  if (out) {
    await mkdir(out, { recursive: true });
    await writeFile(join(out, name), data);
  }
}
async function run() {
  const browser = await chromium.launch();
  try {
    const {bfiu,questions}=require('./bfiu-fixture.cjs');
    for (const test of [pilot, operations,bfiu]) {
      const start = Date.now(),
        book = await workbook(test()),
        solution = await importWorkbook(book);
      const label = 'Workbook v1 · ' + hash(book);
      const html = await dashboard(solution, label);
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('**/*', (r) => r.abort());
      await page.setContent(html);
      assert.deepEqual(errors, []);
      page.setDefaultTimeout(3000);
      const checks = scenarios(solution);
      if(test===bfiu)checks.push(...questions);
      const { views, answers } = await checkSolution(page, checks);
      assert.deepEqual(errors, []);
      for (const [i, answer] of answers.entries())
        for (const term of checks[i].expected)
          assert.ok(answer.includes(term), checks[i].question + ' → ' + answer);
      for (const view of views) {
        assert.equal(view.overflow, false);
        await save(test.name + '-' + view.width + '.jpg', Buffer.from(view.jpeg, 'base64'));
      }
      const nav = page.locator('nav button');
      for (let i = 0; i < (await nav.count()); i++) {
        const name = await nav.nth(i).innerText();
        await nav.nth(i).click();
        assert.ok((await page.locator('h2').innerText()).includes(name));
      }
      if (test === pilot) {
        assert.equal(await page.locator('#period').inputValue(), 'Q2 2026');
        assert.equal(await page.locator('#entity').inputValue(), 'Bank B');
        await page.locator('#period').selectOption({ value: 'Q3 2026' });
        await page.locator('#entity').selectOption({ value: 'Sector' });
        await page.getByRole('button', { name: 'Stress', exact: true }).click();
        assert.match(await page.locator('#scenario').innerText(), /25.75%/);
        await page.getByRole('button', { name: 'Catalogue', exact: true }).click();
        assert.equal(await page.locator('#list tbody tr').count(), 129);
        await page.locator('#search').fill('K052');
        assert.equal(await page.locator('#list tbody tr').count(), 1);
        await page.locator('#question').fill('What about Bank B in Q2 2026?');
        await page.locator('#ask button').click();
        await page.locator('#question').fill('What if both banks lose 20% of capital?');
        await page.locator('#ask button').click();
        assert.match(await page.locator('#answer').innerText(), /Q2 2026 .*23\.12%/);
      }
      await save(test.name + '.html', html);
      await save(test.name + '.xlsx', book);
      await save(test.name + '-checks.json', JSON.stringify({ label, checks, answers }, null, 2));
      console.log(
        test.name,
        answers.length,
        'questions,',
        views.length,
        'screens,',
        await nav.count(),
        'views in',
        Date.now() - start,
        'ms',
      );
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
