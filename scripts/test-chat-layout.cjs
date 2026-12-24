// Browser regression for the real chat, splitters and PDF.js viewer. All network responses are local.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { build } = require('esbuild');
const { chromium } = require('playwright');
const PDFDocument = require('pdfkit');
const postcss = require('postcss');
const tailwind = require('tailwindcss');

async function slidePreview() {
  const pdf = new PDFDocument({ size: [800, 450], margin: 0 });
  const bytes = [];
  pdf.on('data', (chunk) => bytes.push(chunk));
  const finished = new Promise((resolve) => pdf.on('end', () => resolve(Buffer.concat(bytes))));
  for (const [i, title] of ['Team workshop', 'Practice in pairs'].entries()) {
    if (i) pdf.addPage();
    pdf.rect(0, 0, 800, 450).fill('#133447');
    pdf
      .fillColor('#6fdfcf')
      .font('Helvetica-Bold')
      .fontSize(18)
      .text('WORKSHOP   /   0' + (i + 1), 48, 52);
    pdf.fillColor('white').fontSize(56).text(title, 48, 165);
    pdf
      .font('Helvetica')
      .fontSize(24)
      .text(i ? 'Switch roles after ten minutes.' : 'A 45-minute session for the whole team', 48, 250);
  }
  pdf.end();
  return finished;
}

async function run() {
  const fixtures = {
    'next/navigation':
      'const router={};export const useRouter=()=>router, usePathname=()=>location.pathname, useSearchParams=()=>new URLSearchParams(location.search);',
    'next-auth/react':
      'export const useSession=()=>({status:"authenticated",data:{user:{email:"tester@example.test",name:"Test user",role:"admin"}}}),signOut=()=>{};',
    'next/link': 'export default function Link(props){return <a {...props}/>}',
    'next/dynamic':
      'import {lazy} from "react";export default loader=>lazy(async()=>{const m=await loader();return m.default?m:{default:m}});',
  };
  const [bundle, css, pdf] = await Promise.all([
    build({
      stdin: {
        loader: 'tsx',
        resolveDir: process.cwd(),
        contents: `
      import {createRoot} from 'react-dom/client';
      import {ToastProvider} from './src/contexts/ToastContext';
      import Shell from './src/components/layout/WorkspaceShell';
      createRoot(document.body).render(<ToastProvider><Shell scope="fixture" email="tester@example.test"
        brand="ABAI" icon="ai-neural" organization="Default" /></ToastProvider>);`,
      },
      plugins: [
        {
          name: 'routing',
          setup(b) {
            b.onResolve({ filter: /^(?:next\/(?:navigation|link|dynamic)|next-auth\/react)$/ }, (a) => ({
              path: a.path,
              namespace: 'fixture',
            }));
            b.onLoad({ filter: /.*/, namespace: 'fixture' }, (a) => ({
              contents: fixtures[a.path],
              resolveDir: process.cwd(),
              loader: 'tsx',
            }));
          },
        },
      ],
      bundle: true,
      write: false,
      jsx: 'automatic',
      minify: true,
      define: { 'process.env.NEXT_PUBLIC_MOBILE_CHAT_V2': '"false"', 'process.env.NEXT_PUBLIC_DESKTOP_CHAT_V2': '"false"', 'process.env': '{}', 'process.env.NODE_ENV': '"production"' },
      loader: { '.css': 'empty' },
    }),
    postcss([tailwind('./tailwind.config.ts')]).process(readFileSync('src/app/globals.css', 'utf8'), {
      from: 'src/app/globals.css',
    }),
    slidePreview(),
  ]);
  const browser = await chromium.launch({ executablePath: process.env.TEST_CHROMIUM_PATH });
  try {
    for (const width of [880, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 666 }, hasTouch: true });
      const errors = [];
      page.on('pageerror', (e) => {
        errors.push(e.message);
        console.error(e.stack?.slice(0, 400));
      });
      page.setDefaultTimeout(15000);
      page.setDefaultNavigationTimeout(65000);
      page.on('console', (m) => {
        if (m.type() === 'error') console.log(m.text().slice(0, 220));
      });
      const thread = {
        id: 'one',
        title: 'Workshop agenda',
        categories: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const models = [{ id: 'local', displayName: 'Local', enabled: true, isDefault: true }];
      const common = { models: ['local'], maxTokens: 64000, version: '1.1' };
      const responses = {
        '/api/chat/agents': {
          options: [
            {
              ...common,
              kind: 'agent',
              id: 'tpl-researcher',
              name: 'Research Analyst',
              description: 'Compare sources',
              members: ['tpl-researcher'],
            },
            {
              ...common,
              kind: 'team',
              id: 'deep-research',
              name: 'Deep Research',
              description: 'Research Analyst → Fact Checker',
              members: ['tpl-researcher', 'tpl-fact-checker'],
            },
          ],
          rules: {},
        },
        '/api/chat/slash-commands': {
          commands: [
            { commandKey: 'slide', aliases: ['pptx'], description: 'Presentation', icon: 'Presentation' },
          ],
        },
        '/api/chat/languages': { languages: [{ code: 'en', name: 'English', nativeName: 'English' }] },
        '/api/auth/me': { role: 'user', membershipRole: 'org_admin' },
        '/api/branding': { botName: 'ABAI' },
        '/api/task-runs': { available: true, champ: true, dev: false, unread: 0 },
        '/api/user/subscriptions': { subscriptions: [] },
        '/api/models': { models },
        '/api/threads/one/model': {
          models,
          availableModels: models,
          effectiveModel: 'local',
          effectiveModelValid: true,
        },
        '/api/threads/one': { ...thread, messages: [], uploads: [] },
        '/api/threads/one/sources': {
          policy: { version: 1, mode: 'auto', webEnabled: true },
          revision: 0,
          providerBindings: {},
        },
        '/api/browser-sessions/desktop': { enabled: true, auto: true, cloud: true, desktop: true },
        '/api/connectors/accounts': { google: { connected: true } },
        '/api/connectors/sources': { bindings: [], providers: [] },
        '/api/threads/retention': { count: 0 },
      };
      const filename = 'workshop_team_agenda_and_facilitator_notes_v2.pptx';
      const comments = [];
      let previewRequests = 0;
      await page.route('**/*', (route) => {
        const req = route.request(),
          path = new URL(req.url()).pathname;
        if (req.resourceType() === 'document')
          return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>' });
        if (path === '/preview.pdf') {
          previewRequests++;
          return route.fulfill({ contentType: 'application/pdf', body: pdf });
        }
        if (path === '/pdfjs/pdf.worker.min.mjs')
          return route.fulfill({ contentType: 'text/javascript', path: 'public' + path });
        if (/^\/pdfjs\/standard_fonts\/[\w.-]+$/.test(path)) return route.fulfill({ path: 'public' + path });
        if (path === '/api/user/artifact-preview/output/1')
          return route.fulfill({
            json:
              req.method() === 'GET'
                ? { sourceVersion: 'v1', comments }
                : { converted: true, pdfUrl: 'https://workspace.test/preview.pdf', renderVersion: 'render1' },
          });
        if (path === '/api/user/artifact-preview/output/1/comments') {
          const data = req.postDataJSON();
          const comment = {
            ...data,
            commentId: 'c' + comments.length,
            artifactId: '1',
            artifactTitle: filename,
            persisted: true,
            kind: data.selectedText ? 'selection' : 'page',
          };
          comments.push(comment);
          return route.fulfill({ json: { comment } });
        }
        if (path === '/api/projects') return route.fulfill({ contentType: 'application/json', body: 'null' });
        if (path === '/api/threads')
          return route.fulfill({ json: req.method() === 'POST' ? thread : { threads: [thread], total: 1 } });
        return route.fulfill({ json: responses[path] || {} });
      });
      const open = async (path) => {
        await page.goto('https://workspace.test' + path);
        await page.addStyleTag({
          content: css.css + readFileSync('src/components/chat/viewers/pdf-preview.css', 'utf8'),
        });
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
      };
      const snap = async (name) => {
        if (process.env.WORKSPACE_PREVIEWS)
          await page.screenshot({ path: process.env.WORKSPACE_PREVIEWS + '/' + name + '-' + width + '.png' });
      };
      const click = (name) => page.getByRole('button', { name, exact: typeof name === 'string' }).click();
      await open('/chat');
      const message = page.getByRole('textbox', { name: 'Message', exact: true });
      await page.evaluate((filename) => {
        const fallback = window.fetch;
        window.turns = [];
        window.fetch = async (url, options) => {
          if (url !== '/api/chat/stream') return fallback(url, options);
          window.turns.push(JSON.parse(options.body));
          const stream = new ReadableStream({
            start(controller) {
              const send = (event) =>
                controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'));
              window.chunk = (text) => send({ type: 'chunk', content: text });
              window.deck = () =>
                send({
                  type: 'artifact',
                  subtype: 'document',
                  data: {
                    id: '1',
                    filename,
                    fileType: 'pptx',
                    fileSize: 12345,
                    fileSizeFormatted: '12 KB',
                    downloadUrl: '/download',
                    expiresAt: null,
                  },
                });
              window.done = () => {
                send({ type: 'done', messageId: 'a' + window.turns.length });
                controller.close();
              };
              options.signal.addEventListener('abort', () =>
                controller.error(new DOMException('Stopped', 'AbortError')),
              );
              send({ type: 'context_loaded', skills: [{ name: 'Writing' }], toolsAvailable: [] });
              send({ type: 'status', phase: 'generating' });
              window.chunk(
                '## Workshop agenda\n\nHere is a 45-minute plan for the team.\n\n**1. Opening discussion · 5 min**\n\nAsk everyone to name one thing they would like to learn. Use their answers to choose an example.\n\n**2. Practice in pairs · 20 min**\n\nGive each pair a short scenario. Have one person explain the problem and the other suggest a solution. Switch roles halfway through.\n\n**3. Group review · 15 min**\n\nInvite two pairs to share what they tried. Write down the questions the team still has.\n\n**4. Next steps · 5 min**\n\nChoose one change to try this week.',
              );
            },
          });
          return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
        };
      }, filename);
      await message.fill('@Analyst');
      await page
        .getByRole('group', { name: 'Agents and teams' })
        .getByText('Research Analyst', { exact: true })
        .click();
      await page.getByText('@ Agent · Research Analyst').waitFor();
      await page.getByText('Clear selection').click();
      const request = 'Draft a short agenda for our team workshop.';
      await message.fill(request + ' /slide @deep');
      await page
        .getByRole('group', { name: 'Agents and teams' })
        .getByText('Deep Research', { exact: true })
        .waitFor();
      await message.press('Enter');
      await page.getByText('@ Team · Deep Research').waitFor();
      await page.getByRole('button', { name: 'Remove command /slide' }).waitFor();
      assert.equal((await message.inputValue()).trim(), request + ' /slide');
      assert.equal(await page.evaluate(() => window.turns.length), 0);
      await page.getByText('Tools & sources', { exact: true }).click();
      const provider = page.getByRole('combobox', { name: /Interactive browser/i });
      for (const mode of ['off', 'desktop', 'auto', 'cloud']) {
        await provider.selectOption(mode);
        await page.getByText(/Web search · Tavily/).first().waitFor();
      }
      await page.getByText('Tools & sources', { exact: true }).click();
      await click('Chat settings');
      await page.getByText(/Tavily is the default/).waitFor();
      await click(/Web search \(Tavily\) enabled/);
      await page.getByText(/Turn on the globe/).waitFor();
      await click(/Enable Tavily web search/);
      await page.keyboard.press('Escape');
      await message.focus();
      assert.equal(await page.getByText('@ Team · Deep Research').count(), 1);
      const sendButton = page.getByRole('button', { name: 'Send message', exact: true });
      await page.waitForFunction(
        () => document.querySelector('button[aria-label="Send message"]')?.disabled === false,
      );
      if (width >= 768) await message.press('Enter');
      else await sendButton.click();
      await page.locator('.streaming-live').waitFor();
      const firstTurn = await page.evaluate(() => window.turns[0]);
      assert.deepEqual(firstTurn.specialist, { kind: 'team', id: 'deep-research', version: '1.1' });
      assert.deepEqual(firstTurn.toolHints, ['slide']);
      assert.equal(firstTurn.message, request);
      assert.equal(firstTurn.browserMode, 'cloud');
      assert.equal(firstTurn.webSearchEnabled, true);
      assert.equal(firstTurn.sourcePolicy.webEnabled, true);
      await page.getByText('Generating response...').waitFor();
      const measure = () =>
        page.evaluate(() => {
          const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect();
          const form = rect('main [data-state]') || rect('textarea[aria-label=Message]');
          const right = rect('[data-panel-id=artifacts-panel]');
          const collapse = rect('button[title="Collapse panel"]');
          return {
            left: rect('aside').width,
            center: rect('main').width,
            right: right?.width,
            read: rect('.scroll-container').height,
            footer: innerHeight - form.y,
            collapseOverhang: collapse && collapse.right - right.right,
            focus: document.activeElement.tagName,
          };
        });
      const move = async (locator, dx) => {
        const { x, y, width: w, height: h } = await locator.boundingBox();
        const cx = x + w / 2,
          cy = y + h / 2;
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        await page.mouse.move(cx + dx, cy, { steps: 6 });
        await page.mouse.up();
      };
      const resize = async (w, h = 666) => {
        await page.setViewportSize({ width: w, height: h });
        await page.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))),
            ),
        );
      };
      const metrics = await measure();
      console.log(width, 'stream', metrics);
      assert.ok(metrics.footer <= 84 && metrics.read > 350);
      await snap('stream');
      if (width >= 768) {
        assert.equal(metrics.focus, 'TEXTAREA');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+k');
        assert.equal((await measure()).focus, 'TEXTAREA');
      }
      const draft = 'Can you make it an hour?';
      await message.fill(draft);
      if (width >= 768) {
        await message.press('Enter');
        await message.press('Control+Enter');
        assert.equal(await message.inputValue(), draft);
      }
      await page.evaluate(() => window.chunk(' We can review it on Friday.'));
      assert.equal(await page.evaluate(() => window.turns.length), 1);
      await snap('draft');
      await click('Message options');
      await page.getByText('Tools & sources', { exact: true }).waitFor();
      await click('Message options');
      await page.getByText('Tools & sources', { exact: true }).waitFor({ state: 'hidden' });
      assert.equal(await message.inputValue(), draft);
      await page.evaluate(() => window.done());
      await sendButton.waitFor();
      assert.equal(await message.inputValue(), draft);
      await sendButton.click();
      await page.locator('.streaming-live').waitFor();
      assert.equal(await page.evaluate(() => window.turns[1].message), draft);
      assert.equal(await page.evaluate(() => window.turns[1].specialist), undefined);
      await message.fill('Keep this draft.');
      await click('Stop generation');
      await sendButton.waitFor();
      assert.equal(await message.inputValue(), 'Keep this draft.');
      await message.fill('');
      await message.blur();
      const left = page.getByRole('separator', { name: 'Resize navigation' });
      const right = page.getByRole('separator', { name: 'Resize artifacts' });
      if (width >= 768) {
        await move(right, -20);
        const expanded = await measure();
        console.log('expanded', expanded);
        assert.ok(expanded.right >= 216 && expanded.collapseOverhang <= 0);
        await move(left, 24);
        const larger = await measure();
        assert.equal(larger.left, metrics.left + 24);
        assert.equal(larger.right, expanded.right);
        await move(right, -36);
        const split = await measure();
        assert.equal(split.left, larger.left);
        assert.equal(split.right, larger.right + 36);
        await left.press('ArrowLeft');
        assert.equal((await measure()).left, larger.left - 12);
        await right.press('End');
        assert.equal((await measure()).center, 320);
        await right.press('Home');
        assert.equal((await measure()).right, 56);
        await right.press('ArrowLeft');
        assert.ok((await measure()).right >= 216);
        await page.getByTitle('Collapse panel').click();
        await left.dblclick();
        assert.equal((await measure()).left, metrics.left);
        await right.dblclick();
        await snap('split');
        await resize(768);
        assert.ok((await measure()).center >= 320 && (await measure()).collapseOverhang <= 0);
        await resize(390);
        await right.waitFor({ state: 'hidden' });
        assert.equal((await measure()).center, 390);
        await resize(width);
        await right.waitFor();
        await page.getByTitle('Collapse panel').click();
      } else {
        assert.equal(await left.count(), 0);
        assert.equal(await right.count(), 0);
        await resize(320);
        assert.equal((await measure()).center, 320);
        await resize(width);
      }
      await message.fill('Create the slides.');
      await sendButton.click();
      await page.locator('.streaming-live').waitFor();
      await page.evaluate(() => window.deck());
      // A narrow chat must fit both actions, even when the viewport is desktop-sized.
      const drive = page.getByTitle('Save to Google Drive');
      const openCard = page.getByRole('button', { name: 'Open in canvas' });
      await drive.waitFor();
      const checkCard = async () => {
        const card = page.locator('main .document-result');
        await card.scrollIntoViewIfNeeded();
        assert.ok(await card.evaluate((el) => {
          const bounds = el.getBoundingClientRect();
          const metadata = el.querySelector('h4').parentElement.getBoundingClientRect();
          const buttons = [...el.querySelectorAll('button')];
          return el.scrollWidth <= el.clientWidth && buttons.length >= 2 && buttons.every((button) => {
            const box = button.getBoundingClientRect();
            return box.left >= bounds.left && box.right <= bounds.right && box.bottom <= bounds.bottom &&
              (box.left >= metadata.right || box.top >= metadata.bottom) &&
              button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
          });
        }), 'Document actions must fit and be reachable without scrolling the card sideways');
      };
      if (width >= 768) {
        await resize(1280, 720);
        await right.press('End');
        assert.equal((await measure()).center, 320);
        await checkCard();
        await snap('narrow-card');
        await drive.click();
        await page.getByRole('button', { name: 'Save now' }).waitFor();
        await drive.click();
        await openCard.click();
        await page.getByLabel('PDF page number').waitFor();
        await click('Back to artifacts');
        await right.press('Home');
        await resize(width);
      } else {
        await resize(320, 720);
        await checkCard();
        await resize(width);
      }
      await openCard.click();
      const sheet = page.locator('.artifact-pdf-sheet');
      const fit = async () => {
        await page.locator('.artifact-pdf-text span').first().waitFor({ state: 'attached' });
        await page.waitForFunction(() => {
          const el = document.querySelector('.artifact-pdf-sheet'),
            host = el.parentElement;
          return host.scrollWidth <= host.clientWidth + 1 && el.offsetWidth >= host.clientWidth - 18;
        });
        return Math.round((await sheet.boundingBox()).width);
      };
      console.log('preview', width, await measure(), await fit());
      if (width >= 768) await checkCard();
      await snap('preview');
      assert.equal(await page.getByRole('region', { name: 'Artifact comments' }).count(), 0);
      await click('Next PDF page');
      await page.getByRole('button', { name: 'Comment on page 2' }).waitFor();
      await click('Zoom in');
      await page.waitForFunction(() => {
        const el = document.querySelector('.artifact-pdf-sheet');
        return el.offsetWidth > el.parentElement.clientWidth;
      });
      await click('Fit width');
      const natural = await fit();
      await click('Comment on page 2');
      const commentBox = page.getByPlaceholder('Add a comment…');
      await commentBox.fill('Leave five minutes for questions.');
      await click('Save');
      await commentBox.waitFor({ state: 'hidden' });
      assert.equal(comments[0].pageNumber, 2);
      assert.equal(comments[0].renderVersion, 'render1');
      if (width >= 768) {
        assert.equal(await fit(), natural);
        await snap('comments');
        await click('Hide navigation');
        await page.waitForFunction(() => document.querySelector('#artifacts-panel').clientWidth > 500);
        assert.ok((await fit()) > natural + 100);
        await click('Collapse comments');
        await snap('expanded-preview');
        await click(/Open comments/);
        await click('Show navigation');
        await page.waitForFunction(() => document.querySelector('#artifacts-panel').clientWidth < 400);
        await click('Collapse comments');
        await click('Add comment');
        await commentBox.press('Escape');
        await commentBox.waitFor({ state: 'hidden' });
        assert.equal(await page.getByLabel('PDF page number').inputValue(), '2');
        await fit();
        await page
          .locator('.artifact-pdf-text')
          .evaluate((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const selection = getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
          });
        await page.locator('.artifact-reader').getByRole('button', { name: 'Add comment' }).click();
        const selected = page.getByPlaceholder('Comment on selected text…');
        await selected.fill('Spell this out.');
        await click('Save');
        await selected.waitFor({ state: 'hidden' });
        assert.ok(comments[1].selectedText.length > 40);
        assert.equal(comments[1].pageNumber, 2);
        await click('Collapse comments');
        await click(/Open comments/);
        await resize(1720, 900);
        const wide = await fit();
        assert.ok(wide > (await measure()).right * 0.6);
        await snap('wide-comments');
        await resize(width);
        assert.equal(await fit(), natural);
      } else {
        await click(/Open comments/);
        await snap('comments');
      }
      // Switching between the document, comments and desktop must keep the actual slide.
      const loads = previewRequests;
      const checkSlide = async () => {
        await fit();
        assert.equal(await page.getByLabel('PDF page number').inputValue(), '2');
        await page.getByRole('button', { name: 'Comment on page 2' }).waitFor();
        await page.locator('.artifact-pdf-text').getByText('Practice in pairs').waitFor({ state: 'attached' });
        assert.equal(previewRequests, loads);
      };
      if (width >= 768) {
        await click('Collapse comments');
        await resize(768);
        await checkSlide();
        await resize(390, 844);
        await checkSlide();
        await click(/Open comments/);
      }
      await snap('mobile-comments');
      await click('Back to document');
      await checkSlide();
      await snap('return');
      await click(/Open comments/);
      await page.keyboard.press('Escape');
      await checkSlide();
      await click(/Open comments/);
      if (width >= 768) {
        await resize(width);
        await checkSlide();
      }
      await click(/Attach to chat/);
      await page.getByLabel('Remove artifact comment').first().waitFor();
      await page.evaluate(() => window.done());
      await sendButton.waitFor();
      await page.getByLabel('Remove artifact comment').first().waitFor();
      if (width >= 768) assert.equal((await measure()).right, 56);
      assert.equal(await page.getByLabel('Remove artifact comment').count(), comments.length);
      await snap('attached');
      if (width >= 768) {
        const remove = page.getByLabel('Remove artifact comment');
        assert.equal(await remove.count(), 2);
        for (const w of [390, 320]) {
          await resize(w, 844);
          const reachable = await remove.evaluateAll((buttons) => buttons.map((button) => {
            const box = button.getBoundingClientRect();
            const composer = button.closest('[data-state]').getBoundingClientRect();
            return box.left >= composer.left && box.right <= Math.min(innerWidth, composer.right) &&
              button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
          }));
          assert.deepEqual(reachable, [true, true], 'Both comment remove buttons must be visible at ' + w);
          await snap('attachments-' + w);
        }
        const label = page.getByTitle(comments[0].commentText, { exact: true });
        await label.tap();
        await page.locator('main [data-state]').getByText(filename, { exact: true }).and(page.locator('p')).waitFor();
        assert.equal(await label.getAttribute('aria-expanded'), 'true');
        await label.tap();
        await remove.first().tap();
        assert.equal(await remove.count(), 1);
        assert.equal(await label.count(), 0);
        await remove.first().tap();
        assert.equal(await remove.count(), 0);
        assert.equal(comments.length, 2, 'Removing attachments must leave the saved comments intact');
      }
      assert.deepEqual(errors, []);
      await page.close();
      console.log('Chat layout checks passed at', width);
    }
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
