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
    edges: spec.edges.map((e, i) => ({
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

// A long run of layers can compress even the first node below the minimum
// width. Fold the authored order into rows, alternating direction so the
// last node of one row is above the first node of the next. The normal
// router still checks every original edge, label and endpoint.
export function foldedPositions(g: Graph, area: Box, scale: number) {
  const count = g.nodes.length;
  const columns = Math.min(Math.ceil(count / 2), Math.max(2, Math.floor(area.w / (2.35 * scale))));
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
