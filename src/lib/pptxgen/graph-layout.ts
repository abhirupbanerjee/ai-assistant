import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import type { Graph } from './planning';
import type { Box } from './routing';

type Result = {
  width: number;
  height: number;
  children: (Box & { id: string; width: number; height: number })[];
};
const workerCode = `
const {workerData,parentPort}=require('node:worker_threads')
const ELK=require(workerData.modulePath)
new ELK().layout(workerData.graph).then(result=>parentPort.postMessage(result))
`;
// Remove DFS return edges only from the ranking input. ELK's automatic
// cycle breaking can otherwise put the entry halfway through the process.
// The native router below receives the full, unmodified graph.
export function rankingEdges(spec: Graph) {
  const active = new Set<string>(),
    seen = new Set<string>(),
    returns = new Set<Graph['edges'][number]>();
  function visit(id: string) {
    if (seen.has(id)) return;
    seen.add(id);
    active.add(id);
    for (const edge of spec.edges) {
      if (edge.from !== id) continue;
      if (active.has(edge.to)) returns.add(edge);
      else visit(edge.to);
    }
    active.delete(id);
  }
  for (const n of spec.nodes) if (!spec.edges.some((e) => e.to === n.id)) visit(n.id);
  for (const n of spec.nodes) if (n.role === 'input') visit(n.id);
  for (const n of spec.nodes) visit(n.id);
  return spec.edges.filter((e) => !returns.has(e));
}
async function layout(spec: Graph, signal: AbortSignal) {
  signal.throwIfAborted();
  const graph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': spec.direction === 'down' ? 'DOWN' : 'RIGHT',
      'elk.spacing.nodeNode': '45',
      'elk.layered.spacing.nodeNodeBetweenLayers': spec.edges.some((e) => e.label) ? '97' : '52',
    },
    children: spec.nodes.map((_, i) => ({ id: 'n' + i, width: 130, height: 66 })),
    edges: rankingEdges(spec).map((e, i) => ({
      id: 'w' + i,
      sources: ['n' + spec.nodes.findIndex((n) => n.id === e.from)],
      targets: ['n' + spec.nodes.findIndex((n) => n.id === e.to)],
    })),
  };
  const modulePath = createRequire(process.cwd() + '/package.json').resolve('elkjs/lib/elk.bundled.js');
  const worker = new Worker(workerCode, {
    eval: true,
    resourceLimits: { maxOldGenerationSizeMb: 192 },
    workerData: { graph, modulePath },
  });
  return new Promise<Result>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    const timer = setTimeout(() => reject(Error('Local graph layout timeout. Split the diagram.')), 4500);
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(Error('Graph layout interrupted.'));
    });
  }).finally(() => worker.terminate());
}
// The ELK topology is independent of region size. Reuse it only inside
// one composition while trying alternate splits for the same block.
export function graphCache() {
  return new Map<Graph, Result>();
}
export async function positions(g: Graph, b: Box, signal: AbortSignal, cache = graphCache()) {
  signal.throwIfAborted();
  const vertical = g.direction === 'down';
  const count = g.nodes.length;
  if (
    count - 1 === g.edges.length &&
    g.nodes.slice(1).every((v, i) => g.edges.some((e) => e.from === g.nodes[i].id && e.to === v.id))
  ) {
    const gap = g.edges.some((e) => e.label) ? (vertical ? 0.58 : 1.28) : vertical ? 0.32 : 0.48;
    const w = vertical ? b.w : (b.w - gap * (count - 1)) / count,
      h = vertical ? (b.h - gap * (count - 1)) / count : Math.min(b.h, 1.85);
    return g.nodes.map((_, i) => ({
      x: b.x + (vertical ? 0 : i * (w + gap)),
      y: b.y + (vertical ? i * (h + gap) : (b.h - h) / 2),
      w,
      h,
    }));
  }
  const res = cache.get(g) ?? await layout(g, signal);
  cache.set(g, res);
  const dx = b.w / res.width,
    dy = Math.min(b.h / res.height, 2 / 66);
  return g.nodes.map((_, i) => {
    const v = res.children.find((e) => e.id === 'n' + i)!;
    return {
      x: b.x + v.x * dx,
      y: b.y + (b.h - res.height * dy) / 2 + v.y * dy,
      w: v.width * dx,
      h: v.height * dy,
    };
  });
}

// A compact alternative for a sequence of binary checks with return paths.
// Keep an early terminal below its parent, leaving the next rank available
// for the check. Only placement ignores back edges. The router still receives
// the complete graph with the original IDs and directions.
export function decisionPositions(g: Graph, area: Box) {
  if (g.direction === 'down' || g.nodes.length < 4 || g.nodes.length > 12) return;
  const edges = rankingEdges(g);
  if (edges.length === g.edges.length) return;
  const roots = g.nodes.filter((n) => !edges.some((e) => e.to === n.id));
  if (roots.length !== 1 || edges.length !== g.nodes.length - 1) return;
  const cells = new Map<string, { col: number; row: number }>();
  const children = (id: string) => edges.filter((e) => e.from === id).map((e) => e.to);
  function place(id: string, col: number, row: number): boolean {
    const next = children(id);
    if (next.length > 2) return false;
    cells.set(id, { col, row });
    if (next.length < 2) return !next.length || place(next[0], col + 1, row);
    const stop = next.find((child) => !g.edges.some((e) => e.from === child));
    const check = next.find((child) => children(child).length === 2);
    if (stop && check) {
      cells.set(id, { col, row: 0 });
      cells.set(stop, { col, row: 1 });
      return place(check, col + 1, 0.5);
    }
    return place(next[0], col + 1, 0) && place(next[1], col + 1, 1);
  }
  if (!place(roots[0].id, 0, 0.5) || cells.size !== g.nodes.length) return;
  const byColumn = new Map<number, number[]>();
  for (const { col, row } of cells.values()) {
    const used = byColumn.get(col) ?? [];
    if (used.includes(row) || (used.length && (row === 0.5 || used.includes(0.5)))) return;
    byColumn.set(col, [...used, row]);
  }
  const pitch = area.w / byColumn.size,
    w = pitch * 0.6,
    h = Math.min(1.15, area.h * 0.29);
  return g.nodes.map((n) => {
    const { col, row } = cells.get(n.id)!;
    return {
      x: area.x + (col + 0.5) * pitch - w / 2,
      y: area.y + area.h * (0.205 + 0.59 * row) - h / 2,
      w,
      h,
    };
  });
}

// A long run of layers can compress even the first node below the minimum
// width. Fold the authored order into rows, alternating direction so the
// last node of one row is above the first node of the next. The normal
// router still checks every original edge, label and endpoint.
export function foldedPositions(g: Graph, area: Box, scale: number, wideNodes = false) {
  const count = g.nodes.length;
  // A dense, labelled run can fit in three rows but fail in two because
  // its longest word is wider than a column. Keep the same height/width
  // floors and let the normal text fitter verify every label and detail.
  const limit = Math.max(2, Math.floor(area.w / (2.35 * scale)));
  const columns = Math.min(Math.ceil(count / 2), wideNodes ? Math.max(2, limit - 1) : limit);
  const rows = Math.ceil(count / columns);
  const labelled = g.edges.some(edge => edge.label);
  const dx = (labelled ? 1.12 : 0.45) * scale;
  const dy = (labelled ? 0.58 : 0.36) * scale;
  const w = (area.w - (columns - 1) * dx - 0.36 * scale) / columns;
  const h = (area.h - (rows - 1) * dy - 0.36 * scale) / rows;
  return g.nodes.map((_, i) => {
    const row = Math.floor(i / columns), col = i % columns;
    return {
      x: area.x + 0.18 * scale + (row % 2 ? columns - 1 - col : col) * (w + dx),
      y: area.y + 0.18 * scale + row * (h + dy),
      w, h,
    };
  });
}
