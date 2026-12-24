// Run after test-document-diagrams.cjs with node -r tsx/cjs scripts/test-diagram-preview.cjs <output-dir>.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { prepareHtmlPreview } = require('../src/components/chat/viewers/HtmlViewer');
const { interactivePreview, previewSandbox } = require('../src/lib/site-hosting/interactive-preview');
const { browserView } = require('../src/lib/artifact-review/render');
const { DIAGRAM_TEMPLATES } = require('../src/lib/diagram-gen/templates');
const types = [...Object.keys(DIAGRAM_TEMPLATES), ...Object.keys(require('./diagram-workflows.json'))];
const file = (name) => path.join(process.argv[2], name);
const html = fs.readFileSync(file('report.html'));
const measure = (card) =>
  card.locator('.diagram-svg-container > svg').evaluate((svg) => {
    const w = svg.getBoundingClientRect().width;
    const box = svg.parentElement;
    return {
      fit: box.scrollWidth <= box.clientWidth + 1 && box.scrollHeight <= box.clientHeight + 1,
      w,
      scale: w / svg.viewBox.baseVal.width,
      overflow:
        document.documentElement.scrollWidth > innerWidth + 1 ||
        svg.closest('.diagram-svg-container').getBoundingClientRect().right > innerWidth + 1,
    };
  });

async function preview(browser, width) {
  const touch = width < 500;
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    isMobile: touch,
    hasTouch: touch,
    offline: true,
    reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(12000);
  await page.setContent(
    '<meta name="viewport" content="width=device-width"><style>body{margin:0}iframe{display:block;border:none;width:100vw;height:100vh}</style><iframe sandbox="' +
      previewSandbox +
      '"></iframe>',
  );
  await page.locator('iframe').evaluate(
    (el, doc) => {
      el.srcdoc = doc;
    },
    interactivePreview(prepareHtmlPreview(html.toString())),
  );
  const frame = page.mainFrame().childFrames()[0];
  const cards = frame.locator('.diagram-card');
  await frame
    .locator('.diagram-svg-container[data-ready]')
    .nth(types.length - 1)
    .waitFor();
  assert.equal(await cards.count(), types.length);
  const action = async (card, name) => {
    const button = card.getByRole('button', { name, exact: true });
    if (touch) await button.tap();
    else await button.click();
  };
  const rows = [];
  for (const [i, type] of types.entries()) {
    const card = cards.nth(i);
    const before = await measure(card);
    assert.ok(before.fit && before.scale > 0 && !before.overflow, type + ' ' + JSON.stringify(before));
    const stats = { type, width, before };
    if (type === 'gantt') {
      const ticks = await card
        .locator('.tick text')
        .evaluateAll((ns) =>
          ns.map((n) => n.getBoundingClientRect().toJSON()).sort((a, b) => a.left - b.left),
        );
      assert.ok(ticks.length > 2);
      stats.gap = Math.min(...ticks.slice(1).map((r, i) => r.left - ticks[i].right));
      assert.ok(stats.gap > 0 && stats.gap / before.scale > 4, JSON.stringify(stats));
    }
    if (type === 'block') {
      stats.lengths = await card
        .locator('path.flowchart-link[marker-end]')
        .evaluateAll((ns) => ns.map((n) => n.getTotalLength()));
      assert.ok(stats.lengths.length === 4 && Math.min(...stats.lengths) >= 24, JSON.stringify(stats));
    }
    if (type === 'quadrant') {
      const left = await card.getByText('Quick Wins', { exact: true }).first().boundingBox();
      const right = await card.getByText('Major Projects', { exact: true }).first().boundingBox();
      assert.ok(left.x < right.x && Math.abs(left.y - right.y) < 2);
    }
    await action(card, 'Zoom in');
    stats.after = await measure(card);
    assert.ok(stats.after.w > before.w * 1.2 && !stats.after.overflow, JSON.stringify(stats));
    if (type === 'journey') {
      const legend = await card.locator('svg').getByText('Alex', {exact:true}).first().boundingBox();
      const section = await card.locator('svg rect.journey-section').first().boundingBox();
      stats.legendGap = (section.x - legend.x - legend.width) / stats.after.scale;
      assert.ok(stats.legendGap > 8, JSON.stringify(stats));
      await action(card, 'Full screen');
      const dialog = frame.locator('dialog[open]');
      stats.full = await measure(dialog);
      assert.ok(stats.full.fit);
      await action(dialog, 'Zoom in');
      stats.fullZoom = await measure(dialog);
      assert.ok(stats.fullZoom.w > stats.full.w * 1.2);
      // Shorter journeys can still fit after one zoom on desktop. Enlarge
      // until there is content to pan, then measure the actual scroll.
      const box = dialog.locator('.diagram-svg-container');
      for (let i = 0; i < 6 && await box.evaluate(el => el.scrollWidth <= el.clientWidth + 1); i++)
        await action(dialog, 'Zoom in');
      stats.pan = await dialog.locator('.diagram-svg-container').evaluate((box) => {
        box.scrollLeft = (box.scrollWidth - box.clientWidth) / 2;
        return box.scrollLeft;
      });
      assert.ok(stats.pan > 0);
      await page.screenshot({ path: file(width + '-preview-journey.png') });
      await action(dialog, 'Close full screen');
    }
    rows.push(stats);
  }
  assert.deepEqual(errors, []);
  await page.close();
  console.log(
    'Preview',
    width,
    rows.length,
    rows.find((r) => r.type === 'journey'),
  );
  return rows;
}

(async () => {
  const browser = await chromium.launch();
  const rows = [];
  try {
    for (const width of [390, 1280, 768, 320]) rows.push(...(await preview(browser, width)));
  } finally {
    await browser.close();
  }
  fs.writeFileSync(file('preview.json'), JSON.stringify(rows, null, 2));
  const { diagramViews, issues, images, text } = await browserView(html, false, AbortSignal.timeout(60000));
  assert.doesNotMatch(text, /Website Mockup/);
  const report = { diagramViews, issues, tiles: images.length };
  console.log(report);
  fs.writeFileSync(file('review.json'), JSON.stringify(report, null, 2));
  assert.deepEqual(
    diagramViews.map((v) => [v.width, v.figures, v.clipped]),
    [
      [1280, types.length, []],
      [390, types.length, []],
    ],
  );
  assert.deepEqual(issues, []);
  assert.ok(images.length <= 50);
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
