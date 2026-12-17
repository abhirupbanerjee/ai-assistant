import { createHash } from 'node:crypto';
import type { Browser } from 'playwright';

export function renderAllowed(url: URL) {
  return (process.env.CHAMP_RENDER_HOSTS || '')
    .toLowerCase()
    .split(/[,\s]+/)
    .includes(url.hostname);
}

type Resource = 'script' | 'stylesheet' | 'data';
type FetchResource = (url: URL, kind: Resource) => Promise<{ body: string; contentType: string } | undefined>;

// Chromium stays offline. Only the worker's anonymous, DNS-pinned GET can
// satisfy a same-origin request. No browser headers, cookies or redirects.
export async function renderPublic(
  browser: Browser,
  url: URL,
  html: string,
  term: string,
  fetchResource: FetchResource,
) {
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block', acceptDownloads: false });
  try {
    await context.routeWebSocket('**/*', (socket) => socket.close());
    const page = await context.newPage();
    context.on('page', (popup) => {
      if (popup !== page) void popup.close().catch(() => {});
    });
    const denied = { status: 'failed', reason: 'content' } as const;
    let initial = true,
      requests = 0,
      bytes = 0,
      incomplete = false;
    const csp =
      "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'";
    await context.route('**/*', async (route) => {
      const req = route.request();
      try {
        const target = new URL(req.url());
        const type = req.resourceType();
        const required = ['script', 'stylesheet', 'xhr', 'fetch'].includes(type);
        if (
          req.method() !== 'GET' ||
          target.origin !== url.origin ||
          target.username ||
          target.password ||
          target.href.length > 1024 ||
          req.frame() !== page.mainFrame()
        ) {
          if (required || req.isNavigationRequest()) incomplete = true;
          return await route.abort();
        }
        if (initial && req.isNavigationRequest() && target.href === url.href) {
          initial = false;
          return await route.fulfill({
            contentType: 'text/html; charset=utf-8',
            headers: { 'content-security-policy': csp },
            body: html,
          });
        }
        if (req.isNavigationRequest()) {
          incomplete = true;
          return await route.abort();
        }
        if (!required) return await route.abort();
        if (++requests > 12 || target.search || target.hash) {
          incomplete = true;
          return await route.abort();
        }
        const asset = await fetchResource(target, type === 'script' || type === 'stylesheet' ? type : 'data');
        if (!asset || (bytes += Buffer.byteLength(asset.body)) > 4_000_000) {
          incomplete = true;
          return await route.abort();
        }
        await route.fulfill({ contentType: asset.contentType, body: asset.body });
      } catch {
        incomplete = true;
        await route.abort().catch(() => {});
      }
    });
    page.on('pageerror', () => {
      incomplete = true;
    });
    page.on('requestfailed', (r) => {
      if (['script', 'xhr', 'fetch'].includes(r.resourceType())) incomplete = true;
    });
    await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 8000 });
    await page.waitForLoadState('networkidle', { timeout: 5000 });
    if (page.url() !== url.href || initial || incomplete) return denied;
    if (await page.locator('input[type=password],input[autocomplete=one-time-code]').count())
      return { status: 'waiting', reason: 'login' } as const;
    // Playwright's isolated world reads text without invoking site-defined helpers.
    const text = (await page.locator('body').innerText({ timeout: 1000 }))
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100000);
    if (!text || /^(loading|working|please wait)[.…\s]*$/i.test(text)) return denied;
    const title = (await page.title()).slice(0, 180);
    const first = page.locator('h1').first();
    const heading = ((await first.count()) ? await first.innerText({ timeout: 1000 }) : '').slice(0, 180);
    const index = term ? text.toLowerCase().indexOf(term.toLowerCase()) : 0;
    const excerpt = index < 0 ? '' : text.slice(Math.max(0, index - 90), Math.max(0, index - 90) + 400);
    if (page.url() !== url.href || incomplete) return denied;
    return {
      status: 'ok',
      title,
      heading,
      excerpt,
      renderedDigest: createHash('sha256')
        .update(term ? excerpt : text)
        .digest('hex'),
    } as const;
  } finally {
    await context.close();
  }
}
