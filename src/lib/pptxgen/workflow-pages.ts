import { validatedWorkflow } from './diagram';
import type { Frame, Story } from './storyboard';
import { capabilities } from './features';
import type { Graph } from './planning';
import { SlideProblem } from './problem';
import { addHints } from './text-hint';

export function exportedLimits(pages: Frame[]): [number, number][] {
  return pages.flatMap((p): [number, number][] =>
    p.workflowPart?.section === 0 && p.sourceIndex !== undefined
      ? [[p.sourceIndex + 1, p.workflowPart.limit]]
      : [],
  );
}

function graphOf(s: Frame): Graph | undefined {
  if (s.exhibit) {
    if (!Array.isArray(s.exhibit.blocks)) return;
    const graphs = s.exhibit.blocks.filter((b) => b.kind === 'graph');
    if (graphs.length === 1 && !graphs[0].refs?.length) return graphs[0];
    return;
  }
  if (s.type !== 'process' && s.type !== 'swimlane') return;
  const d = validatedWorkflow(s);
  if (!d?.edges || s.mermaid || s.content || d.showArrows === false || d.steps.length > 24) return;
  return {
    kind: 'graph',
    nodes: d.steps.map((step) => ({
      id: 'n' + step.number,
      label: step.title,
      icon: step.icon,
      role: step.kind,
      detail:
        [d.showNumbers === false ? undefined : 'Step ' + step.number, step.lane, step.description]
          .filter(Boolean)
          .join(' · ') || undefined,
    })),
    edges: d.edges.map((e) => ({ from: 'n' + e.from, to: 'n' + e.to, label: e.label })),
  };
}

// Each source owns all its outgoing edges, including rework loops. Shared
// endpoints repeat as linked transitions, never as detached half-connectors.
function partition(graph: Graph, cap: number) {
  const pending = new Set(
    graph.nodes.filter((n) => graph.edges.some((e) => e.from === n.id)).map((n) => n.id),
  );
  const groups: Set<string>[] = [];
  while (pending.size) {
    const owners = new Set<string>(),
      visible = new Set<string>();
    for (;;) {
      let best: string | undefined,
        cost = Infinity;
      for (const id of pending) {
        const next = graph.edges.filter((e) => e.from === id).map((e) => e.to);
        const size = new Set([...visible, id, ...next]).size;
        if (size > cap || (visible.size && !visible.has(id) && !next.some((n) => visible.has(n)))) continue;
        // Start in authored order, then prefer a continuation over a new entry.
        const score = visible.size ? size + (visible.has(id) ? 0 : cap) : 0;
        if (score < cost) {
          cost = score;
          best = id;
        }
      }
      if (best === undefined) break;
      owners.add(best);
      pending.delete(best);
      visible.add(best);
      for (const e of graph.edges) if (e.from === best) visible.add(e.to);
    }
    if (!owners.size || groups.length === 10) return;
    groups.push(owners);
  }
  return groups.length > 1 ? groups : undefined;
}

export type WorkflowPart = { section: number; limit: number; destinations?: Map<string, number> };
export function workflowPages(s: Frame, cap: number, first: number): Frame[] | undefined {
  const graph = graphOf(s);
  if (!graph || graph.nodes.length < 6 || graph.nodes.length > 24) return;
  if (graph.nodes.some((n) => !graph.edges.some((e) => e.from === n.id || e.to === n.id))) return;
  const groups = partition(graph, cap);
  if (!groups) return;
  const owner = new Map<string, number>();
  groups.forEach((group, i) => group.forEach((id) => owner.set(id, i + 1)));
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const items = groups.map((group, i) => {
    const labels = [...group].map((id) => nodes.get(id)!.label);
    return { label: labels.join(' · '), slide: first + i + 1 };
  });
  const id = s.exhibit?.id ?? 'slide-' + (s.sourceIndex! + 1);
  const blocks = s.exhibit?.blocks.filter((b) => b.kind !== 'graph') ?? [];
  const columns = items.length > 5 && !blocks.length ? 2 : 1;
  const lists = Array.from({ length: columns }, (_, i) => ({
    kind: 'list' as const,
    id: id + '-index-' + i,
    items: items
      .slice(i * Math.ceil(items.length / columns), (i + 1) * Math.ceil(items.length / columns))
      .map((it, j) => ({ ...it, label: i * Math.ceil(items.length / columns) + j + 1 + '. ' + it.label })),
  }));
  const { processData, swimlaneData, layout, reviewStyle, ...base } = s;
  const overview: Frame = {
    ...base,
    type: 'exhibit',
    workflowPart: { section: 0, limit: cap },
    exhibit: {
      ...s.exhibit,
      id,
      version: 1,
      role: 'body',
      layout: 'auto',
      weights: undefined,
      blocks: [...lists, ...blocks],
    },
  };
  const details = groups.map((group, i): Frame => {
    const edges = graph.edges.filter((e) => group.has(e.from));
    const visible = new Set(edges.flatMap((e) => [e.from, e.to]));
    const destinations = new Map<string, number>();
    const part: Graph = {
      ...graph,
      direction: undefined,
      edges,
      nodes: graph.nodes
        .filter((n) => visible.has(n.id))
        .map((node) => {
          const target = owner.get(node.id);
          if (!target || group.has(node.id)) return node;
          destinations.set(node.id, first + target);
          return { ...node, role: undefined, detail: 'See part ' + target };
        }),
    };
    // Keep the correction step beside its return target when the
    // decision and its two immediate neighbours form a short cycle.
    for (let j = 1; j < part.nodes.length - 1; j++) {
      const [a, b, c] = part.nodes.slice(j - 1, j + 2);
      const linked = (from: string, to: string) => edges.some((e) => e.from === from && e.to === to);
      if (b.role === 'decision' && linked(a.id, b.id) && linked(b.id, c.id) && linked(c.id, a.id)) {
        part.nodes.splice(j, 2, c, b);
        j++;
      }
    }
    return {
      ...base,
      type: 'exhibit',
      workflowPart: { section: i + 1, limit: cap, destinations },
      title: s.title + ' · Part ' + (i + 1),
      description: undefined,
      jump: { label: 'Overview', slide: first },
      exhibit: { version: 1, id: id + '-part-' + (i + 1), role: 'diagram', blocks: [part] },
    };
  });
  return [overview, ...details];
}

// Attempt only after ordinary layout retries. Use bounded retries and
// fall back to the original protected guide if a part or page budget fails.
export function retryWorkflow(
  story: Story,
  targets: number[],
  splits: Map<number, number>,
  hints: Set<number>,
  error: unknown,
) {
  if (!capabilities.graphs || story.legacyPagination || story.slides.some((s) => s.type === 'image'))
    return false;
  if (error instanceof SlideProblem && error.field === 'pagination' && splits.size) {
    const last = [...splits.keys()].reverse().find((n) => targets.includes(n));
    if (last === undefined) return false;
    splits.delete(last);
    return addHints(story, hints, [last]);
  }
  for (const n of targets) {
    const s = story.slides[n - 1];
    if (
      !s ||
      hints.has(n) ||
      s.revisionGuide ||
      s.capture ||
      s.exhibit?.required?.length ||
      s.exhibit?.blocks.some((b) => 'items' in b && b.items.some((i) => i.slide))
    )
      continue;
    const cap = splits.get(n);
    if (!cap && splits.size >= 8) continue;
    const graph = graphOf(s);
    if (!graph || graph.nodes.length < 6 || graph.nodes.length > 24) continue;
    for (const limit of cap ? [5, 4] : [6, 5, 4]) {
      if (cap && limit >= cap) continue;
      if (partition(graph, limit)) {
        splits.set(n, limit);
        return true;
      }
    }
    if (cap) {
      splits.delete(n);
      return addHints(story, hints, [n]);
    }
  }
  return false;
}
