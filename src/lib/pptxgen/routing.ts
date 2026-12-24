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

// Only generate paths representable by one native connector. Each bend
// alternates axes, so moving an endpoint in an editor keeps the edge attached.
export function route(edges: ProcessEdge[], nodes: Map<number, Box>, area: Box, font: string, verticalLanes = false): Wire[] {
  // Route a two-way handoff as a pair before other branches consume its
  // ports. Return the wires in their authored order, even when Yes came first.
  if (verticalLanes) {
    const paired = edges.filter(e => edges.some(r => r.from === e.to && r.to === e.from));
    if (paired.length) {
      const ordered = [...paired, ...edges.filter(e => !paired.includes(e))];
      try {
        const result = routeOrdered(ordered, nodes, area, font, true);
        if (result.every(w => w.points.length <= 4))
          return edges.map(edge => result[ordered.indexOf(edge)]);
      } catch (error) {
        if (!(error instanceof Error && error.message.startsWith('No clear route'))) throw error;
      }
    }
  }
  let best=routeOrdered(edges,nodes,area,font,false);
  // Try scarce ports first on a second pass, then reverse the order.
  // Preserve the exact authored edges and directions on output.
  if(edges.length>2 && edges.length<=16 && crossingCount(best)){
    const degree=(n:number)=>edges.filter(v=>v.from===n||v.to===n).length;
    const priority=[...edges].sort((a,b)=>degree(b.from)+degree(b.to)-degree(a.from)-degree(a.to));
    for(const order of [priority,[...edges].reverse()]){
      try{
        const candidate=routeOrdered(order,nodes,area,font,false);
        if(crossingCount(candidate)<crossingCount(best))best=edges.map(e=>candidate[order.indexOf(e)]);
        if(!crossingCount(best))break;
      }catch{/* Only the optional alternative failed. */}
    }
  }
  return best;
}

function routeOrdered(edges: ProcessEdge[], nodes: Map<number, Box>, area: Box, font: string, verticalLanes: boolean) {
  const wires: Wire[] = [],
    boxes = [...nodes.values()],
    occupied: Box[] = [],
    labels: Box[] = [];
  const inside = (b: Box) =>
    b.x >= area.x - 0.001 &&
    b.y >= area.y - 0.001 &&
    b.x + b.w <= area.x + area.w + 0.001 &&
    b.y + b.h <= area.y + area.h + 0.001;
  const tracks = (axis: 'x' | 'y') => {
    const dim = axis === 'x' ? 'w' : 'h';
    return [
      area[axis] + 0.05,
      area[axis] + area[dim] - 0.05,
      ...boxes.flatMap((b) => [b[axis] - 0.14, b[axis] + b[dim] + 0.14]),
    ];
  };
  const xs = tracks('x'),
    ys = tracks('y');
  for (const [index, edge] of edges.entries()) {
    const from = nodes.get(edge.from)!,
      to = nodes.get(edge.to)!;
    let best: { score: number; wire: Wire } | undefined;
    const label = edge.label?.trim();
    const sizes = label ? [0.21, 0.4].flatMap(h => {
      const w = [0.55, 0.75, 0.95, 1.15, 1.4, 1.7, 2].find(width =>
        fit(label, font, width - 0.04, h, 11, 10, true));
      return w ? [{w,h}] : [];
    }) : [];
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
          if (p.w < 0.001 ? q.w < 0.001 : q.w >= 0.001) return;
          score += 6;
        }
      if (best && score >= best.score) return;
      let labelBox: Box | undefined;
      if (label) {
        // Keep labels adjacent to their own segment, clear of all wires and text.
        placement: for (const {w: lw, h: lh} of sizes) {
          for (const p of [...path].sort((a, b) => b.w - a.w)) {
            for (const side of [-1, 1]) {
              const b = {
                x: p.w > 0.001 ? p.x + (p.w - lw) / 2 : p.x + (side === 1 ? 0.055 : -lw - 0.055),
                y: p.w > 0.001 ? p.y + (side === 1 ? 0.035 : -lh - 0.035) : p.y + (p.h - lh) / 2,
                w: lw,
                h: lh,
              };
              if (inside(b) && ![...boxes, ...occupied, ...path, ...labels].some((q) => overlap(b, q, 0.025))) {
                labelBox = b;
                break placement;
              }
            }
          }
        }
        if (!labelBox) return;
      }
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
    occupied.push(...segments(wire.points));
    if (wire.labelBox) labels.push(wire.labelBox);
  }
  return wires;
}

// Compare complete routings, since avoiding a crossing on one wire can
// force a worse crossing on a later branch.
export function crossingCount(wires: Wire[]) {
  let total = 0;
  const prior: Box[] = [];
  for (const wire of wires) {
    const current = segments(wire.points);
    for (const segment of current)
      for (const other of prior)
        if (segment.w < 0.001 !== other.w < 0.001 && overlap(segment, other)) total++;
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
