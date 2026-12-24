/**
 * Centralized Mermaid initialization configuration.
 *
 * Shared defaults for the following render sites:
 *   1. src/components/markdown/diagram-render.ts         (chat and Canvas)
 *   2. src/lib/docgen/html/server-renderer.ts            (Playwright server-side, PDF/DOCX export)
 *   3. src/lib/docgen/html/client/index.ts               (docgen HTML client script)
 *
 * Reuse one visual theme across chat, offline HTML and presentation artwork.
 *
 * Verified against mermaid.js.org config schema docs (v11.16.0, 2026-07-27).
 */

/**
 * The shared mermaid.initialize() config object.
 *
 * Notes:
 * - `maxTextSize` and `maxEdges` are NEW additions (none existed before v11.16 work).
 *   They raise the hard limits on diagram source size and edge count so larger
 *   flowcharts (up to 30 nodes per the reconciled cap) are not silently rejected.
 * - `suppressErrorRendering: true` prevents mermaid from injecting error <div>s
 *   into the DOM; our components handle errors explicitly.
 * - Chat, HTML and slides use strict mode with HTML labels.
 */
export const MERMAID_INIT_CONFIG = {
  startOnLoad: false,
  theme: 'default' as const,
  securityLevel: 'strict' as const,
  suppressErrorRendering: true,
  fontFamily: 'system-ui, -apple-system, sans-serif',
  // Raise hard limits so larger diagrams (≤30 nodes) are not silently rejected.
  maxTextSize: 100000,
  maxEdges: 1000,
  mindmap: {
    useMaxWidth: true,
    padding: 16,
  },
  flowchart: {
    useMaxWidth: true,
    htmlLabels: true,
    curve: 'basis' as const,
  },
};

/**
 * Server-side parse-only config.
 *
 * Strict mode still requires DOMPurify hooks for some diagram types.
 * The generator retries parsing in an offline browser when Node lacks them.
 *
 */
export const MERMAID_PARSE_CONFIG = {
  ...MERMAID_INIT_CONFIG,
  securityLevel: 'strict' as const,
};

export const diagramTheme = {
  ...MERMAID_INIT_CONFIG,
  // Mermaid starts actor names at x=40 and only adds their measured
  // width when it exceeds half the margin. Reserve a gap in both cases.
  journey: { leftMargin: 124 },
  theme: 'base' as const,
  themeVariables: {
    primaryColor: '#f1f5f9',
    primaryTextColor: '#172f43',
    primaryBorderColor: '#94aabb',
    secondaryColor: '#e6f5ee',
    tertiaryColor: '#e8efff',
    lineColor: '#586f82',
    textColor: '#172f43',
    edgeLabelBackground: '#ffffff',
    clusterBkg: '#f8fafc',
    clusterBorder: '#cedae3',
    actorBkg: '#eff5fa',
    actorBorder: '#94aabb',
    actorTextColor: '#172f43',
    signalColor: '#42586b',
    fontSize: '16px',
    pie1: '#95b7e9',
    pie2: '#88cfb4',
    pie3: '#f5c68a',
    pie4: '#c1aff1',
    pieStrokeColor: '#ffffff',
    pieOuterStrokeColor: '#ffffff',
    critBkgColor: '#ffdfc2',
    critBorderColor: '#cb813b',
    taskBkgColor: '#e3effc',
    taskBorderColor: '#85a4c2',
    taskTextColor: '#172f43',
    taskTextOutsideColor: '#172f43',
  },
  // Leave room for the shaft as well as the arrow marker between adjacent blocks.
  block: { padding: 42 },
  gantt: { useWidth: 935, fontSize: 17, sectionFontSize: 16, barHeight: 31, barGap: 8 },
  pie: { legendPosition: 'bottom' as const },
  quadrantChart: { chartWidth: 380, chartHeight: 400, pointLabelFontSize: 14, quadrantLabelFontSize: 15 },
  c4: {
    diagramMarginX: 22, diagramMarginY: 18, c4ShapeMargin: 76, messageFontSize: 14,
    // C4 draws white labels, even on Mermaid's pale default backgrounds.
    ...Object.fromEntries(['system','container','component'].flatMap((kind, i) =>
      ['', '_db', '_queue'].flatMap(suffix => [
        [kind + suffix + '_bg_color', ['#195e9d', '#236a95', '#2a6977'][i]],
        ['external_' + kind + suffix + '_bg_color', '#566878'],
      ]),
    )),
  },
  flowchart: {
    ...MERMAID_INIT_CONFIG.flowchart,
    nodeSpacing: 27,
    rankSpacing: 40,
    padding: 11,
    diagramPadding: 12,
  },
};

// Use the renderer's own layout settings before measuring artwork. Scaling
// an already flattened SVG cannot make cramped labels fit a wide slide.
export const slideTheme = {
  ...diagramTheme,
  themeVariables: { ...diagramTheme.themeVariables, fontSize: '19px' },
  mindmap: { ...diagramTheme.mindmap, padding: 10 },
  journey: { ...diagramTheme.journey, width: 126, taskMargin: 26, taskFontSize: 18 },
  er: { nodeSpacing: 52, rankSpacing: 92, fontSize: 18 },
  c4: {
    ...diagramTheme.c4,
    c4ShapePadding: 14,
    c4ShapeMargin: 60,
    width: 206,
    boundaryFontSize: 18,
    messageFontSize: 17,
    ...Object.fromEntries(['person', 'system', 'container', 'component'].flatMap(kind =>
      ['', '_db', '_queue'].flatMap(suffix => [
        [kind + suffix + 'FontSize', 18], ['external_' + kind + suffix + 'FontSize', 18],
      ]),
    )),
  },
};

export function mermaidInitConfigJson(): string {
  return JSON.stringify(diagramTheme);
}
