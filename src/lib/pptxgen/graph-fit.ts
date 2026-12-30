import type { Graph } from './planning';
import type { Box } from './routing';
import { lines } from './measure';
import type { Diagram } from './diagram';

// A recovered process keeps its number separate from the title. Semantic
// review uses the exact title to identify each end of an exported connector.
export function inlineNumber(node: Graph['nodes'][number]) {
  const value = /^Step (\d+)$/.exec(node.detail ?? '')?.[1];
  return value && node.id === 'n' + value ? value + '.' : undefined;
}

export function preferredTitle(scale: number) {
  return Math.max(15, Math.round(17 * scale));
}

// Keep equal-sized peers. Cost is bounded by the number of nodes and a small
// range of widths. Never use a smaller font to manufacture a compact option.
function sizeFor(g: Graph, font: string, maxWidth: number, scale: number, numbered: boolean) {
  const pt = preferredTitle(scale);
  const detailPt = Math.max(11, Math.round(14 * scale));
  const padding = 0.19 * scale;
  const base = Math.min(maxWidth, 1.75 * scale + 0.4);
  const limit = Math.min(maxWidth, 2.65 * scale + 0.45);
  let best: { w: number; h: number; cost: number } | undefined;
  for (let i = 0; i <= 10; i++) {
    const w = base + (i * (limit - base)) / 10;
    let h = Math.max(0.68, 0.8 * scale);
    let wraps = 0;
    for (const node of g.nodes) {
      const number = numbered && inlineNumber(node);
      const width = w - padding - (number ? 0.36 : 0) - (node.icon ? 0.31 * scale : 0);
      const title = lines(node.label, font, pt, width, true);
      const detail = node.detail && !number ? lines(node.detail, font, detailPt, width) : [];
      if (!title || !detail) {
        h = Infinity;
        break;
      }
      wraps += title.length - 1;
      h = Math.max(h, 0.13 * scale + 0.09 + ((title.length * pt + detail.length * detailPt) * 1.24) / 72);
    }
    const cost = w + h * 1.6 + (1.8 * wraps) / g.nodes.length;
    if (Number.isFinite(cost) && (!best || cost < best.cost)) best = { w, h, cost };
    if (base === limit) break;
  }
  return best;
}

// Reuse the topology solver's order. Only move ranks and their peers;
// the native router still has to find ports and room for every branch label.
export function measuredPositions(
  g: Graph,
  area: Box,
  original: Box[],
  font: string,
  scale: number,
  folded: boolean,
  vertical: boolean,
  numbered = false,
  architecture = false,
) {
  const root =
    !g.direction &&
    !folded &&
    g.nodes.length >= 3 &&
    g.nodes.length <= 5 &&
    g.edges.length === g.nodes.length - 1 &&
    new Set(g.edges.map((e) => e.to)).size === g.edges.length
      ? g.nodes.find((n) => g.edges.every((e) => e.from === n.id))
      : undefined;
  const levels = new Map<number, number[]>();
  const byRow = !!root || folded || vertical;
  original.forEach((b, i) => {
    const key = root ? Number(g.nodes[i] !== root) : Math.round(1000 * (byRow ? b.y : b.x));
    const rank = levels.get(key) ?? [];
    rank.push(i);
    levels.set(key, rank);
  });
  const ranks = [...levels.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, rank]) => {
      if (!root) rank.sort((a, b) => (byRow ? original[a].x - original[b].x : original[a].y - original[b].y));
      return rank;
    });
  const peers = Math.max(...ranks.map((rank) => rank.length));
  const cols = byRow ? peers : ranks.length,
    rows = byRow ? ranks.length : peers;
  const labels = g.edges.some((e) => e.label);
  const dx = labels ? (byRow ? 0.74 : 1.1) : 0.34;
  const dy = labels ? 0.58 : 0.36;
  const width = (area.w - (cols - 1) * dx - 0.2) / cols;
  if (width < 1.05 * scale) return;
  const size = sizeFor(g, font, width, scale, numbered);
  if (!size) return;
  // Give architecture diagrams room for a symbol above each component.
  // Keep the original candidate when additional height would crowd a row.
  const w = architecture ? Math.max(size.w, Math.min(width, 2.75 * scale)) : size.w;
  const maxHeight = (area.h - (rows - 1) * dy - 0.34) / rows;
  const h = architecture && g.nodes.some(n => n.icon)
    ? Math.max(size.h, Math.min(1.46 * scale, maxHeight))
    : size.h;
  if (rows * h + (rows - 1) * dy + 0.12 > area.h) return;
  const pitchX = Math.min(
    w + Math.max(dx, (labels ? 1.45 : 0.6) * scale),
    (area.w - w - 0.2) / Math.max(1, cols - 1),
  );
  const pitchY = Math.min(
    h + Math.max(dy, (labels ? 1.5 : 0.96) * scale),
    (area.h - h - 0.12) / Math.max(1, rows - 1),
  );
  const boxes: Box[] = [];
  ranks.forEach((rank, i) =>
    rank.forEach((id, j) => {
      const level = i - (ranks.length - 1) / 2;
      // Keep the turn between folded rows vertical, even on a short last row.
      const peer = folded
        ? j - (peers - 1) / 2 + (i % 2 ? peers - rank.length : 0)
        : j - (rank.length - 1) / 2;
      boxes[id] = {
        x: area.x + (area.w - w) / 2 + pitchX * (byRow ? peer : level),
        y: area.y + (area.h - h) / 2 + pitchY * (byRow ? level : peer),
        w,
        h,
      };
    }),
  );
  return boxes;
}

// Soft penalties in the same units as route length. Ambiguity and crossings
// are compared first, independently of this score. Use the actual fitted text.
export function graphPenalty(d: Diagram, scale: number) {
  let penalty = 0;
  const target = preferredTitle(scale);
  const nodes = d.parts.filter((p) => p.name.includes(' node title '));
  for (const title of nodes) {
    const b = d.groups.get(title.group!)!;
    const pt = title.size!;
    const extra = d.parts.find((p) => p.group === title.group && p.name.includes(' node detail '));
    const wrapped = lines(title.text!, d.font, pt, title.w, true)?.length ?? 1;
    const detail = extra ? (lines(extra.text!, d.font, extra.size!, extra.w)?.length ?? 1) * extra.size! : 0;
    const height = Math.max(0.72, ((pt * wrapped + detail) * 1.24) / 72 + 0.26);
    penalty += Math.max(0, b.h - height) * 4 + Math.max(0, b.w - 2.65 * scale - 0.45);
    penalty += Math.max(0, target - pt) * 0.7 + (wrapped - 1) * 0.35;
  }
  // A straight column or row of outcomes reads more naturally than a
  // staggered fan. Count distances between centers, independent of direction.
  const branches = new Map<number, Box[]>();
  for (const wire of d.wires) {
    const targetBox = d.groups.get('Step ' + wire.to);
    if (!targetBox) continue;
    const peers = branches.get(wire.from) ?? [];
    peers.push(targetBox);
    branches.set(wire.from, peers);
  }
  for (const peers of branches.values()) {
    if (peers.length < 2) continue;
    const xs = peers.map((b) => b.x + b.w / 2);
    const ys = peers.map((b) => b.y + b.h / 2);
    penalty += Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  }
  return penalty;
}
