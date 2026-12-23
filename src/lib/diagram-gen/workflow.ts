// This conservative subset is also used for editable slides. Keep all helpers
// local: the offline viewer runs the same function without imports. Unsupported
// syntax, ambiguous topology or labels that cannot fit stay with Mermaid.
export function workflowLayout(
  code: string,
  available: number,
  measure: (s: string) => number,
  landscape = false,
) {
  if (code.length > 10000) return;
  const [header, ...lines] = code
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!/^(flowchart|graph)\s+(TD|TB|LR)$/i.test(header) || lines.length > 100) return;
  type Node = {
    id: string;
    label: string;
    question: boolean;
    role: string;
    x: number;
    y: number;
    w: number;
    h: number;
    lines: string[];
  };
  type Point = { x: number; y: number };
  type Edge = { from: Node; to: Node; label: string; points: Point[]; tag?: Point };
  const nodes = new Map<string, Node>(),
    roles = new Map<string, string>(),
    edges: Edge[] = [];
  let fixed = false;
  function node(s: string) {
    const m = /^([a-zA-Z_]\w*)(?:\[([^\[\]]+)\]|\{([^{}]+)\})?$/.exec(s.trim());
    if (!m) return;
    const [, id, box, q] = m,
      prev = nodes.get(id);
    if (prev && !box && !q) return prev;
    // Mermaid also uses brackets for cylinders and slanted boxes.
    if (box && /^[(/\\]/.test(box)) return;
    const label = (box ?? q ?? id).replace(/^"([^"]+)"$/, '$1').trim();
    if (!label || /["<>;`]|&\w+;|#\w+;|\\/.test(label) || label.length > 90) return;
    if (prev) return prev.label === label && prev.question === !!q ? prev : undefined;
    const n: Node = { id, label, question: !!q, role: '', x: 0, y: 0, w: 0, h: 0, lines: [] };
    nodes.set(id, n);
    return n;
  }
  for (const line of lines) {
    if (line === '%% layout fixed') {
      fixed = true;
      continue;
    }
    if (line === '%% layout original') return;
    const r = /^%%\s+role\s+(\w+)\s+(checkpoint|success|failure)$/.exec(line);
    if (r) {
      if (roles.has(r[1])) return;
      roles.set(r[1], r[2]);
      continue;
    }
    if (line.startsWith('%%')) continue;
    if (
      /\b(?:style|classDef|subgraph|linkStyle|click|direction)\s/i.test(line.trimStart().split(/[\[{]/, 1)[0])
    )
      return;
    const [first, ...rest] = line.split(/\s*-->\s*/);
    let from = node(first);
    if (!from) return;
    for (const step of rest) {
      const m = /^(?:\|([^|]+)\|\s*)?(.+)$/.exec(step);
      if (!m || (m[1] && (measure(m[1]) > 35 || /["<>&]/.test(m[1])))) return;
      const to = node(m[2]);
      if (!to || from === to || nodes.size > 30 || edges.length >= 40) return;
      edges.push({ from, to, label: m[1] ?? '', points: [] });
      from = to;
    }
  }
  const list = [...nodes.values()];
  if (!edges.length || list.length > 30 || [...roles.keys()].some((id) => !nodes.has(id))) return;
  const outgoing = (n: Node) => edges.filter((e) => e.from === n);
  const incoming = (n: Node) => edges.filter((e) => e.to === n);
  const entry = list.filter((n) => !incoming(n).length);
  if (entry.length > 1) return;
  const first = entry[0] ?? list[0];
  const small = available < 520;
  const gap = 48,
    padding = 10;
  const compact = available >= 700 && available < 1000 && edges.length > list.length;
  const col = compact
    ? Math.max(146, Math.floor((available - 182) / 4))
    : Math.max(148, Math.min(198, Math.floor((available - 42) / 2)));
  const lr = /LR$/i.test(header);
  const linear =
    edges.length === list.length - 1 && list.every((n) => outgoing(n).length <= 1 && incoming(n).length <= 1);
  if (lr && !linear) return;
  for (const n of list) {
    n.role = roles.get(n.id) ?? '';
    const max = linear && small ? Math.max(170, available - 36) : col;
    const limit = max - 18;
    for (const w of n.label.split(/\s+/)) {
      if (measure(w) > limit && measure(w) > max - 8) return;
      const last = n.lines.length - 1;
      if (last >= 0 && measure(n.lines[last] + ' ' + w) <= limit) n.lines[last] += ' ' + w;
      else n.lines.push(w);
    }
    if (n.lines.length > 4) return;
    n.w = Math.min(max, Math.max(112, Math.ceil(Math.max(...n.lines.map(measure))) + 26));
    n.h = Math.max(50, n.lines.length * 19 + 20);
  }
  const placed = new Set<Node>();
  const place = (n: Node, x: number, top: number) => {
    n.x = x;
    n.y = top + n.h / 2;
    placed.add(n);
    return top + n.h + gap;
  };
  const P = (x: number, y: number) => ({ x, y });
  function vertical(e: Edge) {
    const a = e.from,
      b = e.to,
      start = a.y + a.h / 2,
      end = b.y - b.h / 2,
      mid = (start + end) / 2;
    e.points = [P(a.x, start), ...(a.x === b.x ? [] : [P(a.x, mid), P(b.x, mid)]), P(b.x, end)];
    if (e.label) e.tag = P(b.x, mid);
  }
  const natural = list.reduce((w, n) => w + n.w, 0) + (list.length - 1) * gap + 2 * padding;
  if (linear && (lr || (!fixed && natural <= available && list.length <= 5)) && !edges.some((e) => e.label)) {
    let x = padding;
    const h = Math.max(...list.map((n) => n.h));
    for (let n: Node | undefined = first; n && !placed.has(n); n = outgoing(n)[0]?.to) {
      place(n, x + n.w / 2, padding + (h - n.h) / 2);
      x += n.w + gap;
    }
    for (const e of edges) e.points = [P(e.from.x + e.from.w / 2, e.from.y), P(e.to.x - e.to.w / 2, e.to.y)];
  } else {
    if (lr) return;
    // Separate simple retry branches from the primary path. Return arrows
    // are removed only for ranking and must all have a route before output.
    const path: Node[] = [],
      loops: { branch: Edge; back: Edge; repair?: Node }[] = [];
    let split: Edge[] | undefined;
    let cur: Node | undefined = first;
    while (cur && !path.includes(cur)) {
      path.push(cur);
      const next: Edge[] = outgoing(cur);
      if (next.length > 2) return;
      if (next.length === 2) {
        const branch = next.find(
          (e) => path.includes(e.to) || (outgoing(e.to).length === 1 && path.includes(outgoing(e.to)[0].to)),
        );
        if (!branch) {
          split = next;
          break;
        }
        const repair = path.includes(branch.to) ? undefined : branch.to;
        loops.push({ branch, back: repair ? outgoing(repair)[0] : branch, repair });
        cur = next.find((e) => e !== branch)!.to;
      } else cur = next[0]?.to;
    }
    if (cur && !split) return;
    if (split && loops.length) return;
    const span = (ns: Node[]) => Math.max(0, ...ns.map((n) => n.w));
    const columns: Node[][] = [[]];
    for (const n of path) {
      if (loops.some((l) => l.branch.from === n)) columns.push([]);
      columns[columns.length - 1].push(n);
    }
    const gutters = loops.map((l) => (l.repair ? l.repair.w + 74 : 88));
    const required = 2 * padding + columns.reduce((w, c, i) => w + span(c) + (gutters[i] ?? 0), 0);
    const fold =
      !fixed &&
      loops.length &&
      required <= available / 0.875 &&
      loops.every((l, i) => columns[i].includes(l.back.to) && columns[i].length >= 2);
    if (fold) {
      let left = padding;
      for (const [i, c] of columns.entries()) {
        let y = padding;
        const x = left + span(c) / 2;
        for (const n of c) y = place(n, x, y);
        if (i) {
          const l = loops[i - 1],
            q = c[0],
            prior = columns[i - 1].at(-1)!;
          const enter = edges.find((e) => e.from === prior && e.to === q)!;
          const exit = left - gutters[i - 1] + (l.repair ? l.repair.w / 2 + 22 : 32);
          const lane = left - 24;
          const target = l.back.to;
          enter.points = [
            P(prior.x + prior.w / 2, prior.y + 9),
            P(lane, prior.y + 9),
            P(lane, q.y + 10),
            P(q.x - q.w / 2, q.y + 10),
          ];
          if (enter.label) enter.tag = P(lane, (q.y + prior.y) / 2);
          const start = [P(q.x - q.w / 2, q.y - 10), P(exit, q.y - 10)];
          const end = [P(exit, target.y - 9), P(target.x + target.w / 2, target.y - 9)];
          if (l.repair) {
            const top = q.y + 60;
            place(l.repair, exit, top);
            if (top + l.repair.h + 14 > target.y) return;
            l.branch.points = [...start, P(exit, top)];
            l.back.points = [P(exit, top + l.repair.h), ...end];
          } else l.branch.points = [...start, ...end];
          if (l.branch.label) l.branch.tag = P(exit, q.y + 28);
        }
        left += span(c) + (gutters[i] ?? 0);
      }
    } else {
      const mainWidth = span(path),
        two = !!split;
      const x = padding + (two ? col + 11 : mainWidth / 2);
      let top = padding;
      for (const n of path) top = place(n, x, top);
      if (split) {
        const chains = split.map((e) => {
          const chain: Node[] = [];
          let n: Node | undefined = e.to;
          while (n && incoming(n).length === 1 && !chain.includes(n) && outgoing(n).length <= 1) {
            chain.push(n);
            n = outgoing(n)[0]?.to;
          }
          return { chain, join: n };
        });
        if (chains.some((a) => !a.chain.length) || chains[0].join !== chains[1].join) return;
        // A landscape slide can use horizontal outcome rows alongside the
        // common prefix. Preserve the user's direction and any shared join.
        if (landscape && !fixed && !chains[0].join && path.length >= 4) {
          const q = path.at(-1)!,
            prev = path.at(-2)!;
          let y = padding;
          for (const n of path.slice(0, -1)) y = place(n, padding + col / 2, y);
          place(q, col * 1.5 + 72, (y - gap - q.h) / 2);
          const enter = incoming(q)[0],
            x = col + 41;
          enter.points = [P(prev.x + prev.w / 2, prev.y), P(x, prev.y), P(x, q.y), P(q.x - q.w / 2, q.y)];
          for (const [j, { chain }] of chains.entries()) {
            const cy = q.y + (j ? 1 : -1) * 110;
            const side = j ? 1 : -1;
            chain.forEach((n, i) => {
              place(n, q.x + (i + 1) * (col + 36), cy - n.h / 2);
              const e = incoming(n)[0],
                a = e.from;
              const dest = P(n.x - n.w / 2, cy);
              e.points = i
                ? [P(a.x + a.w / 2, cy), dest]
                : [P(q.x, q.y + (side * q.h) / 2), P(q.x, cy), dest];
              if (!i && e.label) e.tag = P(q.x, cy);
            });
          }
        } else
          for (let i = 0; i < Math.max(...chains.map((c) => c.chain.length)); i++) {
            let bottom = 0;
            for (const [j, c] of chains.entries()) {
              const n = c.chain[i];
              if (n) bottom = Math.max(bottom, place(n, padding + col / 2 + j * (col + 22), top));
            }
            top = bottom;
          }
        let join: Node | undefined = chains[0].join;
        while (join && !placed.has(join) && outgoing(join).length <= 1) {
          top = place(join, x, top);
          join = outgoing(join)[0]?.to;
        }
        if (join) return;
      }
      const lane =
        padding + mainWidth + Math.max(42, span(loops.flatMap((l) => (l.repair ? [l.repair] : []))) / 2 + 60);
      for (const l of loops) {
        const q = l.branch.from,
          target = l.back.to;
        if (l.repair) {
          const n = l.repair;
          place(n, lane, q.y - n.h / 2);
          l.branch.points = [P(q.x + q.w / 2, q.y), P(n.x - n.w / 2, n.y)];
          if (l.branch.label) l.branch.tag = P((q.x + q.w / 2 + n.x - n.w / 2) / 2, q.y);
          l.back.points = [P(n.x, n.y - n.h / 2), P(n.x, target.y), P(target.x + target.w / 2, target.y)];
        } else {
          l.branch.points = [
            P(q.x + q.w / 2, q.y),
            P(lane, q.y),
            P(lane, target.y),
            P(target.x + target.w / 2, target.y),
          ];
          if (l.branch.label) l.branch.tag = P(lane, (q.y + target.y) / 2);
        }
      }
    }
    for (const e of edges)
      if (!e.points.length) {
        if (e.to.y <= e.from.y) return;
        vertical(e);
      }
  }
  if (placed.size !== nodes.size || edges.some((e) => e.label && !e.tag)) return;
  const boxes = list.map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h }));
  for (const e of edges) if (e.tag) boxes.push({ ...e.tag, w: 44, h: 24 });
  for (const [i, a] of boxes.entries()) {
    if (
      boxes
        .slice(i + 1)
        .some((b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 + 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + 2)
    )
      return;
    for (const e of edges) {
      if (e.tag && a.x === e.tag.x && a.y === e.tag.y) continue;
      for (let j = 1; j < e.points.length; j++) {
        const b = e.points[j - 1],
          c = e.points[j];
        if (
          Math.max(b.x, c.x) > a.x - a.w / 2 + 0.1 &&
          Math.min(b.x, c.x) < a.x + a.w / 2 - 0.1 &&
          Math.max(b.y, c.y) > a.y - a.h / 2 + 0.1 &&
          Math.min(b.y, c.y) < a.y + a.h / 2 - 0.1
        )
          return;
      }
    }
  }
  const width =
    padding + Math.max(...boxes.map((n) => n.x + n.w / 2), ...edges.flatMap((e) => e.points.map((p) => p.x)));
  const height = padding + Math.max(...boxes.map((n) => n.y + n.h / 2));
  return { width, height, nodes: list, edges };
}
