// Run after test-document-diagrams.cjs with the output directory as argv[2].
// Exercise the real PDF.js deck viewer using the PDF from the exported PPTX.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const run = require('./test-phone-chat.cjs');
const root = path.resolve(process.argv[2]);
const output = path.join(root, 'browser');
fs.mkdirSync(output, { recursive: true });

async function testDeck(name, total) {
  const rows = [];
  const pdf = fs.readFileSync(path.join(root, name + '.pdf'));
  await run(
    async ({ page, message, click, hasTouch }) => {
      const { width } = page.viewportSize();
      page.setDefaultTimeout(20000);
      await page.route('**/preview.pdf', (route) =>
        route.fulfill({ contentType: 'application/pdf', body: pdf }),
      );
      await message.fill('Show the diagram slides');
      await click('Send message');
      await page.waitForFunction(() => !!window.deck);
      await page.evaluate(() => {
        window.startSlide();
        window.endSlide();
        window.deck();
        window.done();
      });
      const file = page.locator('main').getByRole('button', { name: /^Team workshop/ });
      await file.click();
      if (width === 390) await click('Retry preview');
      for (let n = 1; n <= total; n++) {
        const slide = page.locator('canvas[aria-label="Slide ' + n + '"]');
        await slide.waitFor({ state: 'visible' });
        // The page number updates before the worker finishes painting.
        await page.waitForFunction(
          ([n, total]) => {
            const digits = (k) => String(k).padStart(2, '0');
            const text = document.querySelector('.artifact-pdf-text')?.textContent.replace(/\s/g, '');
            return text?.includes(digits(n) + '/' + digits(total));
          },
          [n, total],
        );
        const result = await slide.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const { data } = el.getContext('2d').getImageData(0, el.height * 0.29, el.width, el.height * 0.61);
          let ink = 0;
          for (let i = 0; i < data.length; i += 4) if (data[i + 3] && data[i] < 220) ink++;
          return {
            ink,
            width: r.width,
            height: r.height,
            fits:
              r.left >= -1 &&
              r.right <= innerWidth + 1 &&
              document.documentElement.scrollWidth <= innerWidth + 1,
          };
        });
        assert.ok(result.fits && result.width > 180 && result.ink > 60, JSON.stringify({ width, n, result }));
        rows.push({ viewport: width, slide: n, ...result });
        await slide.screenshot({ path: path.join(output, name + '-' + width + '-' + n + '.png') });
        if (n < total) {
          const next = page.getByRole('button', { name: 'Next slide', exact: true });
          if (hasTouch) await next.tap();
          else await next.click();
        }
      }
      console.log(name, width, total, 'slides checked');
    },
    {
      sizes: [
        [1280, 900, false],
        [390, 844, true],
        [320, 740, true],
        [768, 980, true],
      ],
    },
  );
  fs.writeFileSync(path.join(output, name + '.json'), JSON.stringify(rows, null, 2));
}

(async () => {
  await testDeck('diagrams', 21);
  await testDeck('native', 2);
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
