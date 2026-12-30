import { architectureRows, type Pattern } from '../design-library/architecture-patterns';
import type { Graph } from './planning';
import { split } from './regions';
import type { Box } from './routing';
import type { Design } from '../design-library/catalog';

type Tone = 'core' | 'service' | 'input' | 'data' | 'outside' | 'result';
const roleTone: Partial<Record<NonNullable<Graph['nodes'][number]['role']>, Tone>> = {
  decision: 'outside',
  database: 'data',
  output: 'result',
  input: 'input',
  document: 'outside',
};

export function architectureLayout(
  pattern: Pattern,
  graph: Graph,
  area: Box,
  u: number,
  spacing: Design['spacing'],
) {
  const rows = architectureRows(pattern, graph);
  if (!rows) return;
  const boxes: Box[] = [],
    tones: Tone[] = [];
  const stack = pattern === 'layered' || pattern === 'shared' || pattern === 'deployment';
  const flow = pattern === 'transaction' || pattern === 'operations';
  const space = spacing === 'open' ? 1.12 : spacing === 'compact' ? 0.88 : 1;
  const side = (stack ? 0.42 : flow && graph.edges.length >= graph.nodes.length ? 0.81 : 0.56) * space * u;
  const height = (flow ? 0.78 : 0.44) * space * u;
  const reserve = flow && graph.edges.length >= graph.nodes.length ? 0.56 * u : 0;
  const content = { ...area, y: area.y + reserve, h: area.h - 2 * reserve };
  const bands = split(
    content,
    rows.length,
    height,
    true,
    stack ? (rows.length === 4 ? [0.88, 1, 1, 1.12] : [1, 0.78, 1.22]) : undefined,
  );
  for (const [r, row] of rows.entries()) {
    const band = bands[r];
    const cells = split(band, flow ? rows[0].length : row.length, side);
    for (const [pos, i] of row.entries()) {
      const col = pos + cells.length - row.length;
      const node = graph.nodes[i];
      const cell = cells[col];
      if (cell.w < 1.28 * u || cell.h < 0.57 * u) return;
      boxes[i] = cell;
      const last = r === rows.length - 1;
      const tone = node.role && roleTone[node.role];
      if (stack && r === 1) tones[i] = 'core';
      else if (tone) tones[i] = tone;
      else if (pattern === 'pipelines')
        tones[i] = col === 0 ? 'core' : col === row.length - 1 ? 'result' : 'data';
      else if (flow) {
        if (i === 0) tones[i] = 'core';
        else if (i === graph.nodes.length - 1) tones[i] = 'result';
        else tones[i] = r ? 'data' : 'service';
      } else if (r === 0)
        tones[i] = pattern === 'layered' ? 'input' : pos === row.length - 1 ? 'service' : 'data';
      else tones[i] = last ? 'result' : 'service';
    }
  }
  // Offset the top site for a native return connector so its elbow
  // has a non-zero vertical extent after PowerPoint import.
  if (reserve && graph.edges.some((e) => e.to === graph.nodes[0].id)) {
    boxes[0].y += 0.15 * u;
    boxes[0].h -= 0.3 * u;
  }
  return { boxes, tones, pattern };
}

// A full-width service has one connection site on each edge. Share a
// horizontal trunk halfway between ranks so all outbound legs are aligned.
export function rankWires(
  pattern: Pattern,
  edges: import('@/types/pptx-gen').ProcessEdge[],
  nodes: Map<number, Box>,
): import('./routing').Wire[] | undefined {
  if (!['layered', 'shared', 'deployment'].includes(pattern) || edges.some((e) => e.label)) return;
  return edges.map((e) => {
    const a = nodes.get(e.from)!,
      b = nodes.get(e.to)!;
    const name = 'Edge ' + e.from + ' to ' + e.to;
    if (Math.abs(a.y - b.y) < 0.001) {
      const right = a.x < b.x;
      return {
        ...e,
        name,
        start: right ? 3 : 1,
        end: right ? 1 : 3,
        points: [
          { x: a.x + (right ? a.w : 0), y: a.y + a.h / 2 },
          { x: b.x + (right ? 0 : b.w), y: b.y + b.h / 2 },
        ],
      };
    }
    const p = { x: a.x + a.w / 2, y: a.y + a.h },
      q = { x: b.x + b.w / 2, y: b.y },
      y = (p.y + q.y) / 2;
    if (Math.abs(p.x - q.x) < 0.001) {
      const x = a.w > b.w ? p.x : q.x;
      p.x = x;
      q.x = x;
    }
    return {
      ...e,
      name,
      start: 2,
      end: 0,
      points: Math.abs(p.x - q.x) < 0.001 ? [p, q] : [p, { x: p.x, y }, { x: q.x, y }, q],
    };
  });
}
