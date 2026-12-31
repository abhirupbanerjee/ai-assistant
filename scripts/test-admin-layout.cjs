// Run from the repository root with node scripts/test-admin-layout.cjs.
// Render the full admin page. Only Next routing, authentication and network data are simulated.
const assert = require('node:assert/strict');
const { readFileSync, mkdirSync } = require('node:fs');
const { build } = require('esbuild');
const postcss = require('postcss');
const tailwind = require('tailwindcss');
const { chromium } = require('playwright');
const data = require('./fixtures/admin-layout.cjs');

const widths = [320, 360, 390, 430, 640, 768, 820, 1024, 1280];
const screenshots = process.env.ADMIN_PREVIEWS;
const read = (path) => readFileSync(path, 'utf8');

async function assets() {
  const mocks = {
    'next/navigation': `const router={push(url){history.pushState(null,'',url)},replace(url){history.replaceState(null,'',url)}};
    export const useRouter=()=>router, usePathname=()=>location.pathname, useSearchParams=()=>new URLSearchParams(location.search);`,
    'next-auth/react': `export const useSession=()=>({status:'authenticated',data:{user:{email:'admin@example.test',role:'super_admin'}}});`,
  };
  const [js, css] = await Promise.all([
    build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
   import {createRoot} from 'react-dom/client';
   import {ToastProvider} from './src/contexts/ToastContext';
   import Admin from './src/app/admin/page';
   createRoot(document.getElementById('root')).render(<ToastProvider><Admin/></ToastProvider>);`,
      },
      bundle: true,
      write: false,
      jsx: 'automatic',
      loader: { '.css': 'empty' },
      define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
      plugins: [
        {
          name: 'routing',
          setup(b) {
            b.onResolve({ filter: /^(next\/navigation|next-auth\/react)$/ }, (a) => ({
              path: a.path,
              namespace: 'mock',
            }));
            b.onLoad({ filter: /.*/, namespace: 'mock' }, (a) => ({ contents: mocks[a.path] }));
          },
        },
      ],
    }),
    postcss([tailwind('./tailwind.config.ts')]).process(read('src/app/globals.css'), {
      from: 'src/app/globals.css',
    }),
  ]);
  return { js: js.outputFiles[0].text, css: css.css + read('src/app/admin/admin.css') };
}

// Compare the main pane and clipped ancestors independently. Wide tables in their
// own scroll regions are intentional, but card actions must always be reachable.
function inspectPane() {
  const main = document.querySelector('main');
  const problems = [];
  if (main.scrollWidth > main.clientWidth + 1) problems.push('pane +' + (main.scrollWidth - main.clientWidth));
  for (const el of main.querySelectorAll('*')) {
    if (
      !el.clientWidth ||
      !(el instanceof HTMLElement) ||
      el.matches('.truncate, .sr-only, input, textarea, select')
    )
      continue;
    const excess = el.scrollWidth - el.clientWidth;
    if (
      excess > 3 &&
      (getComputedStyle(el).overflowX === 'hidden' ||
        el.matches(
          '.admin-records, [role=dialog], .admin-toolbar, .admin-wide-toolbar, .admin-actions, .admin-key-row',
        ))
    ) {
      problems.push(el.className.slice(0, 60) + ' +' + excess);
    }
  }
  for (const el of main.querySelectorAll('.admin-records :is(button, a, select, input)')) {
    if (!el.clientWidth || getComputedStyle(el.closest('table')).display === 'table') continue;
    const box = el.getBoundingClientRect();
    if (box.right > innerWidth + 1 || box.left < -1) problems.push('offscreen ' + (el.title || el.innerText));
  }
  return problems;
}
const button = (parent, name) => parent.getByRole('button', { name, exact: true });
async function run() {
  const { js, css } = await assets();
  const browser = await chromium.launch({ executablePath: process.env.TEST_CHROMIUM_PATH });
  const errors = [];
  if (screenshots) mkdirSync(screenshots, { recursive: true });
  try {
    const p = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    p.setDefaultTimeout(4500);
    p.on('pageerror', (e) => errors.push(e.message));
    const base = 'https://admin.test';
    await p.route('**/*', (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname;
      if (path === '/api/admin/billing-keys' && req.method() === 'POST') {
        const body = req.postDataJSON();
        const settings = data['billing-keys'];
        const row = settings.providers.find(r => r.id === 'mistral');
        assert.equal(body.id, row.id);
        if (body.action === 'test') return route.fulfill({ json: { ok: true } });
        assert.equal(body.revision, row.revision);
        if (body.action === 'save') assert.equal(body.key, 'fixture-only');
        else assert.deepEqual(body, { id: 'mistral', action: 'remove', revision: 'updated' });
        row.saved = body.action === 'save';
        row.revision = row.saved ? 'updated' : 'removed';
        return route.fulfill({ json: settings });
      }
      if (req.method() !== 'GET') errors.push('Unexpected write ' + path);
      if (path === '/admin')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!DOCTYPE html><html class="h-full"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><body class="font-sans h-full"><div id="root"></div><script src="/app.js"></script></body></html>',
        });
      if (path === '/style.css') return route.fulfill({ contentType: 'text/css', body: css });
      if (path === '/app.js') return route.fulfill({ contentType: 'application/javascript', body: js });
      return route.fulfill({ json: data[path.replace(/^\/api\/(admin\/)?/, '')] || {} });
    });
    const size = (width) => p.setViewportSize({ width, height: width < 768 ? 844 : 920 });
    const settle = () =>
      p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    // Wait for layout and focus transitions before comparing system preferences.
    const finishTransitions = async () => {
      await settle();
      await p.evaluate(() =>
        Promise.all(
          document
            .getAnimations()
            .filter((animation) => animation instanceof CSSTransition)
            .map((animation) => animation.finished.catch(() => {})),
        ),
      );
    };
    const drawer = p.getByRole('dialog', { name: 'Admin Menu' });
    const open = async () => {
      await button(p, 'Open admin menu').tap();
      await drawer.waitFor();
    };
    await p.goto(base + '/admin');
    await open();
    const list = drawer.locator('nav button');
    const mainTabs = (await list.allTextContents()).filter((label) => label !== 'Settings');
    await button(drawer, 'Settings').tap();
    const settings = (await list.allTextContents()).filter(
      (label) => !mainTabs.includes(label) && label !== 'Settings',
    );
    assert.deepEqual([mainTabs.length, settings.length], [12, 20]);
    await p.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    assert.ok(await button(p, 'Open admin menu').evaluate((el) => el === document.activeElement));
    const main = p.locator('main');
    const validate = async (label, width) => {
      await settle();
      for (const problem of await p.evaluate(inspectPane)) errors.push(label + ' @' + width + ': ' + problem);
    };
    const snap = async (name) => {
      if (screenshots) await p.screenshot({ path: screenshots + '/' + name + '.png', animations: 'disabled' });
    };
    const screens = [];
    for (const label of [...mainTabs, ...settings]) {
      await size(390);
      await open();
      await button(drawer, label).tap();
      await drawer.waitFor({ state: 'hidden' });
      assert.equal(await p.locator('header h1:visible').innerText(), label);
      const params = new URL(p.url()).searchParams;
      const id = params.get('section') || params.get('tab');
      assert.ok(id && !screens.some((s) => s.id === id), label);
      await p.waitForFunction(() => document.querySelector('main')?.innerText.trim().length > 12);
      await settle();
      const title = (await main.innerText()).split('\n')[0];
      screens.push({ id, label, title, url: p.url() });
      for (const width of widths) {
        await size(width);
        await validate(label, width);
        if ([320, 390, 1280].includes(width)) await snap(id + '-' + width);
      }
      await size(390);
      if (id === 'api-keys') {
        const group = main.getByRole('group', { name: 'Mistral billing' });
        await button(group, 'Add key').tap();
        const field = group.getByLabel('Mistral billing key');
        assert.equal(await field.getAttribute('type'), 'password');
        await field.fill('fixture-only');
        for (const width of widths) {
          await size(width);
          await validate('Admin key entry', width);
          if ([320, 390, 1280].includes(width)) await snap('billing-keys-' + width);
        }
        await size(390);
        await button(group, 'Test only').tap();
        await group.getByText('Reporting access verified.').waitFor();
        await button(group, 'Verify and save').tap();
        await group.getByText('Saved in app').waitFor();
        await button(group, 'Replace').tap();
        assert.equal(await field.inputValue(), '');
        await button(group, 'Cancel').tap();
        p.once('dialog', d => d.accept());
        await button(group, 'Remove').tap();
        await group.getByText('Not configured').waitFor();
      }
      if (id === 'usage') {
        await button(main, 'Cost').tap();
        await main.getByText('24 of 24 calls priced').waitFor();
        for (const width of widths) {
          await size(width);
          await validate('Usage costs', width);
          if ([320, 390, 1280].includes(width)) await snap('usage-cost-' + width);
        }
        await size(390);
      }
      const variants = {
        users: ['Superuser Settings', 'Credentials Authentication'],
        prompts: ['Category Prompts'],
        documents: ['Acronyms'],
        agents: ['Agent Bots', 'Swarm Control'],
        tokens: ['Summarization', 'Token Limits'],
        speech: ['Text-to-Speech'],
        browser: ['Platform policy and limits'],
        tools: ['Tool Call Limits'],
        'artifact-review': ['Design Library'],
        usage: ['Providers'],
      };
      for (const section of variants[id] || []) {
        await main
          .locator('button, summary')
          .filter({ hasText: new RegExp('^' + section) })
          .first()
          .tap();
      }
      await settle();
      if (id === 'usage') {
        await main.getByText('How to configure billing access').tap();
        await main.getByText('Usage by model (1)').tap();
        for (const width of widths) {
          await size(width);
          await validate('Provider reports', width);
          const text = await main.innerText();
          for (const value of ['14,530', 'Input 12,000', '$12.35', '39.50 CNY', 'OPENAI_ADMIN_API_KEY', 'ANTHROPIC_ADMIN_API_KEY', 'MISTRAL_ADMIN_API_KEY', '73 provider API calls', 'AI Studio']) {
            assert.ok(text.includes(value), value + ' missing at ' + width);
          }
          if ([320, 390, 1280].includes(width)) await snap('usage-providers-' + width);
        }
        await size(390);
        const refresh = p.waitForRequest(r => r.url().endsWith('/provider-balances?nocache=1'));
        await button(main, 'Refresh').tap();
        await refresh;
        await main.getByText('Usage by model (1)').waitFor();
      }
      // Chromium can reapply the last touch position when media changes,
      // even after a mouse move. End on the non-interactive mobile title.
      await p.locator('header h1:visible').tap();
      const palette = () =>
        main.evaluate((m) =>
          [...m.querySelectorAll('*')]
            .filter((e) => e.clientWidth && e.clientHeight)
            .map((e) => {
              const c = getComputedStyle(e);
              return [c.color, c.backgroundColor, c.borderColor].join('/');
            }),
        );
      await finishTransitions();
      const light = await palette();
      await p.emulateMedia({ colorScheme: 'dark' });
      await finishTransitions();
      const dark = await palette();
      const changed = light.findIndex((value, index) => dark[index] !== value);
      if (changed >= 0 || dark.length !== light.length) {
        errors.push(label + ' changed colors ' + light[changed] + ' to ' + dark[changed]);
      }
      if (id === 'agents') {
        const heading = main.getByRole('heading', { name: 'Agent Bots', exact: true }).last();
        assert.notEqual(await heading.evaluate((e) => getComputedStyle(e).color), 'rgb(255, 255, 255)');
        await snap('agents-dark');
      }
      await p.emulateMedia({ colorScheme: 'light' });
      if (variants[id]) {
        await size(320);
        await validate(label + ' expanded', 320);
        await size(390);
      }
      if (id === 'categories' || id === 'skills') {
        await size(320);
        await button(main, 'Export').tap();
        const option = button(main, 'Export as Markdown').last();
        await option.waitFor();
        const box = await option.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= 320, label + ' export menu');
        await main.locator('h2').first().tap();
      }
      const dialogs = {
        categories: 'Add Category',
        documents: 'Upload Document',
        users: 'Add User',
        mcp: 'Edit server',
        skills: 'Add Skill',
        workspaces: 'New Workspace',
        'slash-commands': 'Edit',
      };
      if (dialogs[id]) {
        await button(main, dialogs[id]).first().tap();
        await main.getByRole('dialog').first().waitFor();
        await size(320);
        await validate(label + ' dialog', 320);
        await p.keyboard.press('Escape');
        await main.getByRole('dialog').first().waitFor({ state: 'hidden' });
      }
      if (id === 'routes') {
        const route = main.getByLabel('Enable route 2');
        const initial = await route.isChecked();
        await route.locator('..').tap();
        assert.notEqual(await route.isChecked(), initial);
        await route.locator('..').tap();
      }
      if (id === 'documents') {
        await main.getByLabel('Select all', { exact: true }).check();
        await button(main, 'Download').first().waitFor();
        await validate('Documents bulk actions', 320);
        await main.getByLabel('Select all', { exact: true }).uncheck();
      }
      console.log('Checked', label);
    }
    await size(390);
    await open();
    await size(1280);
    await drawer.waitFor({ state: 'hidden' });
    const sidebar = p.locator('nav:visible');
    await button(p, 'Expand menu').click();
    if (!(await button(sidebar, 'Branding').count())) await button(sidebar, 'Settings').click();
    for (const { label, title, url } of screens) {
      await button(sidebar, label).click();
      await p.waitForURL(url);
      await main.getByText(title, { exact: true }).first().waitFor();
      await validate(label + ' with sidebar', 1280);
      await size(768);
      await validate(label + ' with sidebar', 768);
      await size(1280);
    }
    await button(p, 'Collapse menu').click();
    await button(p, 'Expand menu').waitFor();
    assert.deepEqual(errors, []);
    console.log('Passed', screens.length, 'mobile and desktop destinations at', widths.length, 'widths');
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
