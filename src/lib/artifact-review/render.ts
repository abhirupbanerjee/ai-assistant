import { inspect, extractPdfPages, reviewPageImages } from '../artifact-preview/validation';
import { convert } from '../artifact-preview/provider';
import { reviewFile } from '../projects/file-review';
import type { Inspection } from './agent';

export async function pages(
  buffer: Buffer,
  format: 'docx' | 'pdf' | 'xlsx',
  signal: AbortSignal,
  converter = convert,
): Promise<Inspection> {
  if (format === 'xlsx') await inspect(buffer, format, signal);
  const pdf = format === 'pdf' ? buffer : await converter(buffer, format, signal);
  const rendered = await extractPdfPages(pdf, true);
  const images = await reviewPageImages(pdf, signal);
  if (!rendered.length || images.length !== rendered.length) throw Error();
  const issues: string[] = [],
    notes: string[] = [];
  for (const p of rendered) {
    const layout = p.layout;
    if (!p.text.trim() && !layout?.images) issues.push('Empty page ' + p.pageNumber);
    if (
      layout?.boxes.some(
        (b) => b.x < -3 || b.x + b.width > layout.width + 3 || b.y < -3 || b.y > layout.height + 3,
      )
    )
      issues.push('Content outside page ' + p.pageNumber);
    if (format === 'xlsx' && /#{4,}/.test(p.text)) issues.push('Unreadable value on page ' + p.pageNumber);
  }
  if (format === 'docx') {
    const extracted = await (await import('mammoth')).extractRawText({ buffer });
    const report = reviewFile('output.docx', buffer, [{ pageNumber: 1, text: extracted.value }]);
    for (const r of report.results) {
      if (r.status === 'failed') (r.name === 'Table headers' ? notes : issues).push(r.detail);
    }
  }
  return { text: rendered.map((p) => p.text).join('\n'), images, issues, notes };
}

// No remote navigation, credentials or downloads. HTML is viewed without author
// scripts. Only the packaged Mermaid library is executed for diagram rendering.
async function offlinePage<T>(
  diagram: boolean,
  signal: AbortSignal,
  work: (page: import('playwright').Page) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true, timeout: 15000 });
  const stop = () => {
    void browser.close().catch(() => {});
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    const ctx = await browser.newContext({
      offline: true,
      serviceWorkers: 'block',
      acceptDownloads: false,
      javaScriptEnabled: diagram,
    });
    await ctx.route('**/*', (route) => route.abort());
    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    return await work(page);
  } finally {
    signal.removeEventListener('abort', stop);
    await browser.close();
  }
}

async function loadDiagram(page: import('playwright').Page, code: string) {
  if (code.length > 50000 || /%%\s*\{|^\s*---|^\s*click\b|<\s*(?:script|iframe)\b/im.test(code))
    throw Error();
  await page.setContent('<body><main></main></body>');
  const { join } = await import('node:path');
  const { existsSync } = await import('node:fs');
  const file = join(process.cwd(), 'public/vendor/mermaid.min.js');
  await page.addScriptTag({
    path: existsSync(file) ? file : join(process.cwd(), 'node_modules/mermaid/dist/mermaid.min.js'),
  });
}

// Node builds of Mermaid may lack DOMPurify. Syntax errors belong in
// generation's existing correction loop. A broken browser does not.
export async function parseDiagramOffline(code: string): Promise<string | null> {
  return offlinePage(true, AbortSignal.timeout(15000), async (page) => {
    await loadDiagram(page, code);
    return page.evaluate(async (code) => {
      const m = (window as unknown as { mermaid: typeof import('mermaid').default }).mermaid;
      m.initialize({ startOnLoad: false, securityLevel: 'strict', flowchart: { htmlLabels: false } });
      try {
        await m.parse(code);
        return null;
      } catch (e) {
        const message = e instanceof Error ? e.message : '';
        if (!/parse error|syntax error|lexical error|expecting|no diagram type detected/i.test(message))
          throw e;
        return message.slice(0, 500);
      }
    }, code);
  });
}

export async function browserView(bytes: Buffer, diagram: boolean, signal: AbortSignal): Promise<Inspection> {
  return offlinePage(diagram, signal, async (page) => {
    const images: string[] = [],
      issues = new Set<string>();
    let text = '';
    for (const width of diagram ? [1280] : [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      if (diagram) {
        const code = bytes.toString();
        await loadDiagram(page, code);
        await page.evaluate(async (code) => {
          const m = (window as unknown as { mermaid: typeof import('mermaid').default }).mermaid;
          m.initialize({ startOnLoad: false, securityLevel: 'strict', flowchart: { htmlLabels: false } });
          const { svg } = await m.render('reviewgraph', code);
          document.querySelector('main')!.innerHTML = svg;
        }, code);
        if (!(await page.locator('main svg').count())) throw Error();
      } else {
        // Block refresh navigations in addition to disabling scripts and network.
        await page.setContent(
          bytes.toString().replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh[^>]*>/gi, ''),
          { waitUntil: 'domcontentloaded' },
        );
      }
      const info = await page.evaluate(() => {
        const body = document.body;
        const anchors = [...document.querySelectorAll('a[href]')];
        const broken = anchors.some((a) => {
          const href = a.getAttribute('href')?.trim();
          return (
            !href ||
            /^(javascript|file|data):/i.test(href) ||
            (href.startsWith('#') && !document.getElementById(href.slice(1)))
          );
        });
        const rectangles = [...document.querySelectorAll('g.node')].map((n) => n.getBoundingClientRect());
        const overlap =
          rectangles.length < 400 &&
          rectangles.some((a, i) =>
            rectangles
              .slice(i + 1)
              .some(
                (b) =>
                  Math.min(a.right, b.right) > Math.max(a.left, b.left) + 5 &&
                  Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 5,
              ),
          );
        return {
          structured: !!document.querySelector('main.book-main, main.report-main'),
          text: body.innerText,
          height: Math.max(body.scrollHeight, document.documentElement.scrollHeight),
          overflow: document.documentElement.scrollWidth > innerWidth + 3,
          broken,
          overlap,
          missing: [...document.images].some((i) => !i.naturalWidth),
          canvas: !!document.querySelector('canvas'),
        };
      });
      if (!text) text = info.text;
      if (info.broken) issues.add('Missing or invalid link destination.');
      if (info.overflow) issues.add('Horizontal overflow at ' + width + 'px.');
      if (info.missing || info.canvas)
        issues.add('One or more images or dynamic charts could not be verified offline.');
      if (info.overlap) issues.add('Diagram nodes overlap.');
      // Review every pixel of long chapters within the existing 50-image budget.
      // Reserve up to 25 tiles per viewport and bound each to 2000px.
      if (!info.height || info.height > (info.structured ? 50000 : 18000)) throw Error();
      const tileHeight = info.structured ? Math.max(1200, Math.ceil(info.height / 25)) : 1200;
      for (let y = 0; y < info.height; y += tileHeight) {
        const screen = await page.screenshot({
          type: 'jpeg',
          quality: 84,
          clip: { x: 0, y, width, height: Math.min(tileHeight, info.height - y) },
          animations: 'disabled',
          fullPage: true,
        });
        images.push(screen.toString('base64'));
      }
    }
    if (!text.trim() && !diagram) issues.add('No visible page text.');
    return { text, images, issues: [...issues] };
  });
}
