import type { Graph } from '../pptxgen/planning';

// The same closed vocabulary drives author guidance, rendering and CHAMP.
// No gallery content, external slide IDs or tenant text is used in prompts.
export const benchmarks = {
  layered: {
    name: 'Layered solution architecture',
    structure:
      'Connect 2–4 entry points to a shared application, then 2–4 services, each optionally with one dependency.',
    check:
      'Trace each entry through the shared layer. Keep each dependency under its service and explain shared controls.',
  },
  transaction: {
    name: 'End-to-end transaction',
    structure:
      'Order 4–10 connected steps from request through checks and execution to response. Add supported return edges with labels.',
    check:
      'Trace one identifier through the response. Distinguish success, rejection and retry without losing a branch.',
  },
  pipelines: {
    name: 'Parallel data pipelines',
    structure:
      'Use 2–4 independent paths of 2–5 equal stages. Put stage names in the graph title separated by arrows (→).',
    check:
      'Compare every source at the same stages. Do not join independent records. Identify verification or rejection rules.',
  },
  operations: {
    name: 'Operational workflow',
    structure:
      'Order 4 to 8 steps from trigger through worker checks to result. State recovery responsibility in the callout.',
    check:
      'Verify execution order, ownership and the failure or recovery rule. A repeated action must be unambiguous.',
  },
  shared: {
    name: 'Shared service architecture',
    structure: 'Link 2–4 approval steps to one shared service, then 2–5 consumers.',
    check:
      'Distinguish approval from distribution. Identify what each consumer receives and who controls changes.',
  },
  deployment: {
    name: 'Deployment topology',
    structure: 'Link 2–4 ingress components to a network or runtime boundary, then 2–5 dependencies.',
    check:
      'Separate network entry, runtime, storage and optional dependencies. State the persistence or recovery implication.',
  },
} as const;
export type Pattern = keyof typeof benchmarks;
export const viewPatterns = {
  'solution-overview': 'layered',
  'system-context': 'layered',
  'service-architecture': 'shared',
  'integration-architecture': 'operations',
  'data-architecture': 'pipelines',
  'deployment-architecture': 'deployment',
  'security-architecture': 'transaction',
  'solution-design': 'transaction',
} as const satisfies Record<string, Pattern>;
export function patternFor(id?: string) {
  return id && Object.hasOwn(viewPatterns, id) ? viewPatterns[id as keyof typeof viewPatterns] : undefined;
}

export function benchmarkFor(id: string) {
  const key = patternFor(id);
  if (!key) return;
  const { name, structure, check } = benchmarks[key];
  return {
    key,
    name,
    rubric: [
      name,
      structure,
      check,
      'Check the subtitle, role colours, readable labels, arrow direction and operational takeaway. Reject missing links or unsupported claims.',
    ].join(' '),
  };
}

// Only place nodes when the supplied links support the layout. A mismatch
// leaves all labels and links to the existing general-purpose graph renderer.
export function architectureRows(pattern: Pattern, g: Graph): number[][] | undefined {
  const count = g.nodes.length;
  const ids = new Map(g.nodes.map((n, i) => [n.id, i]));
  const targets = g.nodes.map(() => [] as number[]);
  const incoming = g.nodes.map(() => 0);
  for (const e of g.edges) {
    const a = ids.get(e.from),
      b = ids.get(e.to);
    if (a === undefined || b === undefined || a === b) return;
    targets[a].push(b);
    incoming[b]++;
  }
  const indices = g.nodes.map((_, i) => i);
  const roots = indices.filter((i) => !incoming[i]);
  const walk = (root: number) => {
    const chain = [root];
    while (targets[chain.at(-1)!].length === 1) {
      const next = targets[chain.at(-1)!][0];
      if (chain.includes(next)) break;
      chain.push(next);
    }
    return chain;
  };
  if (pattern === 'pipelines') {
    const rows = roots.map(walk);
    if (
      rows.length < 2 ||
      rows.length > 4 ||
      rows[0].length < 2 ||
      rows[0].length > 5 ||
      rows.some((row) => row.length !== rows[0].length || targets[row.at(-1)!].length) ||
      new Set(rows.flat()).size !== count ||
      rows.flat().length !== count
    )
      return;
    return rows;
  }
  if (pattern === 'layered') {
    if (roots.length < 2 || roots.length > 4 || roots.some((r) => targets[r].length !== 1)) return;
    const hub = targets[roots[0]][0],
      services = targets[hub];
    if (roots.some((r) => targets[r][0] !== hub) || services.length < 2 || services.length > 4) return;
    const rows = [roots, [hub], services];
    if (services.every((i) => targets[i].length === 1)) rows.push(services.map((i) => targets[i][0]));
    if (
      rows.flat().length === count &&
      new Set(rows.flat()).size === count &&
      rows.at(-1)!.every((i) => !targets[i].length)
    )
      return rows;
    return;
  }
  if (pattern === 'shared' || pattern === 'deployment') {
    if (roots.length !== 1) return;
    const chain = walk(roots[0]),
      hub = chain.pop()!,
      leaves = targets[hub];
    if (
      chain.length >= 2 &&
      chain.length <= 4 &&
      leaves.length >= 2 &&
      leaves.length <= 5 &&
      leaves.every((i) => !targets[i].length) &&
      new Set([...chain, hub, ...leaves]).size === count &&
      chain.length + 1 + leaves.length === count
    )
      return [chain, [hub], leaves];
    return;
  }
  if (
    count < 4 ||
    count > (pattern === 'operations' ? 8 : 10) ||
    !indices.slice(1).every((i) => targets[i - 1].includes(i))
  )
    return;
  const cut = Math.ceil(count / 2);
  return [indices.slice(0, cut), indices.slice(cut).reverse()];
}
