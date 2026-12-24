// Run from the repository root with node scripts/test-chat-diagrams.cjs.
// All endpoints are intercepted by the shared workspace fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('esbuild');
const run = require('./test-phone-chat.cjs');

async function examples() {
  const bundle = await build({
    stdin: {
      contents: `
 export * from './src/lib/diagram-gen/templates';
 export * from './src/lib/diagram-gen/validator';
 export * from './src/lib/diagram-gen/chat';
 `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    plugins: [
      {
        name: 'offline',
        setup(b) {
          b.onResolve({ filter: /tool-config$/ }, (a) => ({ path: a.path, namespace: 'fixture' }));
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: 'export const getToolConfig=async()=>null;',
          }));
        },
      },
    ],
  });
  const api = { exports: {} };
  new Function('module', bundle.outputFiles[0].text)(api);
  const {
    DIAGRAM_TEMPLATES,
    buildGenerationPrompt,
    validateMermaidSyntax: validate,
    sanitizeMermaidCode: clean,
    diagramMessage,
  } = api.exports;
  const items = Object.entries(DIAGRAM_TEMPLATES).map(([type, { example }]) => {
    const source = require('./diagram-regressions.json')[type] ?? example;
    const code = clean(source);
    if (type === 'architecture') assert.equal(code, source);
    assert.equal(clean(code), code, type);
    assert.deepEqual(validate(code, type).errors, [], type);
    return { type, code, title: type };
  });
  assert.equal(items.length, 21);
  const chain = (n) => 'flowchart TD\n' + Array.from({ length: n }, (_, i) => 'A' + i).join(' --> ');
  assert.equal(validate(chain(30), 'flowchart').valid, true);
  assert.equal(validate(chain(31), 'flowchart').valid, false);
  assert.equal(validate('---\nconfig:\n  layout: elk\n---\n' + chain(5), 'flowchart').valid, false);
  assert.doesNotMatch(buildGenerationPrompt('flowchart', 'test', 'LR').system, /layout: elk|\{DIRECTION\}/);
  const raw = 'flowchart TD\n A["R&D"] --> B{"Cost < 100"} --> C["Total > 100"]';
  const cleaned = clean(raw);
  assert.equal(cleaned, 'flowchart TD\n A["R&D"] --> B{"Cost &lt; 100"} --> C["Total &gt; 100"]');
  assert.equal(clean(cleaned), cleaned);
  assert.deepEqual(validate(cleaned, 'flowchart').errors, []);
  assert.equal(clean('flowchart TD\n A --> B & C'), 'flowchart TD\n A --> B & C');
  const a = fence(items[0].code);
  assert.equal(diagramMessage(a + '\nNext', [], true).writing, false);
  assert.equal(diagramMessage(a + '\n\n' + a.slice(0, -1), [], true).text, a + '\n\n');
  assert.equal(diagramMessage(a + '\n\n' + a, items).text.trim(), a);
  assert.equal(diagramMessage(a + '\nDraft requires review', items).text.includes('Draft'), true);
  return items;
}
const fence = (c) => '\x60\x60\x60mermaid\n' + c + '\n\x60\x60\x60';
const sample =
  'flowchart TD\n A[Submit request] --> B{Complete?}\n B -->|Yes| C[Assign reviewer]\n B -->|No| D[Request details]\n D --> A\n C --> E[Notify applicant]';
const wide =
  'flowchart LR\n A[Receive request] --> B[Verify identity] --> C[Check documents] --> D[Assign reviewer] --> E[Issue decision] --> F[Notify applicant]';
const report = [];
const dir = process.env.DIAGRAM_PREVIEWS;
if (dir) fs.mkdirSync(dir, { recursive: true });
async function main() {
  const items = await examples();
  await run(
    async ({ page, message, click, hasTouch }) => {
      const { width } = page.viewportSize();
      const wait = (t = 250) => page.waitForTimeout(t);
      const capture = async (name) => {
        if (dir) await page.screenshot({ path: path.join(dir, width + '-' + name + '.png') });
      };
      const start = async (text) => {
        const n = await page.evaluate(() => window.turns.length);
        await message.fill(text);
        await click('Send message');
        await page.waitForFunction((n) => window.turns.length > n, n);
      };
      const done = async () => {
        await page.evaluate(() => window.done());
        await page.locator('.streaming-live').waitFor({ state: 'hidden' });
        await wait(400);
      };
      const chunk = async (text) => {
        await page.evaluate((text) => window.chunk(text), text);
        await wait();
      };
      const diagram = (name) => page.locator('main [data-diagram="' + name + '"]');
      const svg = (card) => card.locator('.diagram-surface > svg');
      const show = async (card, name) => {
        await svg(card).waitFor({ timeout: 25000 });
        await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await wait(185);
        await capture(name);
        const info = await card.evaluate((el) => {
          const s = el.querySelector('.diagram-surface > svg'),
            vp = s.parentElement.parentElement;
          const { width: w, height: h } = s.getBoundingClientRect();
          const labels = [...s.querySelectorAll('text,foreignObject')].filter(
            (e) => e.textContent.trim() && e.getBoundingClientRect().width,
          );
          const scale = s.getScreenCTM().a;
          return {
            width: w,
            height: h,
            scale,
            labels: labels.length,
            overflow:
              document.documentElement.scrollWidth > innerWidth || el.scrollWidth > el.clientWidth + 2,
            viewport: [vp.clientWidth, vp.clientHeight],
            scroll: [vp.scrollWidth, vp.scrollHeight],
            wrapper: !!el.closest('pre'),
            accessible: !!s.parentElement.getAttribute('aria-description'),
            actions: [...el.querySelectorAll('button')]
              .filter((b) => b.offsetWidth)
              .map((b) => [b.offsetWidth, b.offsetHeight]),
          };
        });
        console.log(width, name, JSON.stringify(info));
        report.push({ screen: width, name, ...info });
        if (dir) fs.writeFileSync(path.join(dir, 'measurements.json'), JSON.stringify(report, null, 2));
        assert.ok(
          info.width > 10 &&
            info.height > 10 &&
            info.labels &&
            info.scale > 0 &&
            info.scroll.every((n, i) => n <= info.viewport[i] + 1) &&
            info.accessible &&
            !info.wrapper &&
            !info.overflow,
          name,
        );
        assert.ok(info.actions.every(([w, h]) => w >= 44 && h >= 44));
      };
      try {
        await start('Show how an application moves through review.');
        await chunk('Incomplete requests go back to the applicant.\n\n' + fence(sample).slice(0, -3));
        await page.getByText('Writing diagram…').waitFor();
        await chunk('\x60\x60\x60');
        const card = diagram('Flowchart').first();
        await svg(card).waitFor({ timeout: 18000 });
        const id = await svg(card).getAttribute('id');
        await chunk('\nOnly complete requests reach a reviewer.');
        await page.getByText('Only complete requests reach a reviewer.').waitFor();
        assert.equal(await svg(card).getAttribute('id'), id);
        await done();
        await show(card, 'application');
        await start('Show the diagram examples.');
        await page.evaluate((items) => {
          for (const item of items) window.diagram(item);
        }, items);
        await chunk(
          items.map((item) => fence(item.code)).join('\n\n') +
            '\nTool run completed — 21 artifacts generated below.',
        );
        await done();
        await page.waitForFunction(
          () =>
            document.querySelectorAll('main .diagram-surface svg[id^=mermaid-]').length +
              document.querySelectorAll('main details details').length >=
            22,
          undefined,
          { timeout: 60000 },
        );
        const errors = await page
          .locator('main details details')
          .evaluateAll((els) => els.map((el) => el.parentElement.textContent.slice(0, 250)));
        assert.deepEqual(errors, []);
        assert.equal(await page.getByText(/Tool run completed/).count(), 0);
        for (const item of items) {
          const card = diagram(item.type);
          await show(card, item.type);
          if (item.type === 'swimlane' || item.type === 'kanban') {
            const labels = await svg(card).textContent();
            for (const name of item.type === 'swimlane'
              ? ['Requester', 'Reviewer', 'Finance', 'No', 'Yes', 'Update details']
              : ['To do', 'In progress', 'Done', 'Maya', 'Noah', 'Appoint lead'])
              assert.ok(labels.includes(name), name);
          }
          if (item.type === 'erDiagram') {
            const mask = card.locator('.edgeLabels rect:has(+ foreignObject)');
            assert.equal(await mask.evaluate(el => getComputedStyle(el).fill), 'rgb(255, 255, 255)');
          }
          if (item.type === 'kanban') {
            const press = (name) => {
              const button = card.getByRole('button', { name, exact: true });
              return hasTouch ? button.tap() : button.click();
            };
            await press('Diagram options');
            for (const extension of ['svg', 'png']) {
              const [dl] = await Promise.all([
                page.waitForEvent('download', { timeout: 7000 }),
                press('Download ' + extension.toUpperCase()),
              ]);
              const bytes = fs.readFileSync(await dl.path());
              if (extension === 'svg') assert.match(bytes.toString(), /Draft brief/);
              else assert.ok((await require('sharp')(bytes).metadata()).width > 150);
              if (dir) fs.writeFileSync(path.join(dir, width + '-export-kanban.' + extension), bytes);
            }
            await press('Diagram options');
          }
          const read = card.getByRole('button', { name: 'Readable size' });
          if (await read.count()) {
            await read.click();
            await card.getByRole('button', { name: 'Fit diagram' }).click();
            await wait(90);
            assert.ok(
              await card
                .locator('[data-diagram-viewport]')
                .evaluate(
                  (el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
                ),
              item.type + ' overview',
            );
            await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
            await capture(item.type + '-fit');
          }
        }
        assert.equal(await page.locator('main [data-diagram]').count(), items.length + 1);
        for (const [name, code] of Object.entries(require('./diagram-workflows.json'))) {
          await start('Draw ' + name);
          await page.evaluate(({ code, name }) => window.diagram({ type: 'flowchart', code, title: name }), {
            code,
            name,
          });
          await done();
          const flow = diagram(name);
          await show(flow, name);
          assert.equal(await flow.locator('[data-node]').count(), name === 'chapter' ? 12 : 11);
          assert.equal(await flow.locator('[data-from]').count(), name === 'chapter' ? 13 : 10);
          assert.equal(await flow.locator('[data-role=failure]').count(), name === 'chapter' ? 0 : 3);
          const fitFlow = flow.getByRole('button', { name: 'Fit diagram', exact: true });
          if (await fitFlow.count()) await fitFlow.first().click();
          await wait();
          await capture(name + '-fit');
        }
        await interactions({
          page,
          width,
          hasTouch,
          show,
          card,
          svg,
          wait,
          start,
          done,
          chunk,
          diagram,
          capture,
        });
      } catch (err) {
        console.error((await page.locator('main').innerText()).slice(-1800));
        await capture('failure');
        throw err;
      }
    },
    {
      initialText: '',
      sizes: [
        [1280, 900, false],
        [390, 844, true],
        [768, 1024, false],
        [320, 700, true],
      ],
    },
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

async function interactions({
  page,
  width,
  hasTouch,
  show,
  card,
  svg,
  wait,
  start,
  done,
  chunk,
  diagram,
  capture,
}) {
  const press = async (el) => (hasTouch ? el.tap() : el.click());
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const action = async (scope, name) => press(button(scope, name));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await start('Show a six-step workflow.');
  await chunk(fence(wide));
  await done();
  await wait(600);
  const flow = diagram('Flowchart').last();
  await show(flow, 'wide');
  assert.ok(await svg(flow).evaluate((e) => e.viewBox.baseVal.height > e.viewBox.baseVal.width));
  await action(flow, 'Diagram options');
  await action(flow, 'Original layout');
  await wait(400);
  await svg(flow).waitFor();
  assert.ok(await svg(flow).evaluate((e) => e.viewBox.baseVal.height < e.viewBox.baseVal.width));
  await action(flow, 'View source');
  assert.equal(await flow.locator('.diagram-actions + div + pre').textContent(), wide);
  await action(flow, 'Diagram options');
  await action(flow, 'Readable size');
  await action(flow, 'Fit diagram');
  await wait();
  assert.ok(
    await flow.locator('[data-diagram-viewport]').evaluate((e) => e.clientWidth >= e.scrollWidth - 1),
  );
  await action(flow, 'Readable size');
  await action(flow, 'Expand diagram');
  const full = page.locator('dialog[open]');
  await full.waitFor();
  const assertFit = async (scope) => {
    const viewport = scope.locator('[data-diagram-viewport]');
    await viewport.waitFor();
    assert.ok(await viewport.evaluate((v) =>
      v.clientWidth > 0 && v.clientHeight > 0 && v.scrollWidth <= v.clientWidth + 1 && v.scrollHeight <= v.clientHeight + 1
    ));
  };
  await assertFit(full);
  const before = (await svg(full).boundingBox()).width;
  await action(full, 'Zoom in');
  await wait();
  assert.ok((await svg(full).boundingBox()).width > before);
  const vp = full.locator('[data-diagram-viewport]');
  if (!hasTouch) {
    const b = await vp.boundingBox();
    await page.mouse.move(b.x + 235, b.y + 38);
    await page.mouse.down();
    await page.mouse.move(b.x + 68, b.y + 38, { steps: 8 });
    await page.mouse.up();
    assert.ok(await vp.evaluate((e) => e.scrollLeft > 50));
  } else {
    const client = await page.context().newCDPSession(page);
    const box = await vp.boundingBox();
    for (const [type, x] of [
      ['touchStart', 284],
      ['touchMove', 208],
      ['touchMove', 142],
      ['touchMove', 70],
      ['touchEnd', 0],
    ])
      await client.send('Input.dispatchTouchEvent', { type, touchPoints: x ? [{ x, y: box.y + 28 }] : [] });
    await wait();
    assert.ok(await vp.evaluate((el) => el.scrollLeft > 30));
  }
  await action(full, 'Fit diagram');
  await wait();
  await capture('full');
  await action(full, 'Close full screen');
  await full.waitFor({ state: 'hidden' });
  await assertFit(flow);
  await action(flow, 'Open in canvas');
  const canvas = page.locator('#artifacts-panel .diagram-viewer');
  await svg(canvas).waitFor();
  await wait(500);
  await assertFit(canvas);
  await action(canvas, 'Split');
  await canvas.locator('[data-mode=source]').waitFor();
  await wait();
  await assertFit(canvas);
  await capture('split');
  await action(canvas, 'Source');
  assert.equal(await canvas.locator('code').textContent(), wide);
  await action(canvas, 'Preview');
  await svg(canvas).waitFor();
  await wait(400);
  await action(canvas, 'Zoom in');
  await wait();
  await action(canvas, 'Fit diagram');
  await wait();
  assert.ok(
    await canvas
      .locator('[data-diagram-viewport]')
      .evaluate((el) => el.clientWidth >= el.scrollWidth - 1 && el.clientHeight >= el.scrollHeight - 1),
  );
  await capture('canvas');
  await action(page.locator('#artifacts-panel'), 'Back to artifacts');
  await wait(350);
  if (hasTouch) await page.setViewportSize({ width: 320, height: 700 });
  await action(card, 'Diagram options');
  const drive = card.locator('button[title*="Google Drive"]');
  await drive.waitFor();
  await drive.scrollIntoViewIfNeeded();
  assert.ok(
    await drive.evaluate((e) => {
      const r = e.getBoundingClientRect();
      return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }),
  );
  await capture('options');
  for (const type of ['SVG', 'PNG']) {
    const [dl] = await Promise.all([page.waitForEvent('download'), action(card, 'Download ' + type)]);
    const buf = fs.readFileSync(await dl.path());
    if (dir) fs.writeFileSync(path.join(dir, width + '-diagram.' + type.toLowerCase()), buf);
    assert.ok(buf.length > 1000);
    if (type === 'SVG') {
      assert.ok(buf.toString().includes('Notify applicant'));
      assert.ok(
        await page.evaluate(
          (xml) => !new DOMParser().parseFromString(xml, 'image/svg+xml').querySelector('parsererror'),
          buf.toString(),
        ),
      );
    } else assert.equal(buf.subarray(1, 4).toString(), 'PNG');
  }
  await action(card, 'Diagram options');
  await start('Show the decision criteria.');
  const label = 'flowchart TD\n A["R&D"] --> B{"Cost &lt; 100"} --> C["Total &gt; 100"]';
  await page.evaluate((code) => window.diagram({ type: 'flowchart', code, title: 'Thresholds' }), label);
  await chunk(
    'Check the amount.\n\n' +
      fence(label) +
      '\n\nKeep the original units.\n\n' +
      fence(label) +
      '\nTool run completed — 1 artifact generated below.',
  );
  await done();
  const labels = diagram('Thresholds');
  await show(labels, 'labels');
  assert.deepEqual(await labels.locator('.nodeLabel').allTextContents(), [
    'R&D',
    'Cost < 100',
    'Total > 100',
  ]);
  await start('Show a fallback example.');
  await chunk(fence('flowchart TD\n A --> B[Unclosed'));
  await done();
  await page.getByText('Render error details').waitFor();
  await start('Preserve left to right.');
  await page.evaluate(
    (code) => window.diagram({ type: 'flowchart', code, title: 'Fixed direction', direction: 'LR' }),
    wide,
  );
  await done();
  await wait(450);
  const fixed = diagram('Fixed direction');
  await svg(fixed).waitFor();
  assert.ok(await svg(fixed).evaluate((e) => e.viewBox.baseVal.height < e.viewBox.baseVal.width));
  console.log(width, 'Interaction checks passed');
}
