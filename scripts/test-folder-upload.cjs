// Run with node scripts/test-folder-upload.cjs after installing Playwright Chromium.
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, rm, writeFile } = require('node:fs/promises');
const { buffer } = require('node:stream/consumers');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { build } = require('esbuild');
const { chromium } = require('playwright');

test('document managers preserve nested folder paths in multipart uploads', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'document-upload-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, 'Project notes');
  await mkdir(join(folder, 'Q1'), { recursive: true });
  await writeFile(join(folder, 'notes.txt'), 'Overview');
  await writeFile(join(folder, 'Q1', 'notes.txt'), 'Quarterly');
  await writeFile(join(folder, 'ignored.bin'), 'Unsupported');

  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client';
        import { ToastProvider } from './src/contexts/ToastContext';
        import Admin from './src/components/admin/documents/DocumentsManagement';
        import Superuser from './src/components/superuser/DocumentsManagement';
        const categories = [{ categoryId: 7, categoryName: 'Reports' }];
        const view = location.pathname === '/admin'
          ? <Admin />
          : <Superuser documents={[]} assignedCategories={categories}
              loadData={async () => {}} setError={() => {}} />;
        createRoot(document.getElementById('root')).render(<ToastProvider>{view}</ToastProvider>);`,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const role of ['admin', 'superuser']) {
    await t.test(role, { timeout: 30000 }, async (t) => {
      const page = await browser.newPage();
      t.after(() => page.close());
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      // Playwright request snapshots omit file bytes. Read the actual multipart body over loopback.
      let received;
      const server = createServer(async (req, res) => {
        if (req.url === '/' + role) {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          return res.end('<div id="root"></div>');
        }
        if (req.method === 'POST' && req.url === '/api/' + role + '/documents/folder') {
          received = new Response(await buffer(req), { headers: { 'content-type': req.headers['content-type'] } });
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          documents: [], folders: [], categories: [{ id: 7, name: 'Reports' }],
          acronyms: [], summaries: [], summary: { synced: 2, failed: 0 },
        }));
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      t.after(() => { server.close(); });
      await page.goto('http://127.0.0.1:' + server.address().port + '/' + role);
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      const button = (name) => page.getByRole('button', { name, exact: true });
      await button('Upload Document').click();
      await button('Folder').click();
      const selector = page.locator('input[type=file][webkitdirectory]');
      assert.equal(await selector.evaluate((input) => input.webkitdirectory), true);
      await selector.setInputFiles(folder);
      await page.getByText('2 supported files found').waitFor();
      await page.locator('select').filter({ has: page.locator('option', {
        hasText: role === 'admin' ? 'Add category...' : 'Select category...',
      }) }).selectOption('7');
      await Promise.all([
        page.waitForResponse('**/api/' + role + '/documents/folder'),
        button('Upload').click(),
      ]);
      const form = await received.formData();
      assert.equal(form.get('folderName'), 'Project notes');
      assert.equal(form.get(role === 'admin' ? 'categoryIds' : 'categoryId'), role === 'admin' ? '[7]' : '7');
      const paths = form.getAll('paths');
      const files = form.getAll('files');
      assert.equal(files.length, 2);
      assert.equal(paths.length, files.length);
      assert.deepEqual(Object.fromEntries(await Promise.all(files.map(async (file, i) =>
        [paths[i], await file.text()]))), {
        'Project notes/notes.txt': 'Overview',
        'Project notes/Q1/notes.txt': 'Quarterly',
      });
      assert.deepEqual(errors, []);
    });
  }
});
