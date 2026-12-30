import {patternFor, architectureRows} from '../design-library/architecture-patterns';
import {architectureLayout,rankWires} from './architecture-layout';
import { architectureViews } from '../design-library/views';
import {gap as layoutGap,ratio} from '../design-library/catalog';
import { dataNotice, noticeColor } from './data-warning';
import { flowBody, type FlowShape } from './flow-shapes';
import { SlideProblem } from './problem';
import { capabilities } from './features';
import type Pptx from 'pptxgenjs';
import type { Story, Frame } from './storyboard';
import type { Diagram } from './diagram';
import { graphPenalty, inlineNumber, measuredPositions, preferredTitle } from './graph-fit';
import { fit, lines, tableWidths } from './measure';
import type { Block } from './planning';
import { decisionPositions, foldedPositions, graphCache, positions } from './graph-layout';
import { geometry, concept } from './symbols';
import { chartColors, deckColors, mix, plotStyle } from './palette';
import { footerItems, titleArea } from './folio';
import { BranchLabelError, clearer, routeQuality, route, type Box } from './routing';
import { split, candidates } from './regions';
import type { icons } from './icons';

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });
const pad = (b: Box, x: number, y = x) => box(b.x + x, b.y + y, b.w - 2 * x, b.h - 2 * y);
const below = (b: Box, d: number) => box(b.x, b.y + d, b.w, b.h - d);
const masters = ['cover', 'section', 'body', 'comparison', 'diagram', 'closing'];
export function canvas(story: Story) {
  const all = story.slides.every((s) => s.type === 'exhibit');
  if (story.brief?.canvas === 'standard' && !all)
    throw Error('Use exhibit blocks on every page for a standard canvas.');
  const wide = all && story.brief?.canvas !== 'compact';
  const standard = wide && story.brief?.canvas === 'standard';
  return {
    w: wide && !standard ? 40 / 3 : 10,
    h: wide ? 7.5 : 5.625,
    layout: standard ? 'LAYOUT_4x3' : wide ? 'LAYOUT_WIDE' : 'LAYOUT_16x9',
  };
}
export function mastersFor(deck: Pptx, story: Story, font: string) {
  const { w, h } = canvas(story),
    s = h / 7.5;
  for (const role of masters)
    deck.defineSlideMaster({
      title: role,
      objects: [
        {
          placeholder: {
            options: {
              name: 'headline',
              type: 'title',
              ...{ objectName: 'Headline' },
              ...(story.legacyStyle
                ? { x: 0.55 * s, y: 0.42 * s, w: w - 1.1 * s }
                : titleArea(w, h)),
              h: ['cover', 'section'].includes(role) ? 1.39 * s : 0.82 * s,
            },
            text: '',
          },
        },
      ],
    });
}
class Crowded extends Error {}
type Draw = (page: Pptx.Slide) => void;
// Plan every object before adding a page. Failed candidates leave no shapes,
// relationships, notes or changes in the destination deck.
export async function compose(
  deck: Pptx,
  story: Story,
  frame: Frame,
  font: string,
  n: number,
  count: number,
  compact: boolean,
  signal: AbortSignal,
) {
  const e = frame.exhibit!,
    { w: W, h: H } = canvas(story),
    u = H / 7.5;
  const role =
    e.role ??
    (e.blocks.some((b) => b.kind === 'graph' || b.kind === 'layers')
      ? 'diagram'
      : e.blocks.length > 1
        ? 'comparison'
        : 'body');
  const cover = role === 'cover' || role === 'section';
  const d=story.designLibrary && frame.design;
  const architecture = !!d && Object.hasOwn(architectureViews, d.id);
  const colors = deckColors(story, cover, true);
  if(d && !colors.dark) colors.ink=story.designLibrary!.pack.tokens.ink;
  const { background: bg, ink, accent, muted, tint, dark, soft, band: headerFill, onBand, outline, connector } = colors;
  const line = story.legacyStyle ? (dark ? '395361' : 'CFDDE1') : mix(bg, accent, 0.25);
  const panel = story.legacyStyle ? (dark ? '1B3A4B' : 'F1F6F7') : mix(bg, accent, soft ? 0.09 : 0.055);
  const title = story.legacyStyle
    ? { x: 0.55 * u, y: 0.42 * u, w: W - 1.1 * u }
    : titleArea(W, H);
  const margin = title.x, width = title.w;
  const brand = e.section || story.organizationName;
  const header = story.legacyStyle ? (cover ? 2.66 : frame.description ? 1.78 : 1.35)
    : (cover ? 2.66 : frame.description ? 1.8 : 1.35);
  const area = box(margin, header * u, width, H - (header + (e.callout ? 1.27 : 0.68)) * u);
  const mode = story.brief?.mode ?? (story.brief?.purpose === 'training' ? 'workshop' : 'reading');
  const rejected: string[] = [];
  let tableFailure: SlideProblem | undefined;
  let graphFailure: SlideProblem | undefined;
  let graphField = '';
  const gap = (d ? .18+layoutGap(d) : mode === 'workshop' ? 0.4 : 0.31) * u;
  const automatic=d && !e.weights && (!e.layout || e.layout==='auto') && e.blocks.length===2;
  const options = candidates(automatic?{...e,layout:d.recipe==='architecture'?'stack':'columns',weights:[ratio(d),1-ratio(d)]}:e, area, gap);
  if(automatic) options.push(...candidates(e,area,gap));
  const cache = graphCache();
  // A six-column table or a long graph often cannot share the canvas
  // equally. Try measured asymmetric splits before requesting new data.
  const dense = e.blocks.findIndex(b => b.kind === 'table' || b.kind === 'graph');
  if (dense >= 0 && e.blocks.length === 2) {
    for (const vertical of [false, true]) {
      for (const share of [0.62, 0.72, 0.82]) {
        const weights = dense ? [1 - share, share] : [share, 1 - share];
        options.push({layout: vertical ? 'stack' : 'columns', boxes: split(area, 2, gap, vertical, weights)});
      }
    }
  }
  // For three and four regions, let a dense region span the long
  // dimension regardless of its authored position. Keep reading order
  // and object IDs stable in the exported shape tree.
  if (dense >= 0 && e.blocks.length > 2) {
    for (const vertical of [true, false]) {
      for (const weights of [[2, 1], [3, 1]]) {
        const [main, rest] = split(area, 2, gap, vertical, weights);
        const boxes = split(rest, e.blocks.length - 1, gap, !vertical);
        boxes.splice(dense, 0, main);
        options.push({ layout: vertical ? 'top' : 'left', boxes });
      }
    }
  }
  const fold = e.blocks.some(b => b.kind === 'graph' && b.nodes.length >= 4);
  const plans = options.map(option => ({...option, folded: false, rotate: false}));
  if (fold) plans.push(...options.map(option => ({...option, folded: true, rotate: false})));
  const rotated = new Map<Block, import('./planning').Graph>();
  for (const block of e.blocks) {
    if (block.kind === 'graph' && !block.direction) rotated.set(block, { ...block, direction: 'down' });
  }
  if (rotated.size) plans.push(...options.map(option => ({...option, folded: false, rotate: true})));
  let best: { score: ReturnType<typeof routeQuality>; commit: () => void } | undefined;
  const branching = e.blocks.some(
    (b) =>
      b.kind === 'graph' &&
      b.edges.some(
        (edge) => edge.label && b.edges.some((other) => other !== edge && other.from === edge.from),
      ),
  );
  let alternatives = 0, measuredAlternatives = 0;
  let field = '';
  let crowdedField = '';
  const twoWay = e.blocks.some(
    (block) =>
      block.kind === 'graph' &&
      block.edges.some((edge) =>
        block.edges.some((other) => edge.from === other.to && edge.to === other.from),
      ),
  );
  const variants = plans.map((plan) => ({ ...plan, wideNodes: false }));
  if (e.blocks.some((b) => b.kind === 'graph' && b.nodes.length >= 7)) {
    variants.push(
      ...plans
        .filter((p) => p.folded && p.boxes.some((b) => b.w >= 7.05 * u))
        .map((p) => ({ ...p, wideNodes: true })),
    );
  }
  const attempts = variants.flatMap((plan) =>
    twoWay
      ? [
          { ...plan, insetPair: true },
          { ...plan, insetPair: false },
        ]
      : [{ ...plan, insetPair: false }],
  );
  const choices = attempts.flatMap((a) =>
    branching && twoWay && a.insetPair && !a.folded && !a.rotate
      ? [
          { ...a, decision: false },
          { ...a, decision: true, insetPair: false },
        ]
      : [{ ...a, decision: false }],
  );
  const seenRoutes = new Set<string>();
  const hasGraph = e.blocks.some(b => b.kind === 'graph');
  // Compare the measured option with its original, preserving the search
  // budget for diagrams that need the original spacing for their return paths.
  const trials = choices.flatMap(c => hasGraph && !c.decision
    ? [{ ...c, measured: true }, { ...c, measured: false }] : [{ ...c, measured: false }]);
  const pattern=patternFor((frame.design?.baseId ?? frame.design?.id));
  const graph=e.blocks.length===1 && e.blocks[0].kind==='graph' ? e.blocks[0] : undefined;
  const orientationFits = graph && (!graph.direction ||
    (graph.direction==='down' ? pattern==='layered' : pattern!=='layered'));
  const preferredPattern=pattern && graph && orientationFits && !frame.reviewStyle?.foldGraph?.includes(0) && architectureRows(pattern,graph) ? pattern : undefined;
  // Try a role-aware arrangement before the automatic solver. All usual
  // text fitting, connector routing, and package validation still apply.
  const candidatesToTry=preferredPattern ? [trials[0],...trials] : trials;
  for (const [trial, { layout, boxes, folded, rotate, insetPair, wideNodes, decision, measured }] of candidatesToTry.entries()) {
    const using=trial===0 ? preferredPattern : undefined;
    signal.throwIfAborted();
    if (measured && measuredAlternatives >= 3) continue;
    const draws: Draw[] = [];
    const d: Diagram = { font, groups: new Map(), wires: [], parts: [] };
    let group: string | undefined,
      serial = 0,
      step = 0,
      prefix = 'Page';
    const register = (b: Box, kind: 'text' | 'rect' | 'icon' | FlowShape, role: string, text?: string) => {
      const name =
        role === 'edge label' ? d.wires.at(-1)!.name + ' label' :
        role === 'headline'
          ? 'Headline'
          : role === 'Navigation'
            ? role
            : prefix + ' ' + role + ' ' + ++serial;
      d.parts.push({ ...b, group, kind, color: 'ink', name, text });
      return name;
    };
    function rect(b: Box, color: string, r = 'fill', kind: 'rect' | FlowShape = 'rect') {
      const objectName = register(b, kind, r);
      draws.push((p) =>
        p.addShape(deck.ShapeType[kind], {
          ...b,
          objectName,
          fill: { color },
          line: soft && r === 'node' ? { color: outline, width: 0.65 } : { color, transparency: 100 },
        }),
      );
    }
    function txt(
      b: Box,
      v: string,
      size: number,
      min: number,
      color = ink,
      bold = false,
      align: 'left' | 'center' | 'right' = 'left',
      r = 'label',
      link?: number,
    ) {
      if(r==='headline'&&frame.reviewStyle?.heading) {
        const heading=frame.reviewStyle.heading;
        size+=heading.size==='compact'?-3:heading.size==='large'?4:0;
        if (story.legacyStyle) align=heading.align;
      }
      const live =
        mode === 'live' && ['label', 'detail', 'statement', 'value', 'node title', 'node detail'].includes(r);
      const floor = Math.max(10, Math.round((live ? Math.max(min, 15) : min) * u));
      const preferred = r === 'node title' ? preferredTitle(u) : r === 'edge label' ? 12 : 0;
      const max = Math.max(floor, min, Math.max(preferred, Math.round((size + (live ? 2 : 0)) * u)) - (compact ? 1 : 0));
      let t = fit(v, font, b.w, b.h, max, floor, bold);
      if (t && (r === 'headline' || r === 'statement') && !v.includes('\n') && /\n\S{1,8}$/.test(t.text)) {
        for (let size = t.size - 1; size >= Math.max(floor, max - 4); size--) {
          const other = fit(v, font, b.w, b.h, size, size, bold);
          if (other && !/\n\S{1,8}$/.test(other.text)) {
            t = other;
            break;
          }
        }
      }
      if (!t || b.h <= 0 || b.w <= 0) throw new Crowded(prefix + ' ' + r + ' “' + v.slice(0, 45) + '”');
      const objectName = register(b, 'text', r, v);
      d.parts.at(-1)!.size = t.size;
      draws.push((p) =>
        p.addText(t.text, {
          ...b,
          objectName,
          fontFace: font,
          margin: 0,
          paraSpaceAfter: 0,
          paraSpaceBefore: 0,
          align,
          valign: r === 'headline' && !story.legacyStyle ? 'top' : 'middle',
          bold,
          fontSize: t.size,
          color,
          placeholder: r === 'headline' ? 'headline' : undefined,
          hyperlink: link ? { slide: link } : undefined,
          rtlMode: /^(ar|he|fa|ur)\b/i.test(story.brief?.language ?? ''),
        }),
      );
    }
    function symbol(key: keyof typeof icons, x: number, y: number, size: number, color = accent) {
      const b = box(x, y, size, size),
        objectName = register(b, 'icon', 'symbol ' + key);
      draws.push((p) =>
        p.addShape('custGeom' as Pptx.ShapeType, {
          ...b,
          objectName,
          points: geometry(key, size),
          line: { color, width: soft ? Math.max(0.85, size * 3.9) : Math.max(1, size * 5.2) },
          fill: { color, transparency: 100 },
        }),
      );
    }
    async function draw(block: Block, b: Box, index: number) {
      prefix = 'Region ' + (index + 1);
      field = 'exhibit.blocks[' + index + '].' + block.kind;
      if (b.w < 1.15 || b.h < 0.42) throw new Crowded(prefix + ' minimum bounds');
      const device = block.kind === 'screen' || block.kind === 'phone';
      if (block.kind === 'phone' && b.w > 3.9 * u) b = box(b.x + (b.w - 3.9 * u) / 2, b.y, 3.9 * u, b.h);
      if (device) {
        group = prefix + ' ' + block.kind;
        d.groups.set(group, b);
        rect(b, soft ? outline : ink, 'bezel');
        b = pad(b, 0.062 * u);
        rect(b, bg, 'screen');
      }
      const stages=using==='pipelines' && block.kind==='graph' ? block.title?.split('→').map(v=>v.trim()) : undefined;
      if(stages && stages.length>1 && stages.every(Boolean) && graph && stages.length===architectureRows('pipelines',graph)?.[0].length) {
        const h=0.35*u;
        const gap=0.56*u*(frame.design?.spacing==='open'?1.12:frame.design?.spacing==='compact'?0.88:1);
        split({...b,h},stages.length,gap).forEach((cell,i)=>{
          txt(cell,stages[i],15,11,ink,true,'center','caption');
          if(i<stages.length-1)txt({...cell,x:cell.x+cell.w,w:gap},'→',14,10,muted,false,'center','caption');
        });
        b=below(b,h+0.12*u);
      } else if (block.title) {
        const h = (device ? 0.57 : 0.46) * u;
        if (device) rect({ ...b, h }, headerFill, 'toolbar');
        txt(
          box(b.x + (device ? 0.16 * u : 0), b.y, b.w - (device ? 0.32 * u : 0), h),
          block.title,
          device ? 16 : 17,
          12,
          device ? onBand : accent,
          true,
          'left',
          'caption',
        );
        b = below(b, h + 0.08 * u);
      }
      if (device) b = pad(b, 0.15 * u, 0.07 * u);
      if (block.kind === 'statement') {
        if (block.detail && b.h > 3.35 * u) b = pad(b, 0, (b.h - 3.35 * u) / 2);
        const h = block.detail ? b.h * 0.53 : b.h;
        const heroSize = frame.reviewStyle?.compactText?.includes(index)
          ? 18
          : cover
            ? b.w > 6
              ? 30
              : 23
            : e.blocks.length > 1
              ? 20
              : 24;
        txt({ ...b, h }, block.text, heroSize, 15, ink, true, 'left', 'statement');
        if (block.detail) txt(below(b, h), block.detail, 17, 13, muted);
      } else if (block.kind === 'table') {
        const data = [block.headers, ...block.rows];
        const initial = split(b, block.headers.length, 0, false, block.columnWidths).map((c) => c.w);
        const bold = (i: number, j: number) => !i || !j || block.highlight === i - 1;
        let heights: number[] = [], colW = initial, used = Infinity;
        // A render retry must change table geometry too. Reserve a
        // wider safety margin for font substitution in the PDF renderer.
        const roomy = data.length <= 4 && Math.min(...initial) >= 1.85 * u && b.h >= data.length * 0.85 * u;
        const inset = roomy ? 0.15 : 0.084;
        const padding = (2 * inset + (compact ? 0.08 : 0.022)) * u;
        const floor = Math.max(10, Math.round((mode === 'live' ? 14 : 11) * u));
        let pt = Math.max(floor, Math.floor(15 * u) - (compact ? 1 : 0));
        for (; pt >= floor; pt--) {
          const measure = (widths: number[]) => {
            const rows = data.map((row, i) => Math.max(0.36 * u, ...row.map((v, j) => {
              const parts = lines(v, font, pt, widths[j] - padding, bold(i, j));
              return parts ? (parts.length * pt * 1.25) / 72 + 0.12 * u : Infinity;
            })));
            const total = rows.reduce((a, b) => a + b);
            if (total < used) { used = total; colW = widths; heights = rows; }
          };
          measure(initial);
          if (used > b.h || (!block.columnWidths && heights.some(h => h > 0.45 * u))) {
            for (const candidate of tableWidths(data, font, b.w, padding, () => pt, bold)) measure(candidate);
          }
          if (used <= b.h) break;
        }
        if (used > b.h) {
          tableFailure = new SlideProblem('SLIDE_LAYOUT', (frame.sourceIndex ?? n - 1) + 1, 'exhibit.blocks[' + index + '].table',
            block.rows.length + ' rows by ' + initial.length + ' columns, ' + b.w.toFixed(2) + ' × ' +
            b.h.toFixed(2) + ' inches available at ' + floor + ' pt. ' +
            (Number.isFinite(used) ? 'Needs ' + used.toFixed(2) + ' inches of height.' : 'Break long words.') +
            ' Use a full-width table and move explanations to notes. Preserve every row and value.', 'render');
          throw new Crowded('table');
        }
        // Use measured lines plus bounded breathing room. Expanding a
        // three-row comparison to match a chart makes its header enormous.
        const extra = Math.min((b.h - used) / data.length, 0.44 * u);
        const rowH = heights.map((h) => h + extra);
        const height = rowH.reduce((sum, h) => sum + h, 0);
        const y = b.y + (block.title ? 0 : (b.h - height) / 2);
        const numeric = block.headers.map(
          (_, j) => j > 0 && block.rows.every((row) => /^[^\p{L}]*[\d%]|^[A-Z]?\$[\d,]+$/u.test(row[j])),
        );
        const objectName = prefix + ' table';
        draws.push((p) =>
          p.addTable(
            data.map((row, i) =>
              row.map((text, j) => ({
                text,
                options: {
                  bold: i === 0 || j === 0 || block.highlight === i - 1,
                  color: !i ? onBand : ink,
                  fill: { color: !i ? (soft ? headerFill : ink)
                    : block.highlight === i - 1 ? (soft ? headerFill : tint) : i % 2 ? panel : bg },
                  align: frame.reviewStyle?.table?.[index*16+j] ?? (numeric[j] ? ('right' as const) : ('left' as const)),
                },
              })),
            ),
            {
              ...b,
              y,
              h: height,
              objectName,
              autoPage: false,
              fontFace: font,
              fontSize: pt,
              valign: 'middle',
              margin: [0.025 * u, inset * u, 0.025 * u, inset * u],
              rowH,
              colW,
              border: { type: 'none' },
            },
          ),
        );
      } else if (block.kind === 'chart') {
        const legend =
          block.series.length > 1 || block.showLegend || ['pie', 'doughnut'].includes(block.chartType);
        if (
          b.w < 3 * u ||
          b.h < 2.2 * u ||
          block.categories.some(
            (c) => !fit(c, font, b.w / Math.min(block.categories.length, 8), 0.52, 12, 10),
          )
        )
          throw new Crowded(prefix + ' chart labels');
        draws.push((p) =>
          p.addChart(
            deck.ChartType[block.chartType],
            block.series.map((v) => ({ ...v, labels: block.categories })),
            {
              ...b,
              objectName: prefixFor(index) + ' chart',
              barDir: 'col',
              ...(block.chartType === 'bar' && block.series.length > 1 ? { barOverlapPct: -35 } : {}),
              showLegend: !!legend,
              legendPos: 'b',
              showValue: block.showValues ?? (block.series.length === 1 || block.series.length * block.categories.length <= 12),
              chartColors: chartColors(colors, block, story.legacyStyle ? 'exhibit' : undefined),
              catAxisLabelColor: ink,
              valAxisLabelColor: muted,
              legendColor: ink,
              dataLabelColor: ink,
              dataLabelPosition: block.chartType === 'bar' ? 'outEnd' : undefined,
              dataLabelFormatCode: '#,##0.##',
              catAxisLabelFontSize: 13 * u,
              valAxisLabelFontSize: 12 * u,
              dataLabelFontBold: true,
              dataLabelFontSize: 14 * u,
              showValAxisTitle: !!block.yAxisLabel,
              valAxisTitle: block.yAxisLabel,
              valAxisTitleColor: ink,
              valGridLine: { color: line, size: 0.7 },
              ...frame.chartAxis,
              ...plotStyle(colors, block.chartType),
            },
          ),
        );
      } else if (block.kind === 'layers') {
        // Layer bands are editable shapes. Keep sparse rows together,
        // but retain full height when a label or component needs it.
        const gap = 0.12 * u;
        const count = block.rows.length;
        const band = Math.min((b.h - (count - 1) * gap) / count, 1.24 * u);
        const sparse = band >= u && b.w >= 9 * u && block.rows.every(row => row.items.length <= 2);
        const labelSize = sparse ? 17 : 15;
        const size = Math.round(labelSize * u);
        const weights = sparse ? [3, 7] : architecture ? [1, 3] : [1, 4];
        const [label, body] = split(b, 2, 0.06 * u, false, weights);
        const fits = block.rows.every(row =>
          fit(row.label, font, label.w - 0.22 * u, band - 0.06 * u, size, size, true) &&
          split(body, row.items.length, 0.06 * u).every((cell, k) =>
            fit(row.items[k], font, cell.w - 0.12 * u, band - 0.12 * u, size, size, true)));

        const height = fits ? count * band + (count - 1) * gap : b.h;
        const rows = split({ ...b, y: b.y + (block.title ? 0 : (b.h - height) / 2), h: height }, count, gap, true);
        block.rows.forEach((row, j) => {
          const r = rows[j];
          group = prefix + ' layer ' + (j + 1);
          d.groups.set(group, r);
          const [head, body] = split(r, 2, 0.06 * u, false, fits || architecture ? weights : [1, 4]);
          rect(head, architecture && !dark ? ink : soft ? headerFill : j === 0 ? accent : ink);
          txt(pad(head, 0.11 * u, 0.03 * u), row.label, fits ? labelSize : 15, 12, architecture && !dark ? 'FFFFFF' : onBand, true);
          split(body, row.items.length, 0.06 * u).forEach((cell, k) => {
            rect(cell, j % 2 ? tint : panel);
            txt(pad(cell, 0.06 * u), row.items[k], fits ? labelSize : 15, 11, ink, true, 'center', 'component');
          });
          group = undefined;
        });
      } else if (block.kind === 'graph') {
        const root = 'exhibit.blocks[' + index + ']';
        graphField = root + '.nodes';
        const foldBlock = !!(folded || frame.reviewStyle?.foldGraph?.includes(index)) && block.nodes.length >= 4;
        const oriented = (rotate && rotated.get(block)) || block;
        const planned=using && architectureLayout(using,block,b,u,frame.design!.spacing);
        if(using && !planned)throw new Crowded('architecture');
        const original = planned ? planned.boxes : decision ? decisionPositions(block, b) :
          foldBlock
            ? foldedPositions(block, b, u, wideNodes)
            : await positions(oriented, b, signal, cache);
        const nodeBoxes = !planned && measured && original
          ? measuredPositions(block, b, original, font, u, foldBlock, oriented.direction === 'down', frame.numberedProcess, architecture)
          : original;
        if (!nodeBoxes) throw new Crowded('graph layout');
        // A native U-turn between co-linear ports collapses on import.
        // Inset one endpoint of a two-way pair symmetrically. The main
        // arrow remains horizontal and the return can use the top ports.
        if (insetPair) {
          const inset = new Set<number>();
          for (const edge of block.edges) {
            const from = block.nodes.findIndex(n => n.id === edge.from);
            const to = block.nodes.findIndex(n => n.id === edge.to);
            if (from <= to || !block.edges.some(e => e.from === edge.to && e.to === edge.from)) continue;
            const a = nodeBoxes[from], z = nodeBoxes[to];
            if (a.y === z.y && a.h >= 1.2 * u && !inset.has(to) && !inset.has(from)) {
              nodeBoxes[from] = pad(a, 0, 0.14 * u);
              inset.add(from);
            }
          }
        }
        const nodes = new Map<number, Box>(),
          ids = new Map<string, number>();
        block.nodes.forEach((node, j) => {
          const path = root + '.nodes[' + j + ']';
          graphField = path;
          const r = nodeBoxes[j];
          if (r.w < 1.05 * u || r.h < 0.43 * u) throw new Crowded(prefix + ' graph ' + node.label);
          ids.set(node.id, ++step);
          nodes.set(step, r);
          group = 'Step ' + step;
          d.groups.set(group, r);
          if(planned && (!node.icon || frame.reviewStyle?.hideIcons?.includes(index))) {
            const tone=planned.tones[j];
            const solid=tone==='core'||tone==='service';
            const fills={core:ink,service:mix(ink,accent,0.42),input:mix(bg,ink,0.065),data:mix(bg,accent,0.11),
              outside:mix(bg,'D78B22',dark?0.25:0.17),result:mix(bg,'20B799',dark?0.25:0.16)};
            const color=solid?bg:ink;
            rect(r,fills[tone],'component');
            const a=pad(r,0.075*u,0.036*u);
            const size=tone==='core' && r.w>b.w*0.7?19:16;
            graphField=path+'.label';
            if(node.detail) {
              const h=[0.46,0.38,0.54,0.32,0.62].map(v=>a.h*v).find(v=>
                fit(node.label,font,a.w,v,Math.max(11,Math.round(size*u)),Math.max(11,Math.round(size*u)),true)&&
                fit(node.detail!,font,a.w,a.h-v,Math.max(10,Math.round(14*u)),Math.max(10,Math.round(14*u))))??a.h*0.44;
              txt({...a,h},node.label,size,12,color,true,'center','node title');
              graphField=path+'.detail';
              txt(below(a,h),node.detail,14,11,color,false,'center','node detail',frame.workflowPart?.destinations?.get(node.id));
            } else txt(a,node.label,size,12,color,true,'center','node title');
            group=undefined;
            return;
          }
          const focus = node.role === 'decision' || node.role === 'join';
          const body = !node.icon && !node.detail
            ? flowBody(node.role, r, node.label, font, Math.max(13, Math.round(15 * u)))
            : undefined;
          // Distinguish records and actors without depending on colour alone.
          const secondary = architecture && (node.role === 'database' || node.icon === 'data' || node.icon === 'owner');
          const fill = secondary ? mix(bg, story.designLibrary!.pack.tokens.secondary, dark ? 0.24 : 0.11) : panel;
          rect(r, focus ? headerFill : fill, 'node', body?.kind);
          if (body) {
            txt(body.text, node.label, 17, 12, focus ? onBand : ink, true, 'center', 'node title');
            group = undefined;
            return;
          }
          // Inferred status symbols can turn a negative exit into a success.
          const key = frame.reviewStyle?.hideIcons?.includes(index) ? undefined : node.icon;
          let a = pad(r, 0.095 * u, 0.065 * u);
          if (key && a.h > 0.94 * u) {
            a = below(a, 0.055 * u);
            symbol(key, a.x + (a.w - 0.31 * u) / 2, a.y, 0.31 * u, focus ? onBand : accent);
            a = below(a, 0.36 * u);
          } else if (key) {
            symbol(key, a.x, a.y + (a.h - 0.24 * u) / 2, 0.24 * u, focus ? onBand : accent);
            a = box(a.x + 0.31 * u, a.y, a.w - 0.31 * u, a.h);
          }
          graphField = path + '.label';
          const number = measured && frame.numberedProcess && inlineNumber(node);
          if (number && a.w > 1) {
            const offset = 0.36;
            txt({ ...a, w: offset - 0.04 }, number, 15, 11, focus ? onBand : accent, true, 'center', 'node number');
            a = box(a.x + offset, a.y, a.w - offset, a.h);
            txt(a, node.label, 17, 12, focus ? onBand : ink, true, 'center', 'node title');
            group = undefined;
            return;
          }
          let h = node.detail ? a.h * 0.48 : a.h;
          if (node.detail) {
            const titleMin = Math.max(10, Math.round((mode === 'live' ? 15 : 12) * u));
            const detailMin = Math.max(10, Math.round((mode === 'live' ? 15 : 11) * u));
            h =
              [0.48, 0.38, 0.58, 0.3, 0.68]
                .map((ratio) => a.h * ratio)
                .find(
                  (height) =>
                    fit(node.label, font, a.w, height, titleMin, titleMin, true) &&
                    fit(node.detail!, font, a.w, a.h - height, detailMin, detailMin),
                ) ?? h;
          }
          txt({ ...a, h }, node.label, 17, 12, focus ? onBand : ink, true, 'center', 'node title');
          graphField = path + '.detail';
          if (node.detail)
            txt(below(a, h), node.detail, 14, 11, focus ? onBand : muted, false, 'center', 'node detail',
              frame.workflowPart?.destinations?.get(node.id));
          group = undefined;
        });
        graphField = root + '.edges';
        const edges = block.edges.map(({ from, to, label }) => ({ from: ids.get(from)!, to: ids.get(to)!, label }));
        const wires = (planned && rankWires(planned.pattern,edges,nodes)) ?? route(edges,nodes,b,font);
        for (const [i, wire] of wires.entries()) {
          wire.name = prefix + ' edge ' + (i + 1);
          d.wires.push(wire);
          draws.push((p) =>
            p.addShape(deck.ShapeType.line, {
              x: 0.5,
              y: 1,
              w: 0.1,
              h: 0,
              objectName: wire.name,
              line: { color: connector, width: soft ? 1 : 1.65, endArrowType: 'triangle' },
            }),
          );
          if (wire.labelBox && wire.label)
            txt(wire.labelBox, wire.label, 11, 10, accent, true, 'center', 'edge label');
        }
        graphField = '';
      } else {
        const horizontal =
          block.kind === 'metrics' ||
          block.kind === 'equation' ||
          (block.kind === 'steps' && b.w > b.h * 2.2);
        const cells = split(
          b,
          block.items.length,
          (horizontal ? 0.19 : 0.075) * u,
          !horizontal,
          device ? block.items.map((it) => 1 + (it.detail?.length ?? 0) / 85) : undefined,
        );
        const itemIcons = block.items.map(
          (it) =>
            it.icon ??
            (capabilities.icons && block.kind === 'list' && !it.slide ? concept(it.label) : undefined),
        );
        const useIcons = !frame.reviewStyle?.hideIcons?.includes(index) && itemIcons.every(Boolean);
        block.items.forEach((item, j) => {
          let c = cells[j];
          const key = useIcons ? itemIcons[j] : undefined;
          if (horizontal) {
            if (c.h > 3.1 * u) c = pad(c, 0, (c.h - 3.1 * u) / 2);
            rect({ ...c, h: 0.037 * u }, j === cells.length - 1 ? accent : line);
            c = below(c, 0.07 * u);
            const val = item.value ?? (block.kind === 'steps' ? String(j + 1).padStart(2, '0') : undefined);
            if (val) {
              const h = c.h * (item.detail ? 0.4 : 0.56);
              txt({ ...c, h }, val, 32, 17, accent, true, 'left', 'value');
              c = below(c, h);
            } else if (key) {
              symbol(key, c.x, c.y, 0.35 * u);
              c = below(c, 0.43 * u);
            }
          } else {
            if (j) rect({ ...c, h: 0.011 * u }, line, 'divider');
            if (block.kind === 'steps' || key) {
              const side = Math.min(0.42 * u, c.h * 0.64);
              if (key) symbol(key, c.x, c.y + (c.h - side) / 2, side);
              else txt({ ...c, w: 0.47 * u }, String(j + 1).padStart(2, '0'), 20, 12, accent, true);
              c = box(c.x + 0.61 * u, c.y, c.w - 0.61 * u, c.h);
            }
            if (item.value) {
              const [a, v] = split(c, 2, 0.08 * u, false, [3, 2]);
              txt(v, item.value, 17, 11, accent, true, 'right', 'value');
              c = a;
            }
          }
          if (item.progress !== undefined) {
            const track = box(c.x, c.y + c.h - 0.07 * u, c.w, 0.066 * u);
            rect(track, line, 'track');
            if (item.progress) rect({ ...track, w: track.w * item.progress }, connector, 'progress');
            c = { ...c, h: c.h - 0.14 * u };
          }
          let h = item.detail ? Math.min(c.h * 0.48, 0.72 * u) : c.h;
          if (item.detail) {
            const labelMin = Math.max(10, Math.round((mode === 'live' ? 15 : 12) * u));
            const bodyMin = Math.max(10, Math.round((mode === 'live' ? 15 : 11) * u));
            h =
              [h, ...[0.32, 0.58, 0.24, 0.67, 0.4].map((r) => r * c.h)].find(
                (value) =>
                  fit(item.label, font, c.w, value, labelMin, labelMin, true) &&
                  fit(item.detail!, font, c.w, c.h - value, bodyMin, bodyMin),
              ) ?? h;
          }
          txt({ ...c, h }, item.label, device ? 15 : 18, 12, ink, true, 'left', 'label', item.slide);
          if (item.detail)
            txt(below(c, h), item.detail, device ? 14 : 16, 11, muted, false, 'left', 'detail');
        });
      }
      group = undefined;
    }
    function prefixFor(i: number) {
      return 'Region ' + (i + 1);
    }
    try {
      field = 'title';
      const logoW = story.logo && !story.legacyStyle ? 0.72 * u : 0;
      const navW = !story.legacyStyle && frame.jump ? 3 * u : 0;
      if (brand)
        txt(box(margin + logoW, (story.legacyStyle ? 0.12 : 0.07) * u, width - logoW - (story.legacyStyle ? 1.2 * u : navW), 0.29 * u),
          brand, 12, 10, accent, true, 'left', 'section');
      if (story.logo)
        draws.push((p) =>
          p.addImage({
            data: 'data:image/png;base64,' + story.logo!.toString('base64'),
            x: story.legacyStyle ? W - margin - 0.54 * u : margin,
            y: (story.legacyStyle ? 0.08 : 0.045) * u,
            w: 0.54 * u,
            h: 0.34 * u,
            objectName: 'Brand',
          }),
        );
      txt(
        { ...title, h: (cover ? 1.39 : 0.82) * u },
        frame.title,
        cover ? 44 : frame.design ? frame.design.heading+3 : 29,
        cover ? 26 : 19,
        ink,
        true,
        'left',
        'headline',
      );
      if (frame.description)
        txt(
          box(margin, (cover ? 1.84 : story.legacyStyle ? 1.22 : 1.27) * u, width, (cover ? 0.62 : 0.46) * u),
          frame.description,
          cover ? 21 : 16,
          12,
          muted,
          false,
          'left',
          'subtitle',
        );
      for (const [i, block] of e.blocks.entries()) await draw(block, boxes[i], i);
      field = 'footer';
      prefix = 'Footer';
      if (e.callout) {
        const a = box(margin, H - 1.12 * u, width, 0.59 * u);
        if(using) {
          txt(a,e.callout,15,12,dark?'80DECA':'09685F',true,'left','action');
        } else {
        rect(a, tint);
        rect({ ...a, w: (soft ? 0.025 : 0.058) * u }, soft ? outline : accent);
        txt(pad(a, 0.15 * u, 0.028 * u), e.callout, 15, 12, ink, true, 'left', 'action');
        }
      }
      const footer = frame.evidence && !frame.evidence.includes('\n') ? frame.evidence : story.footer;
      if (story.legacyStyle) {
        const foot = box(margin, H - 0.415 * u, width, 0.28 * u);
        const footerWidth = width - (frame.jump ? 3 : 1) * u;
        if (frame.unverifiedData)
          txt({ ...foot, w: footerWidth, ...(footer ? {y: H - 0.525 * u, h: 0.235 * u} : {}) },
            dataNotice, 14, 10, noticeColor(dark), true, 'left', 'data review warning');
        if (footer)
          txt({ ...foot, w: footerWidth, ...(frame.unverifiedData ? {y:H - 0.29 * u} : {}) },
            footer, 11, 10, muted, false, 'left', 'source');
        if (frame.jump)
          txt(
            { ...foot, x: W - margin - 2.8 * u, w: 2.15 * u },
            frame.jump.label,
            11,
            10,
            accent,
            true,
            'right',
            'Navigation',
            frame.jump.slide,
          );
        txt(
          { ...foot, x: W - margin - 0.54 * u, w: 0.54 * u },
          String(n).padStart(2, '0'),
          12,
          10,
          muted,
          true,
          'right',
          'page',
        );
      } else {
        if (frame.jump) txt(box(W - margin - 2.8 * u, 0.045 * u, 2.8 * u, 0.34 * u),
          frame.jump.label, 12, 10, accent, true, 'right', 'Navigation', frame.jump.slide);
        for (const item of footerItems(story.title, frame.title, n, count, font, margin, width, H, muted, dark,
          footer, frame.unverifiedData, !!e.callout)) {
          txt(box(item.x, item.y, item.w, item.h), item.label, item.size, 10, item.color, !!item.bold,
            item.right ? 'right' : 'left', item.role);
        }
      }
    } catch (err) {
      const slide = (frame.sourceIndex ?? n - 1) + 1;
      signal.throwIfAborted();
      if (best && err instanceof Error && err.message.startsWith('Local graph layout timeout')) break;
      if (err instanceof BranchLabelError) {
        graphFailure = new SlideProblem('SLIDE_LAYOUT', slide,
          graphField + '[' + err.index + '].label', err.message, 'render');
        graphField = '';
        rejected.push(layout + ' · branch label');
        continue;
      }
      if (!(err instanceof Crowded) && !(err instanceof Error && err.message.startsWith('No clear route')))
        throw err;
      if (graphField && !graphFailure?.field.endsWith('].label')) graphFailure = new SlideProblem('SLIDE_LAYOUT', slide, graphField,
        'Shorten the node or branch text. Keep all steps and connections.', 'render');
      crowdedField = field;
      graphField = '';
      rejected.push(layout + ' · ' + (err instanceof Crowded ? 'insufficient room' : 'no clear route'));
      continue;
    }
    const commit = () => {
      const page = deck.addSlide({ masterName: role });
      page.background = { color: bg };
      draws.forEach((fn) => fn(page));
      page.addNotes([frame.speakerNotes, frame.evidence].filter(Boolean).join('\n'));
      frame.diagram = d;
      frame.placement = {
        layout:using ? 'architecture-'+using : layout,
        rejected,
        regions: boxes.map((b, i) => ({
          ...b,
          id: e.blocks[i].id!,
          kind: e.blocks[i].kind,
          refs: e.blocks[i].refs ?? [],
        })),
      };
    };
    const score = routeQuality(d.wires);

    if (!hasGraph || (using && !score.ambiguous && !score.crossings)) return commit();
    score.cost += graphPenalty(d, u);
    if (!measured && !branching && !twoWay && !score.crossings && !score.ambiguous)
      return best && !clearer(score, best.score) ? best.commit() : commit();
    const key = JSON.stringify([measured, d.wires.map(w => w.points)]);
    if (seenRoutes.has(key)) continue;
    seenRoutes.add(key);
    if (!best || clearer(score, best.score)) best = { score, commit };
    if (measured) measuredAlternatives++;
    else if (++alternatives >= (branching || twoWay ? 3 : 5)) break;
  }
  if (best) return best.commit();
  if (tableFailure) throw tableFailure;
  if (graphFailure) throw graphFailure;
  throw new SlideProblem('SLIDE_LAYOUT', (frame.sourceIndex ?? n - 1) + 1, crowdedField || 'exhibit',
    'No measured arrangement fits. Shorten the affected heading or move nonessential explanations to speaker notes. Preserve values and citations.', 'render');
}
