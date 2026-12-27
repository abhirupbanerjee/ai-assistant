import { slideTheme } from '../diagram-gen/mermaid-config';
import { execFile } from 'node:child_process';
import { drawOnPage, openDiagramPage } from '../docgen/html/server-renderer';
import { sanitizeMermaidCode } from '../diagram-gen/sanitize';
import type { Frame } from './storyboard';
import { SlideProblem } from './problem';

export type DiagramArt = { plottedSource?: string; svg: string; png: Buffer; width: number; height: number };

// Authored diagrams must not prime the cache for a generated, checked graph.
export const drawingKey = (f:Frame) => f.workflowFallback === 'vector' ? '\0workflow:' + f.mermaid : f.mermaid!;

// Office SVG readers cannot reliably display foreignObject, CSS, markers or
// web fonts. Print the isolated drawing in Chromium, then outline the result.
// No user-supplied filenames, shell commands, external services or temp files.
async function outline(pdf: Buffer, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = execFile(
      'pdftocairo',
      ['-svg', '-f', '1', '-l', '1', '-', '-'],
      { encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 * 1024, signal },
      (err, svg) => {
        if (err?.code === 'ENOENT') return reject(Error('Install poppler-utils for PowerPoint vector diagrams.'));
        if (err || !svg.includes('<svg') || !svg.includes('<path'))
          return reject(Error('Vector conversion failed.'));
        resolve(svg);
      },
    );
    proc.stdin!.on('error', reject);
    proc.stdin!.end(pdf);
  });
}

export async function renderMermaidSlides(
  frames: Frame[],
  cache: Map<string, DiagramArt>,
  signal: AbortSignal,
) {
  const missing = frames.filter((f) => f.type === 'mermaid' && !cache.has(drawingKey(f)));
  if (!missing.length) return;
  const page = await openDiagramPage(true);
  let workflowTheme = false;
  const cancel = () => {
    void page.close().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (const frame of missing) {
      signal.throwIfAborted();
      const source = frame.mermaid!;
      if (cache.has(drawingKey(frame))) continue;
      try {
        // Mermaid C4 uses screen.availWidth. Do not inherit the previous
        // slide's print viewport or let slide order change the diagram.
        await page.setViewportSize({ width: 1600, height: 900 });
        if (workflowTheme !== (frame.workflowFallback === 'vector')) {
          workflowTheme = !workflowTheme;
          const config = workflowTheme ? { ...slideTheme,
            flowchart:{ ...slideTheme.flowchart, nodeSpacing:46, rankSpacing:44, padding:9 } } : slideTheme;
          await page.evaluate(theme => (window as unknown as {mermaid:{initialize:(config:unknown)=>void}}).mermaid.initialize(theme),config);
        }
        const code = sanitizeMermaidCode(source);
        // Keep explicit vector requests in the authored Mermaid layout.
        // The directive is local to rendering. Notes retain the supplied source.
        const exact = frame.mermaidMode === 'vector' && /^(?:flowchart|graph)\b/i.test(code);
        let drawing = await drawOnPage(page, exact ? code + '\n%% layout original' : code, 'ppt-figure');
        if (frame.mermaidMode !== 'vector' && /^erDiagram\s/i.test(code) && !/^\s*direction\b/im.test(code)) {
          // Compare true layout dimensions, keeping explicit direction and source notes intact.
          const wide = await drawOnPage(page, code.replace(/^erDiagram/i, 'erDiagram\n direction LR'), 'ppt-wide');
          const fit = (d: typeof drawing) => Math.min(9.36 / d.width, 4.05 / d.height);
          if (fit(wide) > fit(drawing)) drawing = wide;
        }
        let plottedSource = source;
        if (frame.workflowFallback === 'vector') {
          // Use the configured slide font and actual available slide area.
          const points = (d: typeof drawing) => 19 * 72 * Math.min(9.36/d.width, (frame.description ? 3.1 : 4.05)/d.height);
          if (points(drawing) < 13) {
            const reversed = code.replace(/^flowchart (LR|TB)/, (_,dir) => 'flowchart '+(dir === 'LR'?'TB':'LR'));
            const second = await drawOnPage(page, reversed + '\n%% layout original', 'ppt-alternate');
            if (points(second) > points(drawing)) {
              drawing = second;
              plottedSource = reversed;
            }
          }
          if (points(drawing) < 10.5) throw Error('Split this long diagram into smaller figures.');
        }
        const scale = Math.min(2200 / drawing.width, 1250 / drawing.height);
        const width = Math.ceil(drawing.width * scale);
        const height = Math.ceil(drawing.height * scale);
        if (Math.min(width, height) < 40) throw Error('Split this long diagram into smaller figures.');
        await page.setViewportSize({ width, height });
        await page.evaluate(
          ({ svg, width, height }) => {
            document.body.innerHTML = svg;
            const root = document.querySelector('svg')!;
            root.style.cssText = 'display:block;max-width:none;width:' + width + 'px;height:' + height + 'px';
            root.style.setProperty('-webkit-print-color-adjust', 'exact');
          },
          { svg: drawing.svg, width, height },
        );
        if (frame.workflowFallback === 'vector') {
          const clean = (s:string) => s.replace(/#(\d+);/g, (_,n) => String.fromCharCode(+n)).replace(/\s+/g,'').normalize();
          const nodes = [...plottedSource.matchAll(/^N\d+[\[{].*?"(.*)"/gm)].map(m => clean(m[1]));
          const edges = [...plottedSource.matchAll(/^N(\d+) -->(?:\|"(.*)"\|)? N(\d+)$/gm)];
          const {labels,paths,edgeLabels} = await page.evaluate(() => ({
            labels: [...document.querySelectorAll('g.node')].map(el=>({id:el.id,text:el.textContent || ''})),
            paths: [...document.querySelectorAll('path.flowchart-link')].map(el=>({id:el.id, arrow:el.hasAttribute('marker-end')})),
            edgeLabels: [...document.querySelectorAll('g.edgeLabel')].map(el=>el.textContent || ''),
          }));
          const valid = nodes.length === labels.length && edges.length === paths.length &&
            nodes.every((text,i) => labels.some(el => el.id.includes('flowchart-N'+i+'-') && clean(el.text) === text)) &&
            edges.every(([,from,label,to],i) => {
              const p = paths[i];
              return p.id.includes('L_N'+from+'_N'+to+'_') && p.arrow && clean(edgeLabels[i] || '') === clean(label || '');
            });
          if (!valid) throw Error('Rendered workflow differs from source.');
        }
        const png = await page.screenshot({ type: 'png' });
        const pdf = await page.pdf({ width, height, printBackground: true, pageRanges: '1' });
        cache.set(drawingKey(frame), { plottedSource, svg: await outline(pdf, signal), png, width, height });
      } catch (err) {
        signal.throwIfAborted();
        const message =
          err instanceof Error && /poppler-utils|Split this long/.test(err.message)
            ? err.message
            : 'Check Mermaid syntax or choose a native slide. The diagram could not be rendered.';
        throw new SlideProblem('INVALID_INPUT', (frame.sourceIndex ?? 0) + 1, 'mermaid', message);
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    await page.close();
  }
}
