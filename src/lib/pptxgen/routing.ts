import type { ProcessEdge } from '@/types/pptx-gen';
import { fit } from './measure';

export class BranchLabelError extends Error {
  constructor(readonly index: number) {
    super('Branch label needs more room. Shorten the outcome to one or two words.');
  }
}

export type Point = { x: number; y: number };
export type Box = Point & { w: number; h: number };
export type Wire = ProcessEdge & {
  name: string;
  start: number;
  end: number;
  points: Point[];
  labelBox?: Box;
};
export const overlap = (a: Box, b: Box, margin = 0) =>
  a.x < b.x + b.w + margin &&
  b.x < a.x + a.w + margin &&
  a.y < b.y + b.h + margin &&
  b.y < a.y + a.h + margin;
const bounds = (a: Point, b: Point) => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x),
  h: Math.abs(a.y - b.y),
});
const segments = (points: Point[]) => points.slice(1).map((p, i) => bounds(points[i], p));
const near = (a: number, b: number) => Math.abs(a - b) < 0.0001;
function ports(b: Box) {
  const x = b.x + b.w / 2,
    y = b.y + b.h / 2;
  // DrawingML orders the rectangle sites top, left, bottom and right.
  return [
    { x, y: b.y },
    { x: b.x, y },
    { x, y: b.y + b.h },
    { x: b.x + b.w, y },
  ];
}
function exits(port: number, a: Point, b: Point) {
  return [a.y - b.y, a.x - b.x, b.y - a.y, b.x - a.x][port] > 0.055;
}

// A valid label must project onto its own line and be clearly separated
// from other lines. Work in slide inches, including for the XML read-back.
function labelDistance(b: Box, s: Box) {
  const dx = Math.abs(b.x + b.w / 2 - s.x - s.w / 2);
  const dy = Math.abs(b.y + b.h / 2 - s.y - s.h / 2);
  const gap = Math.hypot(Math.max(0, dx - (b.w + s.w) / 2), Math.max(0, dy - (b.h + s.h) / 2));
  const overhang = s.w > s.h ? Math.max(0, dx - s.w / 2) : Math.max(0, dy - s.h / 2);
  return gap + overhang;
}

function labelCost(b: Box, own: Box[], others: Box[]) {
  let distance = Infinity,
    rival = Infinity;
  for (const s of own) distance = Math.min(distance, labelDistance(b, s));
  for (const s of others) rival = Math.min(rival, labelDistance(b, s));
  // Leave room for the stroke and the small coordinate rounding in DrawingML.
  if (distance < 0.015 || distance > 0.09 || rival < distance + 0.025) return 100;
  return Math.max(0, 0.16 - rival) * 15;
}

export function clearLabel(box: Box, own: Point[], others: Point[][]) {
  return labelCost(box, segments(own), others.flatMap(segments)) < 100;
}

// Overlapping starts or arrowheads on a two-way hub obscure which response
// goes with each request. A simple one-way fan-out remains valid.
export function sharedExchanges(wires: Wire[]) {
  const used = new Set<string>();
  let shared = 0;
  for (const w of wires) {
    if (!wires.some(other => other.from === w.to && other.to === w.from)) continue;
    for (const port of [w.from + ':' + w.start, w.to + ':' + w.end]) {
      if (used.has(port)) shared++;
      used.add(port);
    }
  }
  return shared;
}

export function routeQuality(wires: Wire[]) {
  const paths = wires.map((w) => segments(w.points));
  let ambiguous = 0,
    proximity = 0,
    length = 0,
    bends = 0;
  for (const [i, wire] of wires.entries()) {
    const path = paths[i];
    if (wire.labelBox) {
      const cost = labelCost(
        wire.labelBox,
        path,
        paths.flatMap((p, j) => (i === j ? [] : p)),
      );
      if (cost >= 100) ambiguous++;
      else proximity += cost;
    }
    bends += path.length - 1;
    for (const segment of path) length += segment.w + segment.h;
  }
  return { ambiguous, crossings: crossingCount(wires), cost: sharedExchanges(wires) * 8 + proximity + bends * 0.55 + length };
}
export function clearer(a: ReturnType<typeof routeQuality>, b: ReturnType<typeof routeQuality>) {
  return a.ambiguous !== b.ambiguous
    ? a.ambiguous < b.ambiguous
    : a.crossings !== b.crossings
      ? a.crossings < b.crossings
      : a.cost < b.cost - 0.001;
}

export const unclearBranches =
  'Separate each branch label from competing paths and place it beside its own arrow.';

// Only generate paths representable by one native connector. Each bend
// alternates axes, so moving an endpoint in an editor keeps the edge attached.
export function route(edges: ProcessEdge[], nodes: Map<number, Box>, area: Box, font: string, verticalLanes = false): Wire[] {
  // Route a two-way handoff as a pair before other branches consume its
  // ports. Return the wires in their authored order, even when Yes came first.
  let best: Wire[] | undefined;
  let quality: ReturnType<typeof routeQuality> | undefined;
  if (verticalLanes || edges.length <= 16) {
    const paired = edges.filter(e => edges.some(r => r.from === e.to && r.to === e.from));
    if (paired.length) {
      const ordered = [...paired, ...edges.filter(e => !paired.includes(e))];
      try {
        const result = routeOrdered(ordered, nodes, area, font, true);
        if (result.every(w => w.points.length <= 4)) {
          best = edges.map(edge => result[ordered.indexOf(edge)]);
          quality = routeQuality(best);
          if (verticalLanes && !quality.ambiguous && !quality.crossings) return best;
        }
      } catch (error) {
        if (error instanceof BranchLabelError) throw new BranchLabelError(edges.indexOf(ordered[error.index]));
        if (!(error instanceof Error && error.message.startsWith('No clear route'))) throw error;
      }
    }
  }
  // A greedy first pass can consume the only port available for a return.
  // Keep the authored error and edge order even when an alternate order wins.
  const branching = edges.some(e => e.label && edges.some(other => other !== e &&
    (other.from === e.from || (other.from === e.to && other.to === e.from))));
  let failure: unknown;
  const orders = [edges];
  if (edges.length >= 2 && edges.length <= 16) {
    const degree = (n: number) => edges.filter(v => v.from === n || v.to === n).length;
    const weight = (e: ProcessEdge) => degree(e.from) + degree(e.to) +
      (edges.some(r => r.from === e.to && r.to === e.from) ? 10 : 0) + (e.label ? 1 : 0);
    orders.push([...edges].sort((a,b) => weight(b) - weight(a)), [...edges].reverse());
  }
  for (const [index,order] of orders.entries()) {
    if (index && order.every((e,i) => edges[i] === e)) continue;
    try {
      const candidate = routeOrdered(order, nodes, area, font, false);
      const score = routeQuality(candidate);
      if (!quality || clearer(score, quality)) {
        quality = score;
        best = edges.map(e => candidate[order.indexOf(e)]);
      }
      if (!branching && !quality.crossings && !quality.ambiguous) break;
    } catch (error) {
      if (error instanceof BranchLabelError) throw new BranchLabelError(edges.indexOf(order[error.index]));
      if (!(error instanceof Error && error.message.startsWith('No clear route'))) throw error;
      failure ??= error;
    }
  }
  if (!best) throw failure;
  return best;
}

function routeOrdered(edges: ProcessEdge[], nodes: Map<number, Box>, area: Box, font: string, verticalLanes: boolean) {
  const wires: Wire[] = [],
    boxes = [...nodes.values()],
    occupied: Box[] = [],
    // On a rectangular group there are exactly four native connection sites.
    // A busy hub may fan out or converge on a single port, never mix directions.
    terminals = new Map<Box, { from?: number; to?: number }>(),
    labels: Box[] = [];
  const inside = (b: Box) =>
    b.x >= area.x - 0.001 &&
    b.y >= area.y - 0.001 &&
    b.x + b.w <= area.x + area.w + 0.001 &&
    b.y + b.h <= area.y + area.h + 0.001;
  const tracks = (axis: 'x' | 'y') => {
    const dim = axis === 'x' ? 'w' : 'h';
    return [...new Set([
      area[axis] + 0.05,
      area[axis] + area[dim] - 0.05,
      ...boxes.flatMap((b) => [b[axis] - 0.14, b[axis] + b[dim] + 0.14]),
    ])];
  };
  const hubs = new Set([...nodes.keys()].filter(id => edges.filter(e => e.from === id || e.to === id).length > 4));
  const xs = tracks('x'),
    ys = tracks('y');
  for (const [index, edge] of edges.entries()) {
    const from = nodes.get(edge.from)!,
      to = nodes.get(edge.to)!;
    let best: { score: number; wire: Wire } | undefined;
    const label = edge.label?.trim();
    // Prefer a readable label before trying the same routes with a tighter fit.
    const sizes: { w: number; h: number; reduced: boolean }[] = [];
    if (label) {
      for (const pt of [12, 10]) {
        for (const h of [0.21, 0.4]) {
          const w = [0.55, 0.75, 0.95, 1.15, 1.4, 1.7, 2].find(width =>
            fit(label, font, width - 0.04, h, pt, pt, true));
          if (w && !sizes.some(size => size.w === w && size.h === h)) sizes.push({ w, h, reduced: pt < 12 });
        }
      }
    }
    if (label && !sizes.length) throw new BranchLabelError(index);
    function consider(start: number, end: number, points: Point[]) {
      if (!exits(start, points[0], points[1]) || !exits(end, points.at(-1)!, points.at(-2)!)) return;
      // An elbow adjustment is a percentage of the endpoint span. Zero
      // spans collapse to a line on import. Choose another pair of ports.
      if (points.length >= 4 && (near(points[0].x, points.at(-1)!.x) || near(points[0].y, points.at(-1)!.y)))
        return;
      const path = segments(points);
      if (
        path.some(
          (s, i) =>
            !inside(s) ||
            s.w + s.h < 0.05 ||
            boxes.some(
              (b) => !((b === from && i === 0) || (b === to && i === path.length - 1)) && overlap(s, b, 0.04),
            ) ||
            labels.some((b) => overlap(s, b, 0.035)),
        )
      )
        return;
      let score = path.length * 0.41 + path.reduce((n, b) => n + b.w + b.h, 0);
      // A vertical return forced around the outside of both endpoints can lose
      // its bend offsets on an Impress save. Prefer one elbow on each handoff
      // so the side ports remain available for the return.
      if (verticalLanes && path.length > 2) score += (path.length - 2) * 2;
      // Importers can simplify multi-bend connectors to a single elbow.
      // Prefer paths that are clear even after that simplification.
      if (points.length === 5) {
        const a = points[0], b = points[4];
        const elbow = start % 2 ? { x: b.x, y: a.y } : { x: a.x, y: b.y };
        if (segments([a, elbow, b]).some(s => boxes.some(box =>
            box !== from && box !== to && overlap(s, box, 0.04)))) score += 30;
      }
      for (const p of path)
        for (const q of occupied) {
          if (!overlap(p, q, 0.04)) continue;
          if (p.w < 0.001 ? q.w < 0.001 : q.w >= 0.001) {
            const port = terminals.get(q);
            const shared = (p === path[0] && hubs.has(edge.from) && port?.from === edge.from) ||
              (p === path.at(-1) && hubs.has(edge.to) && port?.to === edge.to);
            if (!shared) return;
            score += 12;
            continue;
          }
          score += 6;
        }
      if (best && score >= best.score) return;
      let labelBox: Box | undefined;
      if (label) {
        // Keep labels adjacent to their own segment, clear of all wires and text.
        let penalty = Infinity;
        placement: for (const { w: lw, h: lh, reduced } of sizes) {
          for (const p of [...path].sort((a, b) => b.w - a.w)) {
            // A nearby elbow or another label may obstruct just the midpoint.
            for (const offset of [0.5, 0.25, 0.75])
              for (const side of [-1, 1]) {
                const b = {
                  x: p.w > 0.001 ? p.x + p.w * offset - lw / 2 : p.x + (side === 1 ? 0.055 : -lw - 0.055),
                  y: p.w > 0.001 ? p.y + (side === 1 ? 0.035 : -lh - 0.035) : p.y + p.h * offset - lh / 2,
                  w: lw,
                  h: lh,
                };
                if (
                  inside(b) &&
                  ![...boxes, ...occupied, ...path, ...labels].some((q) => overlap(b, q, 0.025))
                ) {
                  const cost =
                    labelCost(b, path, occupied) +
                    // Above the width cost of a small vertical label, below the cost of moving it off-center.
                    (reduced ? 0.08 : 0) +
                    (lh > 0.3 ? 0.6 : 0) +
                    (offset === 0.5 ? 0 : 0.12) +
                    Math.max(0, lw - p.w) * (p.w ? 1 : 0.25);
                  if (cost < penalty) {
                    labelBox = b;
                    penalty = cost;
                    if (cost === 0) break placement;
                  }
                }
              }
          }
        }
        if (!labelBox) return;
        score += penalty;
      }
      // A later branch must not steal a previously placed label.
      for (const b of labels)
        for (const s of path) {
          const gap = labelDistance(b, s);
          if (gap < 0.08) score += 10;
          else if (gap < 0.15) score += 0.8;
        }
      if (best && score >= best.score) return;
      best = {
        score,
        wire: { ...edge, name: 'Edge ' + edge.from + ' to ' + edge.to, start, end, points, labelBox },
      };
    }
    for (const [i, a] of ports(from).entries())
      for (const [j, b] of ports(to).entries()) {
        if (i % 2 === j % 2) {
          if (i % 2) {
            if (near(a.y, b.y)) consider(i, j, [a, b]);
            else
              for (const x of [(a.x + b.x) / 2, ...xs]) consider(i, j, [a, { x, y: a.y }, { x, y: b.y }, b]);
          } else {
            if (near(a.x, b.x)) consider(i, j, [a, b]);
            else
              for (const y of [(a.y + b.y) / 2, ...ys]) consider(i, j, [a, { x: a.x, y }, { x: b.x, y }, b]);
          }
        } else {
          consider(i, j, [a, i % 2 ? { x: b.x, y: a.y } : { x: a.x, y: b.y }, b]);
          if (near(a.x, b.x) || near(a.y, b.y) || (best && best.score < 3)) continue;
          for (const x of xs)
            for (const y of ys) {
              consider(
                i,
                j,
                i % 2
                  ? [a, { x, y: a.y }, { x, y }, { x: b.x, y }, b]
                  : [a, { x: a.x, y }, { x, y }, { x, y: b.y }, b],
              );
            }
        }
      }
    if (!best)
      throw Error(
        'No clear route for step ' + edge.from + ' to ' + edge.to + '. Shorten labels or split the workflow.',
      );
    const wire = best.wire;
    wires.push(wire);
    const path = segments(wire.points);
    terminals.set(path[0], {from: edge.from});
    terminals.set(path.at(-1)!, {...terminals.get(path.at(-1)!), to: edge.to});
    occupied.push(...path);
    if (wire.labelBox) labels.push(wire.labelBox);
  }
  return wires;
}

// Compare complete routings, since avoiding a crossing on one wire can
// force a worse crossing on a later branch.
export function crossingCount(wires: Wire[]) {
  let total = 0;
  // Ignore floating-point noise where several native connectors share a trunk endpoint.
  const prior: Box[] = [];
  for (const wire of wires) {
    const current = segments(wire.points);
    for (const segment of current)
      for (const other of prior)
        if (segment.w < 0.001 !== other.w < 0.001 && overlap(segment, other, -1e-7)) total++;
    prior.push(...current);
  }
  return total;
}

// PowerPoint elbow presets begin horizontally. Rotate a vertical-first
// path around its midpoint, accounting for the swapped axes before flipping.
export function connectorGeometry(wire: Wire) {
  const a = wire.points[0],
    b = wire.points.at(-1)!,
    n = wire.points.length - 1;
  const rotate = n > 1 && wire.start % 2 === 0;
  const dx = rotate ? b.y - a.y : b.x - a.x,
    dy = rotate ? a.x - b.x : b.y - a.y;
  const w = Math.abs(dx),
    h = Math.abs(dy);
  const adj: number[] = [];
  if (n >= 3)
    adj.push(Math.round((100000 * (rotate ? wire.points[1].y - a.y : wire.points[1].x - a.x)) / dx));
  if (n === 4)
    adj.push(Math.round((100000 * (rotate ? a.x - wire.points[2].x : wire.points[2].y - a.y)) / dy));
  if (adj.some((n) => !Number.isSafeInteger(n))) throw Error('Invalid connector adjustment.');
  return {
    x: (a.x + b.x - w) / 2,
    y: (a.y + b.y - h) / 2,
    w,
    h,
    rotate: rotate ? 5400000 : 0,
    flipH: dx < -0.0001,
    flipV: dy < -0.0001,
    preset: n === 1 ? 'straightConnector1' : 'bentConnector' + n,
    adj,
  };
}
