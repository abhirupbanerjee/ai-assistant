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
const { nativeEquivalent } = require('../src/lib/pptxgen/mermaid');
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
  swimlane: 'Request approvals by owner',
  kanban: 'Task status',
};
const items = Object.entries(DIAGRAM_TEMPLATES).map(([type, t]) => ({
  type,
  code: require('./diagram-regressions.json')[type] ?? t.example,
  title: titles[type],
}));
assert.equal(items.length, 21);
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
          stats.width > 30 && stats.height > 30 && stats.labels && stats.fit && !stats.overflow && stats.touch,
          type + ' ' + JSON.stringify(stats),
        );
        if (type === 'erDiagram') {
          const mask = box.locator('.edgeLabels rect:has(+ foreignObject)');
          assert.equal(await mask.evaluate(el => getComputedStyle(el).fill), 'rgb(255, 255, 255)');
        }
        rows[i][width] = stats;
        await card.screenshot({ path: file(width + '-' + type + '.png') });
        await action(card.getByRole('button', { name: 'Zoom in' }));
        await action(card.getByRole('button', { name: 'Full screen' }));
        const dialog = page.locator('dialog[open]');
        assert.ok(await dialog.locator('.diagram-svg-container > svg').isVisible());
        assert.ok((await inspect()).fit, 'Expanded ' + type);
        await action(dialog.getByRole('button', { name: 'Close full screen' }));
        await dialog.waitFor({state: 'detached'});
        assert.ok((await inspect()).fit, 'Restored ' + type);
        if (type === 'kanban') {
          const editor = card.locator('.board-editor');
          await action(editor.locator('summary'));
          const column = editor.locator('section');
          const task = editor.getByLabel('Status for Check budget');
          // Drag by the card title, clear of its native status selector.
          if (width === 1280)
            await editor
              .locator('[draggable]')
              .nth(1)
              .dragTo(column.nth(2), {
                sourcePosition: { x: 13, y: 15 },
                targetPosition: { x: 14, y: 20 },
              });
          else await task.selectOption('2');
          await column.nth(2).getByLabel('Status for Check budget').waitFor();
          assert.match(
            await card.locator('.diagram-source pre').textContent(),
            /done\[Done\][\s\S]*costs\[Check budget\]/,
          );
          assert.ok(await card.locator('.diagram-svg-container svg').isVisible());
          assert.ok(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
          await card.screenshot({ path: file(width + '-moved.png') });
          await action(editor.getByRole('button', { name: 'Reset board' }));
          await column.first().getByLabel('Status for Check budget').waitFor();
          assert.equal(await card.locator('.diagram-source pre').textContent(), items[i].code);
          await action(editor.locator('summary'));
        }
        if (i === 0 || type === 'swimlane' || type === 'kanban') {
          for (const format of ['PNG', 'SVG']) {
            await action(card.locator('.diagram-options summary'));
            const [download] = await Promise.all([
              page.waitForEvent('download'),
              action(card.getByRole('button', { name: 'Download ' + format })),
            ]);
            const bytes = fs.readFileSync(await download.path());
            if (format === 'PNG') assert.ok((await sharp(bytes).metadata()).width > 150);
            else
              assert.match(
                bytes.toString(),
                type === 'swimlane' ? /Release funds/ : type === 'kanban' ? /Draft brief/ : /Is valid/,
              );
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
    // Markdown reports use a flex column beside the table of contents. A
    // wide SVG should fit the column without a nested scroller.
    const markdown = await generateHtml(
      {
        title: 'Diagram report',
        pageType: 'report',
        branding: DEFAULT_BRANDING,
        content: '## Journey\n\n' + fence('mermaid', DIAGRAM_TEMPLATES.journey.example),
      },
      true,
    );
    const phone = await browser.newPage({ viewport: { width: 320, height: 700 }, offline: true });
    await phone.setContent(markdown.buffer.toString());
    assert.match(await phone.locator('body').innerText(), /Formal report/);
    assert.ok(
      await phone
        .locator('.diagram-svg-container[data-ready]')
        .evaluate(
          (box) =>
            box.scrollWidth <= box.clientWidth && box.scrollHeight <= box.clientHeight &&
            box.getBoundingClientRect().right <= innerWidth &&
            document.documentElement.scrollWidth <= innerWidth,
        ),
    );
    await phone.close();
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
    request: 'Create an editable PowerPoint gallery of independent Mermaid examples.\n\n' +
      items.map(({ code }) => code).join('\n\n'),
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
  assert.ok(!review.issues.some(issue => /dedicated solution architecture/i.test(issue)));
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
    const expected =
      { flowchart: 'process', pie: 'chart', timeline: 'timeline', swimlane: 'swimlane', kanban: 'kanban' }[
        type
      ] || 'mermaid';
    assert.equal(mode, expected);
    if (mode === 'mermaid') {
      assert.equal(all(doc, 'asvg:svgBlip').length, 1);
      assert.equal(all(doc, 'a:blip').length, 1);
    } else {
      assert.equal(all(doc, 'p:pic').length, 0);
      if (mode === 'process') {
        for (const tag of ['p:cxnSp', 'a:stCxn', 'a:endCxn']) assert.equal(all(doc, tag).length, 5);
      }
      if (mode === 'swimlane') {
        assert.ok(all(doc, 'a:prstGeom').some(el => el.getAttribute('prst') === 'diamond'));
        for (const tag of ['p:cxnSp', 'a:stCxn', 'a:endCxn', 'p:grpSp'])
          assert.equal(all(doc, tag).length, 4);
        for (const owner of ['Requester', 'Reviewer', 'Finance'])
          assert.ok(all(doc, 'a:t').some((t) => t.textContent === owner));
      }
      if (mode === 'kanban') {
        const labels = all(doc, 'a:t')
          .map((t) => t.textContent)
          .join(' ');
        for (const expected of [
          'To do',
          'In progress',
          'Done',
          'Maya',
          'High priority',
          'Noah',
          'Draft brief',
          'Check budget',
        ])
          assert.ok(labels.includes(expected), expected);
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
  // Prove that choosing vector also works for all native candidates.
  const forced = story.slides
    .filter((_, i) => rows[i].mode !== 'mermaid')
    .map((s) => ({ ...s, mermaidMode: 'vector' }));
  const exact = await produce({ ...story, slides: forced }, { convert: async (b) => convert('vectors', b) });
  assert.deepEqual(exact.review.issues, []);
  const vectorDeck = openPackage(exact.buffer);
  for (const [i, slide] of forced.entries()) {
    const svg = vectorDeck.readAsText('ppt/slides/slide' + (i + 1) + '.xml');
    assert.match(svg, /asvg:svgBlip/);
    assert.match(svg, /a:blip /);
    const notes = new DOMParser().parseFromString(
      vectorDeck.readAsText('ppt/notesSlides/notesSlide' + (i + 1) + '.xml'),
      'application/xml',
    );
    assert.ok(
      all(notes, 'a:t')
        .map((t) => t.textContent)
        .join('\n')
        .includes(slide.mermaid),
    );
  }
  execFileSync('pdftoppm', ['-png', '-scale-to', '1350', file('vectors.pdf'), file('vector')]);
  assert.ok(exact.plan.pages.every((p) => p.type === 'mermaid'));
  await referenceSlides();
  await nativeTeamSlides();
  console.log('PowerPoint passed', items.length, 'and explicit vectors', forced.length);
}
async function nativeTeamSlides() {
  const story = {
    title: 'Service desk',
    request: 'Create editable PowerPoint swimlane and Kanban slides without Mermaid. Show the return loop.',
    slides: [
      {
        title: 'Access approval',
        type: 'swimlane',
        swimlaneData: {
          lanes: ['Requester', 'Manager', 'IT support'],
          steps: [
            { number: 1, title: 'Submit form', lane: 'Requester' },
            { number: 2, title: 'Review request', lane: 'Manager', kind: 'decision' },
            { number: 3, title: 'Grant access', lane: 'IT support' },
            { number: 4, title: 'Check access', lane: 'Requester' },
          ],
          edges: [
            { from: 1, to: 2 },
            { from: 2, to: 1, label: 'Revise' },
            { from: 2, to: 3, label: 'Approved' },
            { from: 3, to: 4 },
          ],
        },
      },
      {
        title: 'Access requests by status',
        type: 'kanban',
        kanbanData: {
          columns: [
            { header: 'Queued', cards: ['Email access', 'Project folder'] },
            { header: 'Assigned', cards: ['VPN access'] },
            { header: 'Complete', cards: ['Help desk login'] },
          ],
        },
      },
    ],
  };
  validatePresentationArguments(story);
  const result = await produce(story, { convert: async (bytes) => convert('native', bytes) });
  assert.deepEqual(
    result.plan.pages.map((s) => s.type),
    ['swimlane', 'kanban'],
  );
  assert.deepEqual(result.review.issues, []);
  const zip = openPackage(result.buffer);
  for (let i = 1; i <= 2; i++) {
    const slide = new DOMParser().parseFromString(
      zip.readAsText('ppt/slides/slide' + i + '.xml'),
      'application/xml',
    );
    const notes = zip.readAsText('ppt/notesSlides/notesSlide' + i + '.xml');
    assert.doesNotMatch(notes, /Mermaid source/i);
    assert.equal(all(slide, 'p:pic').length, 0);
    if (i === 1) {
      for (const tag of ['p:grpSp', 'p:cxnSp', 'a:stCxn', 'a:endCxn'])
        assert.equal(all(slide, tag).length, 4);
      for (const str of ['Requester', 'Manager', 'IT support', 'Approved', 'Revise'])
        assert.ok(
          all(slide, 'a:t').some((t) => t.textContent === str),
          str,
        );
    } else assert.ok(all(slide, 'a:t').some((t) => t.textContent === 'VPN access'));
  }
  execFileSync('pdftoppm', ['-png', '-scale-to', '1350', file('native.pdf'), file('native')]);
  console.log('Direct swimlane and Kanban without Mermaid passed');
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
    // Decision paths can repeat a step. Match every connector to the
    // source graph by its attached group labels, independent of layout.
    const { steps, edges } = nativeEquivalent(flow).processData;
    assert.equal(steps.length, i ? 11 : 12);
    assert.equal(edges.length, i ? 10 : 13);
    const groups = new Map();
    const fills = new Map();
    for (const shape of all(doc, 'p:grpSp')) {
      const id = all(shape, 'p:cNvPr')[0].getAttribute('id');
      const label = all(shape, 'a:t').map(t => t.textContent).join(' ').replace(/\s+/g, ' ').trim();
      assert.ok(id && !groups.has(id));
      groups.set(id, label);
      fills.set(label, all(shape, 'a:srgbClr')[0].getAttribute('val'));
    }
    const names = new Map(steps.map(step => [step.number, step.title]));
    assert.deepEqual(new Set(groups.values()), new Set(names.values()));
    const connections = all(doc, 'p:cxnSp').map(connector =>
      ['a:stCxn', 'a:endCxn'].map(tag => {
        const endpoints = all(connector, tag);
        assert.equal(endpoints.length, 1);
        return groups.get(endpoints[0].getAttribute('id'));
      }));
    assert.deepEqual(connections.sort(), edges.map(e => [names.get(e.from), names.get(e.to)]).sort());
    assert.equal(all(doc, 'p:pic').length, 0);
    if (i) {
      const failures = steps.slice(-3).map(step => fills.get(step.title));
      assert.equal(new Set(failures).size, 1);
      assert.notEqual(failures[0], fills.get(steps[0].title));
    }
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
