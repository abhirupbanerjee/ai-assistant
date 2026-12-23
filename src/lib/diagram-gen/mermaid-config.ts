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
  gantt: { useWidth: 1000, fontSize: 15, sectionFontSize: 15, barHeight: 28, barGap: 7 },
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

export function mermaidInitConfigJson(): string {
  return JSON.stringify(diagramTheme);
}
