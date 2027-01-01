// Run with node scripts/test-image-chat.cjs. Uses isolated chat, download and account fixtures.
const assert = require('node:assert/strict');
const sharp = require('sharp');
const run = require('./test-phone-chat.cjs');
const svg =
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900" width="1600" height="900">
<rect width="1600" height="900" fill="#f2f7fb"/>
<g font-family="sans-serif" fill="#173551">
<text x="90" y="148" font-weight="bold" font-size="76">How a request reaches your data</text>
<text x="92" y="229" font-size="42" fill="#426282">Application architecture</text>
<path stroke="#168673" stroke-width="12" d="M410 500H1150"/>
<path fill="#168673" d="M565 470l48 30-48 30zM1065 470l48 30-48 30z"/>
${['Browser', 'API', 'Database']
  .map(
    (name, i) => `<g transform="translate(${90 + 500 * i} 340)">
<rect width="420" height="320" rx="25" fill="${i === 1 ? '#106d60' : '#fff'}" stroke="#bed7de" stroke-width="3"/>
<text x="210" y="185" text-anchor="middle" font-size="60" font-weight="bold" fill="${i === 1 ? 'white' : '#173551'}">${name}</text></g>`,
  )
  .join('')}
<text x="90" y="808" font-size="43" fill="#426282">The API checks permissions before reading records.</text>
</g></svg>`);
const sizes = [
  [390, 844, true],
  [320, 568, true],
  [360, 740, true],
  [430, 932, true],
  [767, 850, true],
  [1280, 850, false],
];
// Browser downloads can bypass page routing. Serve only the sample file on loopback.
const files = new Map();
const server = require('node:http').createServer((req, res) => {
  const file = files.get(req.url);
  if (!file) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, file.headers);
  res.end(file.body);
});
server.listen(0, '127.0.0.1', () => {
  const origin = 'http://127.0.0.1:' + server.address().port;
  run(
    async ({ page, message, click, hasTouch }) => {
      const { width } = page.viewportSize();
      const png = width === 360;
      const format = png ? 'png' : 'svg';
      const body = png ? await sharp(svg).png().toBuffer() : svg;
      const url = '/api/documents/' + width + '/download';
      const two = width === 320;
      const thumb = await sharp(svg).resize(400).webp().toBuffer();
      await page.route('**/api/connectors/accounts', (route) =>
        route.fulfill({
          json: {
            google: { connected: two },
            microsoft: { connected: two },
          },
        }),
      );
      files.set(url, {
        body,
        headers: {
          'Content-Type': png ? 'image/png' : 'image/svg+xml',
          'Content-Disposition': 'attachment; filename="diagram.' + format + '"',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        },
      });
      const exports = new Map([
        ['png', png ? body : await sharp(body).png().toBuffer()],
        ['jpg', await sharp(body).flatten({ background: '#fff' }).jpeg().toBuffer()],
      ]);
      if (!png) exports.set('svg', body);
      for (const [key, bytes] of exports) {
        files.set(url + '?format=' + key, {
          body: bytes,
          headers: {
            'Content-Type': key === 'svg' ? 'image/svg+xml' : key === 'jpg' ? 'image/jpeg' : 'image/png',
            'Content-Disposition': 'attachment; filename="diagram.' + key + '"',
          },
        });
      }
      files.set(url + '?thumbnail=true', { body: thumb, headers: { 'Content-Type': 'image/webp' } });
      await page.route('**/api/documents/*/download*', (route) => route.continue());
      await message.fill('Show me how a request reaches the database.');
      await click('Send message');
      await page.waitForFunction(() => window.turns.length === 1);
      await page.evaluate(
        (image) => {
          window.streamEvent({ type: 'artifact', subtype: 'image', data: image });
          window.done();
        },
        {
          id: 'diagram',
          url,
          thumbnailUrl: url + '?thumbnail=true',
          format,
          provider: 'gemini',
          model: two ? 'long'.repeat(28) : 'gemini-nano-banana-3',
          reviewStatus: png ? 'Draft' : 'Verified',
          width: 1600,
          height: 900,
          alt: 'Generated infographic: How a request reaches your data',
          expiresAt: null,
        },
      );
      const preview = page.locator('main img[alt^="Generated infographic"]').first();
      await preview.waitFor();
      await preview.evaluate((img) => img.decode());
      await page.getByRole('button', { name: 'Open in canvas' }).waitFor();
      assert.equal(
        await preview.evaluate((img) => img.currentSrc),
        origin + (png ? url + '?thumbnail=true' : url),
      );
      const card = page
        .locator('main button[aria-expanded]')
        .filter({ hasText: 'How a request reaches your data' })
        .first()
        .locator('..');
      await card.evaluate((c) => c.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const metrics = await card.evaluate((c) => [
        c.clientWidth,
        c.scrollWidth,
        c.querySelector('img').width,
      ]);
      console.log(width, metrics);
      if (process.env.WORKSPACE_PREVIEWS)
        await page.screenshot({ path: process.env.WORKSPACE_PREVIEWS + '/image-' + width + '.png' });
      assert.equal(metrics[0], metrics[1]);
      assert.equal(metrics[0], metrics[2]);
      await card.getByText(png ? 'Draft' : 'Verified', { exact: true }).waitFor();
      assert.ok((await card.innerText()).includes(png ? 'PNG' : 'Editable SVG'));
      assert.equal(await card.getByText('1600×900', { exact: false }).count(), 1);
      if (two)
        for (const tooltip of ['Save to Google Drive', 'Save to OneDrive'])
          await card.getByTitle(tooltip).waitFor();
      const bounds = await card.boundingBox();
      for (const action of await card.locator('button:visible,a:visible').all()) {
        const box = await action.boundingBox();
        assert.ok(
          box && box.x >= bounds.x && box.x + box.width <= bounds.x + bounds.width && box.height >= 44,
        );
      }
      if (hasTouch) await preview.tap();
      else await click('Enlarge');
      const dialog = page.getByRole('dialog', { name: 'Full size image' });
      await dialog.waitFor();
      const original = dialog.locator('img');
      await original.evaluate((img) => img.decode());
      await page.waitForFunction(() => document.querySelector('dialog img')?.style.width);
      assert.equal(await original.getAttribute('src'), url);
      if (process.env.WORKSPACE_PREVIEWS)
        await page.screenshot({ path: process.env.WORKSPACE_PREVIEWS + '/zoom-' + width + '.png' });
      const chooser = page.getByRole('dialog', { name: 'Download image' });
      async function options(scope) {
        await scope.getByRole('button', { name: 'Download image' }).click();
        await chooser.waitFor();
        assert.equal(await chooser.getByRole('link').count(), exports.size);
        for (const key of exports.keys()) {
          const link = chooser.getByRole('link', { name: 'Download ' + key.toUpperCase() });
          assert.equal(await link.getAttribute('href'), url + '?format=' + key);
          const box = await link.boundingBox();
          assert.ok(box.x >= 0 && box.x + box.width <= width && box.height >= 44);
        }
      }
      await options(dialog);
      await chooser.getByRole('button', { name: 'Close download options' }).click();
      await dialog.waitFor();
      const fit = await original.boundingBox();
      await click('Zoom in');
      await click('Zoom in');
      await dialog.getByText('200%', { exact: true }).waitFor();
      await page.waitForFunction(
        (w) => document.querySelector('dialog img').clientWidth > w,
        fit.width * 1.9,
      );
      assert.ok((await original.boundingBox()).width > fit.width * 1.9);
      if (width === 390) {
        for (let i = 0; i < 5; i++) await click('Zoom in');
        const edges = await original.evaluate((img) => {
          const box = img.parentElement;
          box.scrollTo(0, 0);
          const start = img.getBoundingClientRect(),
            viewport = box.getBoundingClientRect();
          box.scrollTo(box.scrollWidth, box.scrollHeight);
          const end = img.getBoundingClientRect();
          return [
            start.x - viewport.x,
            start.y - viewport.y,
            end.right - viewport.right,
            end.bottom - viewport.bottom,
          ];
        });
        assert.ok(
          edges.every((n) => Math.abs(n) < 1),
          JSON.stringify(edges),
        );
        if (process.env.WORKSPACE_PREVIEWS)
          await page.screenshot({ path: process.env.WORKSPACE_PREVIEWS + '/detail.png' });
      }
      await click('Fit');
      await page.waitForFunction(
        (w) => Math.abs(document.querySelector('dialog img').clientWidth - w) < 1,
        fit.width,
      );
      await click('Close image');
      await dialog.waitFor({ state: 'hidden' });
      for (const [key, bytes] of exports) {
        await options(card);
        if (key === 'png' && process.env.WORKSPACE_PREVIEWS)
          await page.screenshot({ path: process.env.WORKSPACE_PREVIEWS + '/download-' + width + '.png' });
        const download = page.waitForEvent('download');
        await chooser.getByRole('link', { name: 'Download ' + key.toUpperCase() }).click();
        const saved = await download;
        assert.equal(await saved.failure(), null);
        assert.equal(saved.suggestedFilename(), 'diagram.' + key);
        assert.ok(
          require('node:fs')
            .readFileSync(await saved.path())
            .equals(bytes),
        );
      }
      await click('Open in canvas');
      await page.getByRole('button', { name: 'Zoom in' }).waitFor();
      await click('Zoom in');
      await options(page.getByRole('button', { name: 'Back to artifacts' }).locator('..').locator('..'));
      await chooser.getByRole('button', { name: 'Close download options' }).click();
      await click('Back to artifacts');
    },
    { sizes, origin, initialText: 'The requested output is ready.' },
  )
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => server.close());
});
