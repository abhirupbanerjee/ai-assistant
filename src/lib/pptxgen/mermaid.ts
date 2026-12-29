import { readBoard } from '../diagram-gen/board';
import { workflowLayout } from '../diagram-gen/workflow';
import { detectDiagramType, sanitizeMermaidCode, validateMermaidSyntax } from '../diagram-gen/validator';
import type { Frame } from './storyboard';
import type { ProcessStep, ProcessEdge, TimelineEvent } from '@/types/pptx-gen';

export function checkMermaid(slide: Frame) {
  if (slide.type !== 'mermaid') {
    if (slide.mermaid !== undefined || slide.mermaidMode !== undefined)
      throw Error('Use the mermaid slide type for Mermaid source.');
    return;
  }
  if (
    slide.imagePrompt ||
    slide.kanbanData ||
    slide.chartData ||
    slide.content ||
    slide.tableData ||
    slide.capture ||
    slide.exhibit
  )
    throw Error('Supply one Mermaid diagram per slide. Use description for its caption.');
  if (!['auto', 'native', 'vector'].includes(slide.mermaidMode ?? 'auto'))
    throw Error('Choose auto, native or vector for mermaidMode.');
  const raw = slide.mermaid;
  if (
    typeof raw !== 'string' ||
    !raw.trim() ||
    raw.length > 20000 ||
    /%%\s*\{|^\s*---|^\s*click\b|__preview=|https?:\/\/preview--|[\x00-\x08\x0b\x0c\x0e-\x1f]/im.test(raw)
  )
    throw Error(
      'Supply plain Mermaid source up to 20000 characters without directives, private links or click actions.',
    );
  const code = sanitizeMermaidCode(raw);
  const type = detectDiagramType(code);
  if (!type) throw Error('Unknown Mermaid diagram type.');
  const result = validateMermaidSyntax(code.replace(/^graph\b/i, 'flowchart'), type);
  if (!result.valid) throw Error(result.errors.join(' '));
}

// Convert only the grammar we can represent without dropping semantics. Leave
// styling, subgraphs, links, reverse directions and custom shapes to Mermaid.
function workflow(lines: string[], orientation: 'vertical' | 'horizontal') {
  const nodes = new Map<string, ProcessStep>();
  const edges: ProcessEdge[] = [];
  function node(input: string) {
    const match = /^([A-Za-z_]\w*)(?:\[([^\[\]]+)\]|\{([^{}]+)\}|\(\[([^\[\]]+)\]\))?$/.exec(input.trim());
    if (!match || match[1] === 'end') return;
    const [, id, box, choice, terminal] = match;
    if (box && /^[(/\\]/.test(box)) return;
    const previous = nodes.get(id);
    const label = choice ?? box ?? terminal;
    if (previous && !label) return previous.number;
    const title = label ? label.replace(/^"([^"]+)"$/, '$1').trim() : id;
    if (!title || /["<>`]|&(?:#\d+|\w+);/.test(title)) return;
    const step: ProcessStep = {
      number: previous?.number ?? nodes.size + 1,
      title,
      kind: choice ? 'decision' : terminal ? 'end' : 'task',
    };
    nodes.set(id, step);
    return step.number;
  }
  for (const line of lines) {
    const parts = line.split(/\s*-->\s*/);
    let from = node(parts.shift()!);
    if (!from) return;
    for (const part of parts) {
      const m = /^(?:\|([^|]+)\|\s*)?(.+)$/.exec(part);
      if (!m || /["<>&`]/.test(m[1] ?? '')) return;
      const to = node(m[2]);
      if (!to) return;
      edges.push({ from, to, label: m[1]?.trim() });
      from = to;
    }
  }
  if (nodes.size > 24 || edges.length > 24 || !edges.length) return;
  for (const step of nodes.values()) {
    if (step.kind !== 'end') continue;
    if (!edges.some(e => e.to === step.number)) step.kind = 'start';
    else if (edges.some(e => e.from === step.number)) return;
  }
  return { orientation, steps: [...nodes.values()], edges, showNumbers: false };
}

// Only convert flat owner lanes with explicit tasks and labeled decisions.
// Keep the original Mermaid for styled shapes, nested lanes or ambiguous ownership.
function ownerLanes(header: string, lines: string[]) {
  if (!/^swimlane(?:-beta)?(?: (?:LR|TD|TB))?$/.test(header)) return;
  const lanes: string[] = [];
  const nodes = new Map<string, Omit<ProcessStep, 'number'>>();
  const links: { from: string; to: string; label?: string }[] = [];
  const ids = new Set<string>();
  let lane: string | undefined;
  for (const line of lines) {
    const group = /^subgraph\s+([A-Za-z_][\w-]*)(?:\s*\[([^\[\]<>"]+)\])?$/.exec(line);
    if (group && !lane && !ids.has(group[1])) {
      lane = (group[2] ?? group[1]).trim();
      if (!lane || lanes.includes(lane)) return;
      ids.add(group[1]);
      lanes.push(lane);
    } else if (line === 'end' && lane) {
      lane = undefined;
    } else if (lane) {
      const m = /^([A-Za-z_][\w-]*)(?:\[([^\[\]"<>]+)\]|\{([^{}"<>]+)\})$/.exec(line);
      if (!m || ids.has(m[1]) || /^[(/\\]/.test(m[2] ?? '')) return;
      ids.add(m[1]);
      nodes.set(m[1], { title: (m[2] ?? m[3]).trim(), lane, kind: m[3] ? 'decision' : 'task' });
    } else {
      const m = /^([A-Za-z_][\w-]*)\s*-->\s*(?:\|([^|<>"&]+)\|\s*)?([A-Za-z_][\w-]*)$/.exec(line);
      if (!m) return;
      links.push({ from: m[1], to: m[3], label: m[2]?.trim() });
    }
  }
  if (lane || !lanes.length || !links.length || nodes.size > 24) return;
  // Declaration order is by team, not process order. Traverse from the entry
  // point, visiting a rework loop only once and preserving every original edge.
  const incoming = new Set(links.map((e) => e.to));
  const order = [...nodes.keys()].filter((id) => !incoming.has(id));
  if (order.length !== 1) return;
  for (const id of order) {
    for (const e of links) if (e.from === id && !order.includes(e.to)) order.push(e.to);
  }
  if (order.length !== nodes.size || links.some((e) => !nodes.has(e.from) || !nodes.has(e.to))) return;
  const steps = order.map((id, i) => ({ ...nodes.get(id)!, number: i + 1 }));
  const edges = links.map((e) => ({
    from: order.indexOf(e.from) + 1,
    to: order.indexOf(e.to) + 1,
    label: e.label,
  }));
  const orientation = header.endsWith('LR') ? ('horizontal' as const) : ('vertical' as const);
  return { lanes, steps, edges, orientation, showNumbers: false };
}

export function nativeEquivalent(s: Frame, legacy = false): Frame | undefined {
  const [header, ...lines] = s
    .mermaid!.trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (header === 'kanban') {
    const board = readBoard(s.mermaid!);
    if (!board || board.length > 6 || (legacy && board.some((c) => c.cards.length > 6))) return;
    const columns = board.map((c) => ({
      header: c.title,
      cards: c.cards.map((task) => [task.title, task.detail].filter(Boolean).join('\n')),
    }));
    return { ...s, type: 'kanban', kanbanData: { columns } };
  }
  const swimlaneData = ownerLanes(header, lines);
  if (swimlaneData) return { ...s, type: 'swimlane', swimlaneData };
  if (/^(?:flowchart|graph)\s+(?:TD|TB|LR)$/.test(header)) {
    // Role annotations live in the source preserved in notes. Reuse the
    // shared graph only when all steps and edges can become editable.
    const scene = workflowLayout(s.mermaid!, 1100, (t) => t.length * 8, true);
    if (scene && (scene.nodes.length > 8 || scene.nodes.some((n) => n.role))) {
      const steps = scene.nodes.map((n, i): ProcessStep => ({
        number: i + 1,
        title: n.label,
        kind: n.question ? 'decision' : 'task',
      }));
      const edges = scene.edges.map((e) => ({
        from: scene.nodes.indexOf(e.from) + 1,
        to: scene.nodes.indexOf(e.to) + 1,
        label: e.label || undefined,
      }));
      return { ...s, type: 'process', processData: { steps, edges, showNumbers: false } };
    }
    const processData = workflow(lines, header.endsWith('LR') ? 'horizontal' : 'vertical');
    if (legacy && processData && (processData.steps.length > 8 || processData.steps.some(step => step.kind === 'start' || step.kind === 'end'))) return;
    if (processData) return { ...s, type: 'process', processData };
  }
  const pie = /^pie(?:\s+showData)?(?:\s+title\s+(.+))?$/i.exec(header);
  const separateTitle = lines[0]?.match(/^title\s+(.+)$/)?.[1];
  if (pie?.[1] && separateTitle) return;
  if (separateTitle) lines.shift();
  const title = pie?.[1] ?? separateTitle;
  if (pie && lines.length && lines.length <= 6) {
    const categories: string[] = [],
      values: number[] = [];
    for (const line of lines) {
      const m = /^"([^"]+)"\s*:\s*(\d+(?:\.\d+)?)$/.exec(line);
      if (!m || categories.includes(m[1]) || !Number.isSafeInteger(Math.floor(+m[2]))) return;
      categories.push(m[1]);
      values.push(+m[2]);
    }
    if (values.some((v) => v > 0))
      return {
        ...s,
        type: 'chart',
        ...(title && !s.description && title !== s.title ? { description: title } : {}),
        chartData: {
          chartType: 'pie',
          categories,
          series: [{ name: title || s.title, values }],
          showValues: true,
          showLegend: true,
        },
      };
  }
  if (header === 'timeline') {
    const events: TimelineEvent[] = [];
    let section = '';
    for (const line of lines) {
      if (/^section\s+/.test(line)) {
        section = line.slice(8).trim();
        continue;
      }
      const [date, ...labels] = line.split(/\s*:\s*/);
      if (!labels.length || labels.some((label) => !label)) return;
      if (date) events.push({ date, title: labels.shift()!, description: section });
      const event = events.at(-1);
      if (!event) return;
      event.description = [event.description, ...labels].filter(Boolean).join('\n');
    }
    if (events.length && events.length <= (legacy ? 4 : 10)) {
      if (!legacy && title && title !== s.title && s.description && s.description !== title) return;
      return { ...s, type: 'timeline', description: s.description ?? (!legacy && title !== s.title ? title : undefined),
        timelineData: { events, orientation: 'horizontal' } };
    }
  }
}
