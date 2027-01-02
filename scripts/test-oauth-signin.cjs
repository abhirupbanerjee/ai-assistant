// Run with node scripts/test-oauth-signin.cjs and Playwright Chromium.
// Render the real page with controlled provider handoffs and no external accounts.
const assert = require('node:assert/strict');
const { build } = require('esbuild');
const { chromium } = require('playwright');

async function check() {
  const bundle = await build({
    stdin: {
      contents: `import { createRoot } from 'react-dom/client';
        import Page from './src/app/auth/signin/page';
        createRoot(document.getElementById('root')).render(<Page />);`,
      resolveDir: process.cwd(), loader: 'tsx',
    },
    plugins: [{
      name: 'auth-fixtures',
      setup(builder) {
        builder.onResolve({ filter: /^(next\/navigation|next-auth\/react)$/ },
          args => ({ path: args.path, namespace: 'fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents: `
            export const useSearchParams = () => new URLSearchParams(window.location.search);
            export const getProviders = async () => ({
              credentials: {id: 'credentials'},
              google: {id: 'google', name: 'Google'},
              microsoft: {id: 'azure-ad', name: 'Azure Active Directory'},
            });
            window.calls = [];
            export async function signIn(id, options) {
              window.calls.push([id, options.callbackUrl]);
              if (id === 'azure-ad') throw Error('offline');
              if (id === 'credentials') return {error: 'CredentialsSignin'};
            }`,
        }));
      },
    }],
    bundle: true, jsx: 'automatic', write: false, define: { 'process.env.NODE_ENV': '"production"' },
  });

  const browser = await chromium.launch({ executablePath: process.env.TEST_CHROMIUM_PATH });
  try {
    for (const width of [390, 1366]) {
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
      await page.goto('https://app.test/auth/signin?error=OAuthSessionExpired&callbackUrl=/projects');
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      const alert = page.getByRole('alert');
      assert.match(await alert.innerText(), /expired or was interrupted/);
      const microsoft = page.getByRole('button', { name: /Microsoft/ });
      await microsoft.waitFor();
      await page.evaluate(() => {
        const buttons = document.querySelectorAll('button');
        buttons[1].click();
        buttons[1].click();
        buttons[2].click();
        document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      await page.getByText('Opening Google').waitFor();
      assert.equal(await page.locator('button:disabled').count(), 3);
      assert.deepEqual(await page.evaluate(() => window.calls), [['google', '/projects']]);
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      await microsoft.click();
      await page.getByText(/Could not start sign-in/).waitFor();
      assert.equal(await page.locator('button:disabled').count(), 0);
      await page.fill('#email', 'test@example.invalid');
      await page.fill('#password', 'fixture');
      await page.getByRole('button', { name: /Email/ }).click();
      await page.getByText(/Invalid email or password/).waitFor();
      assert.deepEqual(await page.evaluate(() => window.calls.map(([id]) => id)), ['google', 'azure-ad', 'credentials']);
      assert.deepEqual(errors, []);
      console.log('PASS', width, 'retry, duplicate prevention, Back, rejected start, credentials');
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
