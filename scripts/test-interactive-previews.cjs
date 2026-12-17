// Run with node -r tsx/cjs. No network or production credentials.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { interactivePreview, previewSandbox } = require('../src/lib/site-hosting/interactive-preview');
const { scenarios } = require('../src/lib/projects/acceptance');
const { pilot, operations } = require('../src/lib/projects/pilot');
const { dashboard } = require('../src/lib/projects/dashboard');
const { threadSelection } = require('../src/lib/chat-models');
const { build } = require('esbuild');

async function mount(page, html, legacy = false) {
  assert.equal(previewSandbox, 'allow-scripts');
  await page.setContent(
    '<iframe title="Private solution preview" sandbox="allow-scripts" width="1240" height="760"></iframe>',
  );
  await page.locator('iframe').evaluate(
    (el, html) => {
      el.srcdoc = html;
    },
    legacy ? html : interactivePreview(html),
  );
  return page.frameLocator('iframe');
}
async function testForm(page) {
  const html = `<!doctype html><form action="https://example.invalid/submit">
   <input required name="query"><button><span>Search</span></button><button type="button">Other</button>
   <textarea></textarea></form><output></output>
   <script>let n=0; document.addEventListener('submit',e=>{
     e.preventDefault();document.querySelector('output').textContent=++n+' '+e.target.query.value+' '+e.submitter.innerText;
   });</script>`;
  const f = await mount(page, html);
  const input = f.locator('input'),
    button = f.locator('span'),
    out = f.locator('output');
  await button.click();
  assert.equal(await out.innerText(), '');
  await input.fill('regional shipments');
  await input.press('Enter');
  assert.equal(await out.innerText(), '1 regional shipments Search');
  await button.click();
  assert.equal(await out.innerText(), '2 regional shipments Search');
  await f.locator('textarea').press('Enter');
  await f.getByText('Other').click();
  assert.equal(await out.innerText(), '2 regional shipments Search');
  assert.equal(
    await input.evaluate(() => {
      try {
        return !!window.parent.document;
      } catch {
        return false;
      }
    }),
    false,
  );
  console.log(
    'Independent form bot: click, Enter, validation, multiline, non-submit and opaque origin passed',
  );
}
async function testModels(page) {
  const { outputFiles } = await build({
    stdin: {
      contents: `
 import React from 'react';import {createRoot} from 'react-dom/client';
 import ModelSelector from './src/components/chat/ModelSelector';
 function Chat(){
  const [id,change]=React.useState('one'),[ready,status]=React.useState(false)
  return <><nav>{['two','strict','named','empty','stale','default'].map(t=><button key={t} onClick={()=>change(t)}>{t}</button>)}</nav>
    <ModelSelector threadId={id} onModelStatusChange={status} requireStrictSourceModel={id==='strict'}/>
    <button disabled={!ready}>Send</button></>
 }
 createRoot(document.getElementById('root')).render(<Chat/>)
 `,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    platform: 'browser',
  });
  page.setDefaultTimeout(15000);
  const requests = [];
  await page.route('https://assistant.test/**', async (route) => {
    const req = route.request();
    if (req.url() === 'https://assistant.test/')
      return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
    const id = req.url().split('/')[5];
    requests.push([id, req.method()]);
    const models =
      id === 'empty'
        ? []
        : [
            {
              id: 'live',
              displayName: 'Active',
              enabled: true,
              strictSourceCompatible: true,
              isDefault: id === 'default',
            },
          ];
    return route.fulfill({
      json: {
        availableModels: models,
        ...threadSelection(id === 'named' ? 'live' : id === 'stale' ? 'retired' : null, models),
      },
    });
  });
  await page.goto('https://assistant.test/');
  await page.addScriptTag({ content: outputFiles[0].text });
  for (const [id, label, ready] of [
    ['one', 'Auto', true],
    ['two', 'Auto', true],
    ['named', 'Active', true],
    ['strict', 'Auto', false],
    ['empty', 'No models', false],
    ['default', 'Active', true],
    ['stale', 'Invalid model', false],
  ]) {
    if (id !== 'one') {
      await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/' + id + '/model')),
        page.getByRole('button', { name: id, exact: true }).click(),
      ]);
    }
    await page.getByRole('button', { name: 'Model · ' + label, exact: true }).waitFor();
    await page.waitForFunction(
      (expected) =>
        [...document.querySelectorAll('button')].some(
          (b) => b.textContent === 'Send' && b.disabled !== expected,
        ),
      ready,
    );
  }
  assert.ok(requests.every((r) => r[1] === 'GET'));
  console.log(
    'React model selector: two new chats, explicit choice, strict mode, empty catalog, default and retired override passed',
  );
}
async function run() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [],
      requests = [];
    page.setDefaultTimeout(5000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (r) => {
      requests.push(r.request().url());
      return r.abort();
    });
    for (const make of [pilot, operations]) {
      const model = make(),
        html = await dashboard(model, 'QA workbook');
      const legacy = await mount(page, html, true);
      await legacy.locator('#question').fill(model.metrics[0].id);
      await legacy.locator('#ask button').click();
      assert.equal(
        await legacy.locator('#answer').innerText(),
        '',
        'expected sandboxed control to reproduce original issue',
      );
      const f = await mount(page, html),
        q = f.locator('#question'),
        out = f.locator('#answer');
      const cases = scenarios(model);
      for (const [i, c] of cases.entries()) {
        await f.locator('#entity').selectOption({ value: c.scope });
        await q.fill(c.question);
        if (i % 2) await q.press('Enter');
        else await f.locator('#ask button').click();
        const answer = await out.innerText();
        for (const term of c.expected) assert.ok(answer.includes(term), c.question + ' → ' + answer);
      }
      if (make === pilot) {
        await q.fill('What about Bank B in Q2 2026?');
        await q.press('Enter');
        await q.fill('What if both banks lose 20% of capital?');
        await f.locator('#ask button').click();
        assert.match(await out.innerText(), /Q2 2026 .*23\.12%/);
      }
      console.log(model.name, cases.length, 'embedded questions passed');
    }
    await testForm(page);
    assert.deepEqual(requests, []);
    await testModels(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
