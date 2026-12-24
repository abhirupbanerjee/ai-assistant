import type { DiagramHint } from '@/types';
import { sanitizeMermaidCode } from './sanitize';

export function diagramTitle(code: string) {
  const title = code.match(/^\s*title\s+(.+)$/im)?.[1].trim();
  const names: Record<string, string> = {
    swimlane: 'Swimlane',
    kanban: 'Kanban board',
    graph: 'Flowchart',
    flowchart: 'Flowchart',
    sequencediagram: 'Sequence diagram',
    mindmap: 'Mind map',
    c4context: 'System context',
    c4container: 'Containers',
    c4component: 'Components',
    c4dynamic: 'System interactions',
    c4deployment: 'Deployment',
    gantt: 'Project schedule',
    classdiagram: 'Class diagram',
    erdiagram: 'Entity relationships',
    statediagram: 'State diagram',
    pie: 'Pie chart',
    journey: 'User journey',
    timeline: 'Timeline',
    block: 'Block diagram',
    quadrantchart: 'Quadrant chart',
    architecture: 'Architecture',
    gitgraph: 'Git history',
  };
  return title || names[code.trim().match(/^\w+/)?.[0].toLowerCase() || ''] || 'Diagram';
}

// Scan once, respecting longer fences around examples. Keep the first occurrence
// of a tool result where it was mentioned, including when prose follows immediately.
export function diagramMessage(content: string, diagrams: DiagramHint[] = [], streaming = false) {
  const byCode = new Map(diagrams.map((d, i) => [sanitizeMermaidCode(d.code), i]));
  const placed = new Set<number>();
  let open: { marker: string; start: number; body: number; mermaid: boolean } | undefined;
  let text = '';
  let from = 0;
  let hasDiagram = false;
  for (const line of content.matchAll(/^ {0,3}(`{3,}|~{3,})([^\n]*)/gm)) {
    const [raw, marker, info] = line;
    const start = line.index!;
    if (!open) {
      const mermaid = /^mermaid(?:\s|$)/i.test(info.trim());
      open = { marker, start, body: start + raw.length, mermaid };
      hasDiagram ||= mermaid;
    } else if (marker.startsWith(open.marker) && !info.trim()) {
      if (open.mermaid && byCode.size) {
        const index = byCode.get(sanitizeMermaidCode(content.slice(open.body, start)));
        if (index !== undefined) {
          if (placed.has(index)) {
            text += content.slice(from, open.start);
            from = start + raw.length;
          }
          placed.add(index);
        }
      }
      open = undefined;
    }
  }
  const writing = streaming && !!open?.mermaid;
  text += content.slice(from, writing ? open?.start : undefined);
  if (diagrams.length) {
    text = text.replace(
      /(?:^|\n)Tool run completed — (\d+) artifacts? generated below\.\s*$/u,
      (line, count) => (Number(count) === diagrams.length ? '' : line),
    );
  }
  return { text, writing, placed, hasDiagram, byCode };
}
