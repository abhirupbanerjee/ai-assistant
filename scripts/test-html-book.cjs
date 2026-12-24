// Run with node -r tsx/cjs scripts/test-html-book.cjs and a Playwright Chromium installation.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { generateHtml } = require('../src/lib/docgen/html/generate');
const { closeBrowser } = require('../src/lib/docgen/html/server-renderer');
const { DEFAULT_BRANDING } = require('../src/lib/docgen/branding');

const fence = '\x60\x60\x60';
const block = (kind, content) => fence + kind + '\n' + content + '\n' + fence;
const diagrams = [
  'flowchart TD\n A["Citizen"] --> B["Registry"]',
  'sequenceDiagram\n A->>B: Sign in\n B-->>A: Receipt',
  'gantt\n title Pilot\n dateFormat YYYY-MM-DD\n todayMarker off\n section Pilot\n Test :2027-01-01, 20d',
  'flowchart TD\n A["Assess"] --> B["Release"]',
];
const sections = diagrams.slice(0, 3).map((code, i) => ({
  heading: 'Step ' + (i + 1),
  content: 'Architecture decisions belong here.\n\n' + block('mermaid', code),
}));

async function test() {
  const browser = await chromium.launch();
  try {
    for (const pageType of ['book', 'report']) {
      const cfg =
        pageType === 'book'
          ? { chapters: sections.map((section) => ({ title: section.heading, sections: [section] })) }
          : { executiveSummary: 'Timeline assumptions', sections };
      const output = await generateHtml({
        title: 'An illustrated guide',
        branding: DEFAULT_BRANDING,
        pageType,
        content: block(pageType, JSON.stringify(cfg)) + '\n' + block('mermaid', diagrams[3]),
      });
      assert.equal(output.diagramCount, 4);
      for (const width of [1440, 390]) {
        const errors = [];
        const page = await browser.newPage({ viewport: { width, height: 844 }, offline: true });
        page.on('pageerror', (error) => errors.push(error.message));
        await page.setContent(output.buffer.toString());
        assert.equal(await page.locator('.diagram-card svg').count(), 4);
        assert.equal(await page.locator('.section-body svg').count(), 3);
        assert.equal(
          await page
            .locator('svg[aria-roledescription="gantt"]')
            .evaluate((el) => el.viewBox.baseVal.width >= 600),
          true,
        );
        assert.ok(await page.locator('.diagram-svg-container').evaluateAll(boxes =>
          boxes.length === 4 && boxes.every(el => el.scrollWidth === el.clientWidth && el.scrollHeight === el.clientHeight)
        ));
        const zoom = page.locator('.diagram-zoom').first();
        await zoom.click();
        assert.ok(await page.locator('.diagram-svg-container').first().evaluate(el => el.scrollWidth > el.clientWidth));
        await zoom.click();
        assert.ok(await page.locator('.diagram-svg-container').first().evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        assert.match(await page.locator('main').innerText(), /Architecture decisions/);
        assert.equal(await page.locator('h1').evaluate((e) => getComputedStyle(e).color), 'rgb(255, 255, 255)');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        assert.equal(await page.locator('nav').isVisible(), width > 768);
        if (width === 390) await page.locator('header button').click();
        await page.locator('nav a').nth(1).click();
        assert.ok(await page.evaluate(() => document.querySelector(location.hash) !== null));
        assert.deepEqual(errors, []);
        await page.close();
        console.log('Passed', pageType, width);
      }
    }
  } finally {
    await browser.close();
    await closeBrowser();
  }
}
test().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
