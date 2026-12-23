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
    const match = /^([A-Za-z_]\w*)(?:\[([^\[\]]+)\]|\{([^{}]+)\})?$/.exec(input.trim());
    if (!match || match[1] === 'end') return;
    const [, id, box, choice] = match;
    if (box && /^[(/\\]/.test(box)) return;
    const previous = nodes.get(id);
    const label = choice ?? box;
    if (previous && !label) return previous.number;
    const title = label ? label.replace(/^"([^"]+)"$/, '$1').trim() : id;
    if (!title || /["<>`]|&(?:#\d+|\w+);/.test(title)) return;
    const step: ProcessStep = {
      number: previous?.number ?? nodes.size + 1,
      title,
      kind: choice ? 'decision' : 'task',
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
  if (nodes.size > 8 || !edges.length) return;
  return { orientation, steps: [...nodes.values()], edges, showNumbers: false };
}

export function nativeEquivalent(s: Frame): Frame | undefined {
  const [header, ...lines] = s
    .mermaid!.trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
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
    if (processData) return { ...s, type: 'process', processData };
  }
  const title = lines[0]?.match(/^title\s+(.+)$/)?.[1];
  if (title) lines.shift();
  if (/^pie(?:\s+showData)?$/.test(header) && lines.length && lines.length <= 6) {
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
    if (events.length && events.length <= 4)
      return { ...s, type: 'timeline', timelineData: { events, orientation: 'horizontal' } };
  }
}
