import type { Frame } from './storyboard';

type Box = { x: number; y: number; width: number; height: number };
type Layout = { strokes?: {x:number;y:number;u:number;v:number}[]; width: number; height: number; boxes: (Box & { text: string })[] };
type Point = { x: number; y: number };
type Stroke = { start: Point; end: Point; radius: number; name: string };
const all = (e: Document | Element, t: string) => Array.from(e.getElementsByTagName(t));
const compact = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u00ad\u200b]/gu, '');
const attr = (e: Element | undefined, k: string) => Number(e?.getAttribute(k) || 0);
const on = (e: Element, k: string) => ['1', 'true'].includes(e.getAttribute(k) ?? '');
const pt = (e: Element, k: string) => attr(e, k) / 12700;
const label = (e: Element) => all(e, 'p:cNvPr')[0]?.getAttribute('name') || 'Object';

// Clip a finite segment to the ink rectangle. Diagonal and elbow bounding
// boxes can cover perfectly valid text far away from the line itself.
function crosses({ start: a, end: b, radius: r }: Stroke, box: Box) {
  let lo = 0,
    hi = 1;
  for (const axis of ['x', 'y'] as const) {
    const min = box[axis] - r,
      max = box[axis] + (axis === 'x' ? box.width : box.height) + r;
    const delta = b[axis] - a[axis];
    if (!delta) {
      if (a[axis] < min || a[axis] > max) return false;
      continue;
    }
    const t = (min - a[axis]) / delta,
      u = (max - a[axis]) / delta;
    lo = Math.max(lo, Math.min(t, u));
    hi = Math.min(hi, Math.max(t, u));
    if (lo > hi) return false;
  }
  return true;
}

function strokes(e: Element, frame: Frame, t: Element, b: Box): Stroke[] {
  const preset = all(e, 'a:prstGeom')[0]?.getAttribute('prst');
  const line = all(e, 'a:ln')[0];
  const name = label(e);
  const radius = Math.max(0.3, attr(line, 'w') / 25400);
  const wire = frame.diagram?.wires.find((w) => w.name === name);
  // inspectDiagram independently verifies the native path against these points.
  if (wire && e.tagName === 'p:cxnSp') {
    const pts = wire.points.map((p) => ({ x: p.x * 72, y: p.y * 72 }));
    return pts.slice(1).map((end, i) => ({ start: pts[i], end, radius, name }));
  }
  const thin = preset === 'rect' && Math.min(b.width, b.height) <= 6 && Math.max(b.width, b.height) > 7;
  if (!thin && preset !== 'line' && preset !== 'straightConnector1') return [];
  const props = all(e, 'p:spPr')[0];
  if (thin && !all(props, 'a:solidFill').length) return [];
  if (!thin && line && all(line, 'a:noFill').length) return [];
  const angle = (attr(t, 'rot') * Math.PI) / 10800000,
    cx = b.x + b.width / 2,
    cy = b.y + b.height / 2;
  const dx = (thin && b.width < b.height ? 0 : b.width / 2) * (on(t, 'flipH') ? -1 : 1);
  const dy = (thin && b.height <= b.width ? 0 : b.height / 2) * (on(t, 'flipV') ? -1 : 1);
  const x = dx * Math.cos(angle) - dy * Math.sin(angle),
    y = dx * Math.sin(angle) + dy * Math.cos(angle);
  return [
    {
      start: { x: cx - x, y: cy - y },
      end: { x: cx + x, y: cy + y },
      radius: thin ? Math.min(b.width, b.height) / 2 : radius,
      name,
    },
  ];
}

// PDF.js positions horizontal strings at their baseline. Normalize to slide
// points before matching fragments to their PowerPoint text shape.
export function inspectVisuals(doc: Document, frame: Frame, width: number, height: number, layout?: Layout) {
  const issues: string[] = [],
    rules: Stroke[] = [];
  const textShapes: { name: string; value: string; box: Box }[] = [];
  for (const tag of ['p:sp', 'p:pic', 'p:graphicFrame', 'p:cxnSp']) {
    for (const e of all(doc, tag)) {
      const t = all(e, 'a:xfrm')[0] ?? all(e, 'p:xfrm')[0];
      if (!t) continue;
      const off = all(t, 'a:off')[0],
        ext = all(t, 'a:ext')[0];
      if (!off || !ext) continue;
      const box = { x: pt(off, 'x'), y: pt(off, 'y'), width: pt(ext, 'cx'), height: pt(ext, 'cy') };
      const { x, y, width: w, height: h } = box;
      if (
        tag !== 'p:cxnSp' &&
        (x < -1 || y < -1 || x + w > width + 1 || y + h > height + 1 || w < 0 || h < 0)
      )
        issues.push('Object outside the canvas. ' + label(e));
      if (tag === 'p:sp' || tag === 'p:cxnSp') rules.push(...strokes(e, frame, t, box));
      if (tag !== 'p:sp') continue;
      const value = compact(
        all(e, 'a:t')
          .map((v) => v.textContent)
          .join(''),
      );
      if (value) textShapes.push({ name: label(e), value, box });
    }
  }
  if (!layout) return issues;
  const sx = width / layout.width,
    sy = height / layout.height;
  if (frame.diagram?.wires.length) {
    for (const { x,y,u,v } of layout.strokes ?? []) {
      rules.push({start:{x:x*sx,y:height-y*sy},end:{x:u*sx,y:height-v*sy},
        name:'in rendered diagram',radius:0.35});
    }
  }
  const runs = layout.boxes
    .map((b) => ({
      x: b.x * sx,
      y: height - (b.y + 0.81 * b.height) * sy,
      width: b.width * sx,
      height: b.height * sy,
      value: compact(b.text),
    }))
    .filter((b) => b.value);
  const used = new Set<number>();
  for (const { value, box, name } of textShapes) {
    const candidates: { ids: number[]; score: number }[] = [];
    for (let i = 0; i < runs.length; i++) {
      if (used.has(i) || !value.startsWith(runs[i].value)) continue;
      let token = '';
      const ids: number[] = [];
      for (let j = i; j < runs.length && !used.has(j); j++) {
        token += runs[j].value;
        ids.push(j);
        if (!value.startsWith(token)) break;
        if (token === value) {
          const first = runs[i],
            last = runs[j];
          const x = Math.max(box.x - first.x, first.x + first.width - box.x - box.width, 0);
          candidates.push({
            ids,
            score: x + Math.abs(first.y + last.y + last.height - 2 * box.y - box.height) / 2,
          });
          break;
        }
      }
    }
    candidates.sort((a, b) => a.score - b.score);
    const match = candidates[0];
    if (!match || candidates[1]?.score === match.score) {
      issues.push('Cannot verify text placement for ' + name + '.');
      continue;
    }
    for (const i of match.ids) {
      used.add(i);
      const b = runs[i];
      if (
        b.x < box.x - 3 ||
        b.y < box.y - 4 ||
        b.x + b.width > box.x + box.width + 3 ||
        b.y + b.height > box.y + box.height + 4
      )
        issues.push('Text extends beyond its shape. ' + name);
    }
  }
  for (const b of runs) {
    // Ignore whitespace at the top and bottom of the font's line box.
    const ink = { ...b, y: b.y + b.height * 0.1, height: b.height * 0.77 };
    for (const rule of rules)
      if (crosses(rule, ink))
        issues.push('Line or underline ' + rule.name + ' intersects text “' + b.value.slice(0, 32) + '”.');
  }
  return issues;
}
