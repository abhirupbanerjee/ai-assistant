import { chromium, type Browser, type Page, type Response } from 'playwright';
import { isAllowed } from './egress';

type Case = {scope:string;question:string};
type Job = { checks?: Case[]; reviewPage?: string; id: string; revision: string; run: string; origin: string; pages: string[];
  collections: string[]; preview: string; session?: string; prefix: '' | '__Host-' };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function requireCheck(ok: unknown): asserts ok { if (!ok) throw new Error('Smoke check failed'); }

function validate(input: Record<string, unknown>): Job {
  const job = input as Job;
  const url = new URL(job.origin);
  requireCheck([job.id, job.revision, job.run].every(s => typeof s === 'string' && uuid.test(s)) &&
    url.origin === job.origin && url.protocol === 'https:' && /^preview--[a-z0-9-]+\./.test(url.hostname) && isAllowed(url, [url.hostname]) &&
    (job.prefix === '' || job.prefix === '__Host-') && typeof job.preview === 'string' && /^[\w.-]{1,1024}$/.test(job.preview) &&
    (job.session === undefined || /^[a-f0-9]{64}$/.test(job.session)) &&
    Array.isArray(job.pages) && job.pages.length <= 20 && job.pages.includes('index.html') && job.pages.every(s => /^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.html$/.test(s)) &&
    Array.isArray(job.collections) && job.collections.length <= 20 && job.collections.every(s => /^[a-z][a-z0-9_]{0,39}$/.test(s)));
  if (job.reviewPage !== undefined) requireCheck(job.pages.includes(job.reviewPage));
  if (job.checks !== undefined) requireCheck(!job.reviewPage && Array.isArray(job.checks) && job.checks.length>0 && job.checks.length<=50 &&
    job.checks.every(c=>typeof c.scope==='string' && c.scope.length<=100 && typeof c.question==='string' && c.question.length<=300));
  return job;
}

function fileAt(path: string) {
  if (path.endsWith('/')) return path.slice(1) + 'index.html';
  return path.slice(1) + (path.includes('.') ? '' : '.html');
}
async function rendered(page: Page, response: Response | null, job: Job, file: string) {
  await page.waitForLoadState('networkidle', { timeout: 4000 });
  requireCheck(response && response.status() === 200 && response.headers()['content-type']?.startsWith('text/html') &&
    response.headers().etag === `"${job.id}:${job.revision}:${file}"` && response.url() === page.url() &&
    new URL(page.url()).origin === job.origin && fileAt(new URL(page.url()).pathname) === file);
  const main = page.locator('main, [role="main"]');
  requireCheck(await main.count() === 1 && await main.isVisible() && (await main.innerText()).trim());
}

/** Fixed read-only script, never exposed through the interactive sessions API. */
type Progress = (step: string, status: 'running' | 'passed' | 'skipped') => void;
export async function checkPages(page: Page, job: Job, report: Progress = () => {}) {
  report('document', 'running');
  await rendered(page, await page.goto(job.origin + '/'), job, 'index.html');
  report('document','passed');
  report('navigation', job.pages.length > 1 ? 'running' : 'skipped');
  if (job.pages.length > 1) {
    const links = page.locator('a[href]');
    let navigated = false;
    for (let i = 0, n = Math.min(80, await links.count()); i < n; i++) {
      const link = links.nth(i);
      const dest = new URL(await link.getAttribute('href') || '/', page.url());
      const file = fileAt(dest.pathname);
      if (dest.origin !== job.origin || dest.search || file === 'index.html' || !job.pages.includes(file) || !await link.isVisible()) continue;
      const [response] = await Promise.all([page.waitForNavigation(), link.click()]);
      await rendered(page, response, job, file);
      navigated = true;
      break;
    }
    requireCheck(navigated);
    report('navigation','passed');
  }
  // Browser navigation (not page-provided fetch/evaluate), with real cookies,
  // egress checks and response bodies from the network, not generated scripts.
  for (const name of [null, ...job.collections]) {
    if (name === null) report('session','running');
    else if (name === job.collections[0]) report('collections','running');
    const url = job.origin + (name === null ? '/__site/me' : '/__site/data/' + name);
    const response = await page.goto(url);
    requireCheck(response && response.url() === url && response.status() === 200 && response.headers()['content-type']?.startsWith('application/json'));
    const json = await response.json();
    requireCheck(name === null ? json.authenticated === true && json.preview === true : Array.isArray(json.records) && json.records.every((r: {id?: unknown; data?: unknown}) => typeof r?.id === 'string' && r.data && typeof r.data === 'object' && !Array.isArray(r.data)));
    if (name === null) report('session','passed');
  }
  report('collections',job.collections.length ? 'passed' : 'skipped');
}

// Advisory only. Never interpret a screenshot or page-provided measurement
// as release evidence. Keep paths, DOM content and link targets out of reports.
export async function reviewViewports(page: Page, job: Job, file: string) {
  const views = [];
  for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    const target = job.origin + '/' + file;
    await rendered(page, await page.goto(target), job, file);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    const links = page.locator('a[href]');
    const count = await links.count();
    let brokenLinks = 0;
    for (let i = 0; i < Math.min(count, 100); i++) {
      try {
        const url = new URL(await links.nth(i).getAttribute('href') || '', target);
        if (url.origin === job.origin && !job.pages.includes(fileAt(url.pathname)) &&
            (url.pathname.endsWith('.html') || !/\.[a-z0-9]+$/i.test(url.pathname))) brokenLinks++;
      } catch { brokenLinks++; }
    }
    const image = await page.screenshot({ type: 'jpeg', quality: 70, animations: 'disabled',
      mask: [page.locator('input, textarea, select, iframe, [contenteditable]')] });
    requireCheck(image.length <= 750000 && page.url() === target);
    views.push({ width, height, overflow: overflow === true, brokenLinks, truncated: count > 100, jpeg: image.toString('base64') });
  }
  return views;
}

// Only for the fixed preview script. Never add the Sites domain to interactive
// browsing or public reads. The trusted base comes from the worker environment.
export function previewAllowed(origin: URL, allowlist: string[], baseUrl?: string) {
  if (!baseUrl) return isAllowed(origin, allowlist);
  try {
    const base = new URL(baseUrl);
    if (base.protocol !== 'https:' || base.pathname !== '/' || base.username || base.password ||
        base.search || base.hash || origin.protocol !== 'https:' || origin.port !== base.port ||
        !isAllowed(base, [base.hostname]) || !isAllowed(origin, [origin.hostname])) return false;
    const [label, ...domain] = origin.hostname.split('.');
    return domain.join('.') === base.hostname && /^preview--[a-z][a-z0-9-]{1,38}[a-z0-9]$/.test(label)
      && !label.slice(9).includes('--');
  } catch { return false; }
}

let active = false;
export async function siteSmoke(input: Record<string, unknown>, allowlist: string[], baseUrl?: string) {
  const job = validate(input);
  const result = { id: job.id, revision: job.revision, run: job.run, status: 'not_run' };
  // Protocol/debug tracing could log cookies; don't run in diagnostic mode.
  if (active) return { ...result, reason: 'busy' };
  if (!previewAllowed(new URL(job.origin), allowlist, baseUrl)) return { ...result, reason: 'host' };
  if (process.env.DEBUG || process.env.PWDEBUG) return { ...result, reason: 'debug' };
  const steps: Record<string, {status: string; ms: number}> = {};
  let start = Date.now();
  const report: Progress = (key, status) => {
    if (status === 'running') start = Date.now();
    steps[key] = {status: status === 'running' ? 'failed' : status, ms: status === 'passed' ? Date.now()-start : 0};
  };
  active = true;
  let browser: Browser | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    browser = await chromium.launch({ chromiumSandbox: true, headless: true, timeout: 8_000, env: { HOME: '/tmp' } });
    result.status = 'failed';
    timer = setTimeout(() => { void browser?.close().catch(() => {}); }, 30_000);
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
    context.setDefaultTimeout(4000);
    let requests = 0, broken = false;
    const host = new URL(job.origin).hostname;
    await context.routeWebSocket('**/*', socket => { broken = true; socket.close(); });
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (++requests > 160 || url.origin !== job.origin || !isAllowed(url, [host]) || request.method() !== 'GET' || url.searchParams.has('__preview')) {
        broken = true; await route.abort();
      } else await route.continue();
    });
    const cookie = { url: job.origin + '/', httpOnly: true, secure: true, sameSite: 'Strict' as const };
    await context.addCookies([{ ...cookie, name: job.prefix + 'site-preview', value: job.preview },
      ...(job.session ? [{ ...cookie, name: job.prefix + 'site-session', value: job.session }] : [])]);
    const page = await context.newPage();
    context.on('page', () => { broken = true; });
    page.on('pageerror', () => { broken = true; });
    page.on('response', r => { if (r.status() >= 300) broken = true; });
    page.on('requestfailed', () => { broken = true; });
    if (job.reviewPage) {
      const views = await reviewViewports(page, job, job.reviewPage);
      // Network errors are useful diagnostics even when the document rendered.
      return { ...result, status: 'reviewed', views, resourceErrors: broken };
    }
    await checkPages(page, job, report);
    steps.resources = {status: broken ? 'failed' : 'passed', ms: 0};
    if(job.checks){
      const observations=await checkSolution(page,job.checks);
      return {...result,status:broken?'failed':'observed',...observations};
    }
    if (!broken) result.status = 'passed';
  } catch { /* no URL, exception, page text or browser diagnostics in reports */ }
  finally { clearTimeout(timer); try { await browser?.close(); } finally { active = false; } }
  return result.status === 'not_run' ? { ...result, reason: 'launch' } : { ...result, steps };
}

// Only a bounded list of questions, never owner-supplied selectors, scripts or URLs.
export async function checkSolution(page:Page,checks:Case[]){
 const initial=page.url()
 const views=[]
 for(const [width,height] of [[360,800],[768,1024],[1280,720],[1440,900]]){
 await page.setViewportSize({width,height})
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1)
 const image=await page.screenshot({type:'jpeg',quality:75,animations:'disabled',mask:[page.locator('input,textarea,iframe,[contenteditable]')]})
 requireCheck(image.length<=750000&&initial===page.url())
 views.push({width,height,overflow,jpeg:image.toString('base64')})
 }
 if(checks.every(c=>c.scope==='@project-metric')){
 const widget=page.locator('details#project-metric')
 await widget.locator('summary').click()
 const choice=widget.locator('select'),answers:string[]=[]
 requireCheck(await choice.locator('option').count()===checks.length)
 for(const c of checks){
 await choice.selectOption({value:c.question})
 answers.push((await widget.locator('output').innerText()).slice(0,1600))
 requireCheck(page.url()===initial)
 }
 return {views,answers}
 }
 const period=page.locator('#period'),choices=await period.locator('option').count()
 requireCheck(choices>0)
 await period.selectOption({index:0})
 const first=await period.inputValue()
 requireCheck((await page.locator('#content h2').innerText()).includes(first))
 await period.selectOption({index:choices-1})
 const tiles=page.locator('#content [data-metric]')
 await tiles.first().click()
 requireCheck(await page.locator('#content table').count()>0)
 const answers=[]
 const entity=page.locator('#entity')
 for(const c of checks){
 // Re-selecting the current option also fires change, clearing follow-up context.
 if (await entity.inputValue() !== c.scope) await entity.selectOption({value:c.scope})
 await page.locator('#question').fill(c.question)
 await page.locator('#ask button').click()
 requireCheck(page.url()===initial)
 answers.push((await page.locator('#answer').innerText()).slice(0,1600))
 }
 return {views,answers}
}
