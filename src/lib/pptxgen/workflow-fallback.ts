import type { WorkflowFallback } from '@/types/pptx-gen';
import type { Frame, Story } from './storyboard';
import type { Graph } from './planning';
import { checkMermaid } from './mermaid';
import { connected } from './workflow-consistency';

export type Alternate = WorkflowFallback | 'partition' | 'original';
// Editability is a preference. Only explicit format constraints veto a
// model-selected Mermaid diagram or a lossless vector retry.
export function requiresNative(request: string) {
  const mixed = /\bmermaid\b/i.test(request) &&
    /\b(?:mix|both|spread|combination|blend|instead of all mermaid|(?:native|editable) (?:powerpoint )?(?:shapes?|diagrams?|objects?|connectors?) and mermaid)\b/i.test(request);
  return (
    /\b(?:no|without(?: using)?|avoid|exclude|never use|do not use|don't use)\s+(?:any\s+)?mermaid\b/i.test(request) ||
    (!mixed && /\b(?:attached connectors|native (?:powerpoint )?(?:shapes?|connectors?|objects?))\b/i.test(request)) ||
    (!mixed && /\bnative (?:powerpoint )?diagrams?\b/i.test(request)) ||
    /\b(?:editable|native)[ -]only\b/i.test(request) ||
    /\bonly (?:editable|native) (?:powerpoint )?(?:slides?|shapes?|objects?|connectors?|diagrams?|flowcharts?)\b/i.test(request) ||
    /\b(?:editable|native) (?:powerpoint )?(?:slides?|shapes?|objects?|connectors?|diagrams?|flowcharts?) only\b/i.test(request)
  );
}

// Labels are data. Quote structural punctuation with Mermaid's decimal entities,
// and never use author-supplied IDs as Mermaid tokens.
function label(text: string) {
  return text.replace(/[\r\n\t]/g, ' ').replace(/[\x00-\x1f"<>#%|&`\\{}\[\];]/g, c => '#' + c.charCodeAt(0) + ';');
}
export function workflowSource(g: Graph, direction: 'LR' | 'TB') {
  const ids = new Map(g.nodes.map((node,i) => [node.id, 'N'+i]));
  if (ids.size !== g.nodes.length || !connected(g) ||
      g.edges.some(e => !ids.has(e.from) || !ids.has(e.to))) return;
  const lines = ['flowchart ' + direction];
  for (const node of g.nodes) {
    const body = '"' + label([node.label,node.detail].filter(Boolean).join(' · ')) + '"';
    const shape = node.role === 'decision' ? '{'+body+'}' :
      node.role === 'database' ? '[('+body+')]' : '['+body+']';
    lines.push(ids.get(node.id) + shape);
  }
  for (const edge of g.edges) lines.push(ids.get(edge.from) + ' -->' +
    (edge.label ? '|"' + label(edge.label) + '"|' : '') + ' ' + ids.get(edge.to));
  return lines.join('\n');
}

export function alternateFrame(s: Frame, graph: Graph, kind: WorkflowFallback): Frame {
  const { exhibit, processData, swimlaneData, layout, diagram, placement, reviewStyle, ...base } = s;
  const caption = [s.description, exhibit?.blocks[0].title, exhibit?.callout].filter(Boolean).join(' ');
  const common = { ...base, description: caption || undefined, workflowFallback:kind };
  if (kind === 'image') {
    const source = workflowSource(graph, 'LR');
    return { ...common, type:'content', speakerNotes:
      [s.speakerNotes, 'Diagram source (illustration)\n' + source].filter(Boolean).join('\n\n') };
  }
  if (kind === 'native') return {
    ...common, type:'exhibit', exhibit:{ version:1, role:'diagram', blocks:[graph] },
  };
  if (kind === 'vector') {
    const frame: Frame = { ...common, type:'mermaid', mermaidMode:'vector',
      mermaid:workflowSource(graph,graph.direction === 'down' ? 'TB' : 'LR') };
    checkMermaid(frame);
    return frame;
  }
  const names = new Map(graph.nodes.map(n => [n.id,[n.label,n.detail].filter(Boolean).join(' · ')]));
  return { ...common, type:'table', tableData:{
    headers:['From','Condition or exchange','To'],
    rows: graph.edges.map(e => [names.get(e.from)!, e.label || '→', names.get(e.to)!]),
  }};
}

export function eligible(story: Story, s: Frame, g: Graph) {
  return !story.legacyPagination && !s.mermaid && !s.capture && !s.revisionGuide &&
    !s.imagePrompt && !s.content && !s.exhibit?.required?.length &&
    (!s.exhibit || s.exhibit.blocks.length === 1) && !g.refs?.length &&
    !!workflowSource(g,'LR');
}
