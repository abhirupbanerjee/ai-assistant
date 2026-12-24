import { inspect, extractPdfPages, reviewPageImages } from '../artifact-preview/validation';
import { convertForReview as convert } from '../artifact-preview/provider';
import { reviewFile } from '../projects/file-review';
import type { Inspection } from './agent';
import { diagramTheme } from '../diagram-gen/mermaid-config';
import { drawingScript } from '../diagram-gen/drawing';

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
    let templateMetadata: string[] | undefined;
    const diagramViews: NonNullable<Inspection['diagramViews']> = [];
    for (const width of diagram ? [1280] : [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      if (diagram) {
        const code = bytes.toString();
        await loadDiagram(page, code);
        // Match chat's theme and layout. Only application code is injected.
        // Diagram source remains data in the isolated, offline browser.
        await page.addScriptTag({ content: 'window.prepareDrawing = ' + drawingScript() });
        await page.evaluate(async ({ code, theme }) => {
          const engine = window as unknown as {
            mermaid: typeof import('mermaid').default;
            prepareDrawing(svg: string, code: string): { svg: string };
          };
          engine.mermaid.initialize(theme);
          const { svg } = await engine.mermaid.render('reviewgraph', code);
          document.querySelector('main')!.innerHTML = engine.prepareDrawing(svg, code).svg;
        }, { code, theme: diagramTheme });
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
        // Check each SVG in its own coordinate space. Ignore the positions of
        // hidden nodes in collapsed source disclosures and neighbouring charts.
        const figures = [...document.querySelectorAll<HTMLElement>('.diagram-svg-container')].map(
          (box, i) => {
            const svg = box.querySelector(':scope > svg');
            const rect = svg?.getBoundingClientRect();
            const bounds = box.getBoundingClientRect();
            const clipped =
              !rect ||
              !rect.width ||
              !rect.height ||
              rect.left < bounds.left - 1 ||
              rect.top < bounds.top - 1 ||
              rect.right > bounds.right + 1 ||
              rect.bottom > bounds.bottom + 1;
            return { index: i + 1, top: Math.floor(bounds.top), bottom: Math.ceil(bounds.bottom), clipped };
          },
        );
        const overlap = [...document.querySelectorAll('svg')].some((svg) => {
          const rectangles = [...svg.querySelectorAll('g.node')]
            .filter((n) => n.closest('svg') === svg)
            .map((n) => n.getBoundingClientRect());
          return (
            rectangles.length < 400 &&
            rectangles.some((a, i) =>
              rectangles
                .slice(i + 1)
                .some(
                  (b) =>
                    Math.min(a.right, b.right) > Math.max(a.left, b.left) + 5 &&
                    Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 5,
                ),
            )
          );
        });
        return {
          figures,
          structured: !!document.querySelector('main.book-main, main.report-main'),
          text: body.innerText,
          metadata: Array.from(document.querySelectorAll<HTMLElement>(
            'main.main-content > section:first-child > p[data-template-meta="badge"], ' +
            'main.main-content > p:last-child[data-template-meta="date"], ' +
            '.cover-meta-grid > .meta-row[data-template-meta="date"], ' +
            'body > footer[data-template-meta="footer"]',
          ), el => el.innerText.trim().slice(0, 350)).filter(Boolean).slice(0, 4),
          height: Math.max(body.scrollHeight, document.documentElement.scrollHeight),
          overflow: document.documentElement.scrollWidth > innerWidth + 3,
          broken,
          overlap,
          missing: [...document.images].some((i) => !i.naturalWidth),
          canvas: !!document.querySelector('canvas'),
        };
      });
      if (!text) text = info.text;
      if (!diagram && info.metadata.length) templateMetadata = info.metadata;
      if (info.broken) issues.add('Missing or invalid link destination.');
      if (info.overflow) issues.add('Horizontal overflow at ' + width + 'px.');
      if (info.missing || info.canvas)
        issues.add('One or more images or dynamic charts could not be verified offline.');
      if (info.overlap) issues.add('Diagram nodes overlap.');
      if (info.figures.length) {
        const clipped = info.figures.filter((f) => f.clipped).map((f) => f.index);
        if (clipped.length)
          issues.add(
            'Check missing or clipped static diagram previews at ' +
              width +
              'px (' +
              clipped.slice(0, 25).join(', ') +
              ').',
          );
        diagramViews.push({
          width,
          firstImage: images.length + 1,
          figures: info.figures.length,
          clipped: clipped.slice(0, 50),
        });
      }
      // Review every pixel of long chapters within the existing 50-image budget.
      // Reserve up to 25 tiles per viewport and bound each to 2000px.
      if (!info.height || info.height > (info.structured ? 50000 : 18000)) throw Error();
      const tileHeight = info.structured ? Math.max(1200, Math.ceil(info.height / 25)) : 1200;
      for (let y = 0, count = 0; y < info.height; count++) {
        // Prefer a boundary between drawings. Preserve continuous coverage
        // and the 25-image limit even for an unusually tall individual figure.
        const minEnd = info.height - (24 - count) * 2000;
        let end = Math.min(y + tileHeight, info.height);
        const cut = info.figures.find((f) => f.top < end && end < f.bottom);
        if (cut && end < info.height) {
          if (cut.bottom <= y + 2000) end = cut.bottom;
          else if (cut.top > y + 240) end = cut.top;
        }
        end = Math.min(info.height, Math.max(minEnd, end));
        const screen = await page.screenshot({
          type: 'jpeg',
          quality: 84,
          clip: { x: 0, y, width, height: end - y },
          animations: 'disabled',
          fullPage: true,
        });
        images.push(screen.toString('base64'));
        y = end;
      }
    }
    if (!text.trim() && !diagram) issues.add('No visible page text.');
    return { text, images, issues: [...issues], templateMetadata, ...(diagramViews.length ? { diagramViews } : {}) };
  });
}
