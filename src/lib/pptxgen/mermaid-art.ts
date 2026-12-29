import { slideTheme } from '../diagram-gen/mermaid-config';
import { execFile } from 'node:child_process';
import { drawOnPage, openDiagramPage } from '../docgen/html/server-renderer';
import { sanitizeMermaidCode } from '../diagram-gen/sanitize';
import type { Frame, Story } from './storyboard';
import { deckColors, mix, normalizeAccent } from './palette';
import { DEFAULT_ACCENT_COLOR } from './themes';
import { SlideProblem } from './problem';

export type DiagramArt = { flowFont?: number; plottedSource?: string; svg: string; png: Buffer; width: number; height: number };

// Authored diagrams must not prime the cache for a generated, checked graph.
export const drawingKey = (f:Frame) => f.workflowFallback === 'vector' ? '\0workflow:' + f.mermaid :
  (f.legacyFlow ? '\0legacy:' : '') + (f.mermaidMode === 'vector' ? '\0exact:' : '') + f.mermaid!;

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

// Scope overrides to the private presentation page. Chat and document diagrams
// share the base Mermaid configuration and must not inherit a deck's branding.
function mermaidTheme(story: Story) {
  if (story.legacyStyle) return slideTheme;
  const { background, accent, ink, muted, dark, tint, series, soft, outline, connector } = deckColors(story);
  const bg = '#' + background, text = '#' + ink, line = '#' + outline, fill = '#' + tint;
  // Sequence participants are guides. Use the original pale blue-gray for a
  // neutral deck and light tints of the selected accent for other palettes.
  const original = !dark && accent === DEFAULT_ACCENT_COLOR;
  const defaults = slideTheme.themeVariables;
  const blend = (weight: number) => '#' + mix(background, accent, weight);
  const border = original ? defaults.actorBorder : blend(dark ? 0.48 : 0.52);
  const sequence = story.styleVersion === 2
    ? { actorBkg: fill, actorBorder: line, actorLineColor: '#' + muted, signalColor: line }
    : {
        actorBkg: original ? defaults.actorBkg : blend(dark ? 0.1 : 0.06),
        actorBorder: border, actorLineColor: border,
        signalColor: original ? defaults.signalColor : blend(0.9),
      };
  const shade = (i: number) => '#' + mix(background, series[i % series.length], 0.17);
  const pie = Object.fromEntries(Array.from({ length: 12 }, (_, i) => ['pie' + (i + 1), shade(i)]));
  // C4 draws white labels regardless of the page theme.
  const c4 = Object.fromEntries(Object.keys(slideTheme.c4).filter(k => k.endsWith('_bg_color')).map(key =>
    [key, '#' + normalizeAccent(key.startsWith('external_') ? muted : accent, false).accent]));
  return {
    ...slideTheme, c4: { ...slideTheme.c4, ...c4 },
    ...(story.styleVersion === 2 ? {} : {
      themeCSS: 'rect.actor { stroke-width: 0.9px; } .actor-line { stroke-width: 1.35px; } ' +
        '.messageLine0, .messageLine1 { stroke-width: 1.25px; }',
    }),
    themeVariables: {
      ...slideTheme.themeVariables, darkMode: dark, background: bg, ...pie,
      primaryColor: fill, primaryTextColor: text, primaryBorderColor: line,
      secondaryColor: shade(1), secondaryTextColor: text, tertiaryColor: shade(2), tertiaryTextColor: text,
      lineColor: '#' + connector, textColor: text, edgeLabelBackground: bg, clusterBkg: bg, clusterBorder: line,
      ...(soft ? { secondaryBorderColor: line, tertiaryBorderColor: line, nodeBorder: line } : {}),
      ...sequence, actorTextColor: text, signalTextColor: text, labelBoxBkgColor: fill, labelTextColor: text,
      noteBkgColor: shade(1), noteTextColor: text, noteBorderColor: line, loopTextColor: text,
      taskBkgColor: fill, taskBorderColor: line, taskTextColor: text, taskTextOutsideColor: text,
      critBkgColor: shade(1), critBorderColor: '#' + series[1], pieStrokeColor: bg, pieOuterStrokeColor: bg,
    },
  };
}

export async function renderMermaidSlides(
  frames: Frame[],
  cache: Map<string, DiagramArt>,
  signal: AbortSignal,
  story?: Story,
) {
  const missing = frames.filter((f) => f.type === 'mermaid' && !cache.has(drawingKey(f)));
  if (!missing.length) return;
  const theme = story ? mermaidTheme(story) : slideTheme;
  const colors = story && !story.legacyStyle ? deckColors(story) : undefined;
  const page = await openDiagramPage(true);
  let workflowTheme: boolean | undefined = theme === slideTheme ? false : undefined;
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
          workflowTheme = frame.workflowFallback === 'vector';
          const config = workflowTheme ? { ...theme,
            flowchart:{ ...theme.flowchart, nodeSpacing:46, rankSpacing:44, padding:9 } } : theme;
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
        // Dense authored flows previously skipped the workflow readability
        // check. Try a tighter same-direction layout, without changing source.
        const flow = /^(?:flowchart|graph)\b/i.test(code) && !drawing.svg.includes('data-workflow=');
        const points = (d: typeof drawing) => 19 * 72 * Math.min(9.36/d.width, (frame.description ? 3.1 : 4.05)/d.height);
        if (flow && !exact && points(drawing) < 12 && !frame.legacyFlow) {
          const compact = {...theme, flowchart: {...theme.flowchart, nodeSpacing:24, rankSpacing:18, padding:3, wrappingWidth:72}};
          await page.evaluate(t => (window as unknown as {mermaid:{initialize:(config:unknown)=>void}}).mermaid.initialize(t),compact);
          workflowTheme = undefined;
          const second = await drawOnPage(page, code, 'ppt-compact');
          if (points(second) > points(drawing)) drawing = second;
        }
        let plottedSource = source;
        if (frame.workflowFallback === 'vector') {
          // Use the configured slide font and actual available slide area.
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
          ({ svg, width, height, colors, plainC4 }) => {
            document.body.innerHTML = svg;
            const root = document.querySelector('svg')!;
            if (colors) {
              const { background, ink, outline, connector, soft, tint, series } = colors;
              document.body.style.background = '#' + background;
              // Mermaid hardcodes white C4 text. Change the label and its
              // background together, leaving explicitly styled diagrams alone.
              if (soft && plainC4) {
                for (const box of root.querySelectorAll<SVGElement>('g.person-man')) {
                  for (const body of box.querySelectorAll<SVGElement>('rect, path, ellipse')) {
                    if (body.getAttribute('fill') !== 'none') body.style.fill = '#' + tint;
                    body.style.stroke = '#' + outline;
                  }
                  for (const label of box.querySelectorAll<SVGElement>('text, tspan')) label.style.fill = '#' + ink;
                }
              }
              // The compact workflow helper paints its own SVG outside Mermaid.
              if (root.hasAttribute('data-workflow')) {
                root.style.fill = '#' + ink;
                for (const edge of root.querySelectorAll<SVGElement>('g[data-from]')) edge.style.stroke = '#' + connector;
                for (const tag of root.querySelectorAll<SVGElement>('.edgeLabel rect')) {
                  tag.style.fill = '#' + background;
                  tag.style.stroke = '#' + outline;
                }
              }
              for (const node of root.querySelectorAll<SVGElement>('g.node[data-role]')) {
                const shape = node.querySelector<SVGElement>(':scope > rect,:scope > polygon,:scope > path');
                if (!shape) continue;
                shape.style.fill = '#' + tint;
                shape.style.stroke = '#' + (node.dataset.role === 'failure' ? series[1]
                  : node.dataset.role === 'success' ? series[2] : outline);
                if (soft) shape.style.strokeWidth = '0.9px';
              }
            }
            root.style.cssText = 'display:block;max-width:none;width:' + width + 'px;height:' + height + 'px';
            root.style.setProperty('-webkit-print-color-adjust', 'exact');
          },
          { svg: drawing.svg, width, height, colors,
            plainC4: /^C4/i.test(code) && !/UpdateElementStyle\s*\(/i.test(code) },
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
        cache.set(drawingKey(frame), { flowFont:flow ? 19 * 72 * scale : undefined, plottedSource, svg: await outline(pdf, signal), png, width, height });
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
