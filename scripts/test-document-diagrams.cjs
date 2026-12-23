// Run with node -r tsx/cjs scripts/test-document-diagrams.cjs.
// Requires local Playwright Chromium, LibreOffice and poppler-utils. No provider calls.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const sharp = require('sharp');
const { DOMParser } = require('@xmldom/xmldom');
const { openPackage } = require('../src/lib/projects/office');
const { generateHtml } = require('../src/lib/docgen/html/generate');
const { DEFAULT_BRANDING } = require('../src/lib/docgen/branding');
const { DIAGRAM_TEMPLATES } = require('../src/lib/diagram-gen/templates');
const { closeBrowser } = require('../src/lib/docgen/html/server-renderer');
const { produce } = require('../src/lib/pptxgen/produce');
const { storyboard } = require('../src/lib/pptxgen/storyboard');
const { validatePresentationArguments } = require('../src/lib/tools/pptx-gen');
const out = path.resolve(
  process.env.DIAGRAM_PREVIEWS || fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'diagram-check-')),
);
fs.mkdirSync(out, { recursive: true });
console.log('Evidence', out);
const file = (name) => path.join(out, name);
const titles = {
  flowchart: 'Validation workflow',
  sequence: 'Sign-in sequence',
  mindmap: 'Project planning',
  'c4-context': 'System context',
  'c4-container': 'Portal containers',
  gantt: 'Project schedule',
  classDiagram: 'Class inheritance',
  stateDiagram: 'Processing states',
  erDiagram: 'Order relationships',
  pie: 'Category distribution',
  journey: 'Purchase journey',
  timeline: 'Project milestones',
  block: 'Application blocks',
  quadrant: 'Feature priorities',
  architecture: 'API architecture',
  'c4-component': 'API components',
  'c4-dynamic': 'Authentication requests',
  'c4-deployment': 'Cloud deployment',
  gitGraph: 'Release branches',
};
const items = Object.entries(DIAGRAM_TEMPLATES).map(([type, t]) => ({
  type,
  code: t.example,
  title: titles[type],
}));
assert.equal(items.length, 19);
const fence = (name, text) => '\x60\x60\x60' + name + '\n' + text + '\n\x60\x60\x60';
const rows = items.map(({ type, title }) => ({ type, title }));
async function html() {
  const sections = items.map(({ title, code }) => ({ heading: title, content: fence('mermaid', code) }));
  const examples = Object.entries(require('./diagram-workflows.json'));
  for (const [heading, code] of examples) sections.push({ heading, content: fence('mermaid', code) });
  const report = await generateHtml(
    {
      title: 'Diagram examples',
      branding: DEFAULT_BRANDING,
      pageType: 'report',
      content: fence('report', JSON.stringify({ sections })),
    },
    true,
  );
  assert.equal(report.diagramCount, sections.length);
  fs.writeFileSync(file('report.html'), report.buffer);
  const browser = await chromium.launch();
  try {
    for (const width of [1280, 390, 768, 320]) {
      const errors = [];
      const page = await browser.newPage({
        viewport: { width, height: width <= 390 ? 844 : 900 },
        isMobile: width <= 390,
        hasTouch: width <= 390,
        offline: true,
        reducedMotion: 'reduce',
      });
      page.setDefaultTimeout(20000);
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(pathToFileURL(file('report.html')).href);
      const cards = page.locator('.diagram-card');
      assert.equal(await cards.count(), sections.length);
      const action = async (b) => (width <= 390 ? b.tap() : b.click());
      for (const [i, { type }] of items.entries()) {
        const card = cards.nth(i),
          box = card.locator('.diagram-svg-container');
        const inspect = () =>
          box.evaluate((el) => {
            const svg = el.querySelector('svg'),
              rect = svg.getBoundingClientRect();
            const outer = el.closest('.diagram-card');
            return {
              width: Math.round(rect.width),
              height: Math.round(rect.height),
              labels: [...svg.querySelectorAll('text,foreignObject')].filter((n) => n.textContent.trim())
                .length,
              overflow:
                document.documentElement.scrollWidth > innerWidth ||
                outer.scrollWidth > outer.clientWidth + 1,
              fit: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
              touch: [...outer.querySelectorAll('button:not([hidden])')].every(
                (b) => b.offsetHeight >= 44 && b.offsetWidth >= 44,
              ),
            };
          });
        const stats = await inspect();
        assert.ok(
          stats.width > 30 && stats.height > 30 && stats.labels && !stats.overflow && stats.touch,
          type + ' ' + JSON.stringify(stats),
        );
        rows[i][width] = stats;
        await card.screenshot({ path: file(width + '-' + type + '.png') });
        if (!stats.fit) await action(card.locator('.diagram-zoom'));
        assert.ok((await inspect()).fit, 'Fit ' + type);
        if (!stats.fit) await card.screenshot({ path: file(width + '-' + type + '-fit.png') });
        await action(card.getByRole('button', { name: 'Zoom in' }));
        await action(card.getByRole('button', { name: 'Full screen' }));
        const dialog = page.locator('dialog[open]');
        assert.ok(await dialog.locator('.diagram-svg-container > svg').isVisible());
        await action(dialog.getByRole('button', { name: 'Close full screen' }));
        if (i === 0) {
          for (const format of ['PNG', 'SVG']) {
            await action(card.locator('.diagram-options summary'));
            const [download] = await Promise.all([
              page.waitForEvent('download'),
              action(card.getByRole('button', { name: 'Download ' + format })),
            ]);
            const bytes = fs.readFileSync(await download.path());
            if (format === 'PNG') assert.ok((await sharp(bytes).metadata()).width > 150);
            else assert.match(bytes.toString(), /Is valid/);
          }
        }
      }
      for (const [i, [name]] of examples.entries()) {
        const card = cards.nth(items.length + i);
        assert.equal(await card.locator('[data-from]').count(), i ? 10 : 13);
        assert.equal(await card.locator('[data-role=failure]').count(), i ? 3 : 0);
        await card.screenshot({ path: file(width + '-' + name + '.png') });
        if ((await card.locator('.diagram-zoom').innerText()) === 'Fit')
          await action(card.locator('.diagram-zoom'));
        await card.screenshot({ path: file(width + '-' + name + '-fit.png') });
      }
      assert.deepEqual(errors, []);
      await page.close();
      console.log('HTML passed', width, items.length);
    }
    const offline = await browser.newPage({ javaScriptEnabled: false, offline: true });
    await offline.goto(pathToFileURL(file('report.html')).href);
    assert.equal(await offline.locator('.diagram-svg-container > svg').count(), sections.length);
    assert.equal(await offline.locator('[data-role=failure]').count(), 3);
    await offline.close();
    const wide = 'flowchart LR\n A[Receive] --> B[Validate] --> C[Review] --> D[Approve] --> E[Publish]';
    const demo = await generateHtml(
      { title: 'Workflow', pageType: 'website', branding: DEFAULT_BRANDING, content: fence('mermaid', wide) },
      true,
    );
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, offline: true });
    await page.setContent(demo.buffer.toString());
    const svg = page.locator('.diagram-svg-container > svg');
    await page.waitForFunction(
      () => document.querySelector('.diagram-svg-container > svg')?.id.startsWith('offline-diagram-'),
      null,
      { timeout: 6000 },
    );
    assert.ok(await svg.evaluate((e) => e.viewBox.baseVal.height > e.viewBox.baseVal.width));
    await page.locator('.diagram-options summary').click();
    await page.getByRole('button', { name: 'Switch flow direction' }).click();
    assert.ok(await svg.evaluate((e) => e.viewBox.baseVal.height < e.viewBox.baseVal.width));
    await page.close();
    console.log('Responsive reflow and original layout passed');
  } finally {
    await browser.close();
  }
}
function convert(name, buffer) {
  fs.writeFileSync(file(name + '.pptx'), buffer);
  execFileSync(
    'libreoffice',
    [
      '-env:UserInstallation=' + pathToFileURL(file('lo')).href,
      '--headless',
      '--convert-to',
      'pdf',
      '--outdir',
      out,
      file(name + '.pptx'),
    ],
    { timeout: 75000 },
  );
  return fs.readFileSync(file(name + '.pdf'));
}
const all = (doc, tag) => Array.from(doc.getElementsByTagName(tag));
async function slides() {
  const story = {
    title: 'Diagram examples',
    slides: items.map(({ title, code }) => ({
      title,
      type: 'mermaid',
      mermaid: code,
      evidence: 'Illustrative example from src/lib/diagram-gen/templates.ts',
    })),
  };
  validatePresentationArguments(story);
  const plan = (mermaid, mermaidMode) =>
    storyboard({ title: 'Checks', slides: [{ title: 'Example', type: 'mermaid', mermaid, mermaidMode }] });
  assert.throws(() => plan('flowchart LR\n A-->B\n click A "example"', 'vector'), /click/);
  assert.throws(() => plan(items[1].code, 'native'), /editable/);
  assert.equal(plan(items[0].code, 'vector').pages[0].type, 'mermaid');
  assert.equal(plan(items[0].code, 'native').pages[0].type, 'process');
  assert.equal(plan('flowchart TD\n A[(Database)] --> B', 'auto').pages[0].type, 'mermaid');
  const {
    buffer,
    plan: result,
    review,
    pdf,
  } = await produce(story, { convert: async (bytes) => convert('diagrams', bytes) });
  console.log('Slide review', review.verified, review.issues);
  assert.ok(pdf);
  assert.equal(result.pages.length, items.length);
  const zip = openPackage(buffer);
  const parse = (key) => new DOMParser().parseFromString(zip.readAsText(key), 'application/xml');
  execFileSync('pdftoppm', ['-png', '-scale-to', '1350', file('diagrams.pdf'), file('page')]);
  for (const [i, { type, code }] of items.entries()) {
    const num = i + 1;
    const doc = parse('ppt/slides/slide' + num + '.xml');
    const notes = parse('ppt/notesSlides/notesSlide' + num + '.xml');
    const source = all(notes, 'a:t')
      .map((t) => t.textContent)
      .join('\n');
    assert.ok(source.includes(code), type + ' source missing');
    const mode = result.pages[i].type;
    const expected = { flowchart: 'process', pie: 'chart', timeline: 'timeline' }[type] || 'mermaid';
    assert.equal(mode, expected);
    if (mode === 'mermaid') {
      assert.equal(all(doc, 'asvg:svgBlip').length, 1);
      assert.equal(all(doc, 'a:blip').length, 1);
    } else {
      assert.equal(all(doc, 'p:pic').length, 0);
      if (mode === 'process') {
        for (const tag of ['p:cxnSp', 'a:stCxn', 'a:endCxn']) assert.equal(all(doc, tag).length, 5);
      }
      if (mode === 'chart') assert.equal(all(doc, 'c:chart').length, 1);
      if (mode === 'timeline')
        assert.equal(all(doc, 'a:t').filter((t) => /2024/.test(t.textContent)).length, 4);
    }
    const page = sharp(file('page-' + String(num).padStart(2, '0') + '.png'));
    const { width, height } = await page.metadata();
    const stats = await page
      .extract({ left: 0, top: Math.ceil(height * 0.28), width, height: Math.floor(height * 0.6) })
      .greyscale()
      .raw()
      .toBuffer();
    const ink = stats.reduce((n, v) => n + (v < 220), 0);
    assert.ok(ink > 1500, type + ' slide body empty');
    Object.assign(rows[i], { mode, ink, source: true });
  }
  assert.deepEqual(review.issues, []);
  // Prove that choosing vector also works for the three native candidates.
  const forced = story.slides
    .filter((_, i) => rows[i].mode !== 'mermaid')
    .map((s) => ({ ...s, mermaidMode: 'vector' }));
  const exact = await produce({ ...story, slides: forced }, { convert: async (b) => convert('vectors', b) });
  assert.deepEqual(exact.review.issues, []);
  assert.ok(exact.plan.pages.every((p) => p.type === 'mermaid'));
  await referenceSlides();
  console.log('PowerPoint passed', items.length, 'and explicit vectors', forced.length);
}
async function referenceSlides() {
  const workflows = Object.entries(require('./diagram-workflows.json')).map(([key, mermaid]) => ({
    title: key === 'chapter' ? 'Chapter generation and review' : 'Output limit and failure handling',
    type: 'mermaid',
    mermaid,
    mermaidMode: 'native',
  }));
  const editable = await produce(
    { title: 'Workflow examples', slides: workflows },
    { convert: async (b) => convert('workflows', b) },
  );
  assert.deepEqual(editable.review.issues, []);
  assert.ok(editable.review.verified);
  const deck = openPackage(editable.buffer);
  for (const [i, flow] of workflows.entries()) {
    const doc = new DOMParser().parseFromString(
      deck.readAsText('ppt/slides/slide' + (i + 1) + '.xml'),
      'application/xml',
    );
    assert.equal(all(doc, 'p:grpSp').length, i ? 11 : 12);
    for (const tag of ['p:cxnSp', 'a:stCxn', 'a:endCxn']) assert.equal(all(doc, tag).length, i ? 10 : 13);
    assert.equal(all(doc, 'p:pic').length, 0);
    assert.equal(all(doc, 'a:srgbClr').filter((x) => x.getAttribute('val') === 'FFE5E2').length, i ? 3 : 0);
    const notes = new DOMParser().parseFromString(
      deck.readAsText('ppt/notesSlides/notesSlide' + (i + 1) + '.xml'),
      'application/xml',
    );
    assert.ok(
      all(notes, 'a:t')
        .map((t) => t.textContent)
        .join('\n')
        .includes(flow.mermaid),
    );
  }
  execFileSync('pdftoppm', ['-png', '-scale-to', '1350', file('workflows.pdf'), file('workflow')]);
  console.log('Both editable workflow samples passed');
}
(async () => {
  try {
    if (process.env.ONLY_REFERENCES) return await referenceSlides();
    if (!process.env.ONLY_PPT) await html();
    if (!process.env.ONLY_HTML) await slides();
    fs.writeFileSync(file('results.json'), JSON.stringify(rows, null, 2));
  } finally {
    await closeBrowser();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
