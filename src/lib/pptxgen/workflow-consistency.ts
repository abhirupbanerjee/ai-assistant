import type { ProcessSlideData, SlideDefinition } from '@/types/pptx-gen';
import type { Assessment } from './review-edits';

type Link = { from: string; to: string; label?: string };
type Graph = { nodes: { id: string; label: string; detail?: string }[]; edges: Link[] };

function graphs(s: SlideDefinition): Graph[] {
  const result: Graph[] = [];
  for (const block of s.exhibit?.blocks ?? []) if (block.kind === 'graph') result.push(block);
  const flow = s.swimlaneData ?? s.processData;
  if (flow) {
    const nodes = flow.steps.map(step => ({
      id: String(step.number), label: step.title, detail: step.description,
    }));
    const edges = flow.edges?.map(e => ({ ...e, from: String(e.from), to: String(e.to) })) ??
      nodes.slice(1).map((node, i) => ({ from: nodes[i].id, to: node.id }));
    result.push({nodes, edges});
  }
  return result;
}

function reachable(edges: Link[], start: string, omit?: string) {
  const seen = new Set([start]);
  for (const id of seen)
    for (const e of edges)
      if (e.from === id && e.to !== omit) seen.add(e.to);
  return seen;
}

export function hasReturn(flow: ProcessSlideData) {
  const edges = (flow.edges ?? []).map(e => ({ from: String(e.from), to: String(e.to) }));
  return edges.some(e => e.from !== e.to && reachable(edges, e.to).has(e.from));
}

export function connected(graph: Graph) {
  if (!graph.nodes.length) return false;
  const both = graph.edges.flatMap(e => [e, { from: e.to, to: e.from }]);
  const component = reachable(both, graph.nodes[0].id);
  return graph.nodes.every(n => component.has(n.id));
}

const conditional = /\b(?:optional|(?:only )?(?:if|when|where) (?:needed|required|applicable|authori[sz]ed|permitted|missing|incomplete|allowed)|only (?:if|for|when)|unless|missing (?:items|documents|evidence) only)\b/i;
const exchange = /\b(?:requests?|submit|intake)\s*(?:\+|&|and|\/)\s*(?:status|decisions?|responses?|results?)\b/i;
const channel = /\b(?:web|portal|online|counter|kiosk|front desk|assisted|mobile app|service desk)\b/i;
const decider = /\b(?:agency|back[- ]?office|caseworker|decision|decisions|adjudication)\b/i;

// Only hold contradictions traceable to the actual directed graph. Keep
// ambiguous domain inferences for the independent, evidence-aware reviewer.
export function workflowFindings(pages: SlideDefinition[]): Assessment['issues'] {
  const findings: Assessment['issues'] = [];
  for (const [index, slide] of pages.entries()) {
    const flag = (message: string) => {
      if (!findings.some(v => v.page === index + 1 && v.message === message))
        findings.push({page: index + 1, kind: 'consistency', message});
    };
    const context = [slide.title, slide.description, slide.takeaway, slide.speakerNotes,
      slide.exhibit?.callout, slide.content].filter(Boolean).join('. ')
      .split(/[.!?\n]+/).filter(v => !/\b(?:does not|do not|never|cannot|no longer)\b/i.test(v)).join('. ');
    for (const {nodes, edges} of graphs(slide)) {
      const visits = new Map(nodes.map(n => [n.id, reachable(edges, n.id)]));
      const path = (from: string, to: string) => visits.get(from)?.has(to);
      for (const [i, node] of nodes.entries()) {
        const incoming = edges.filter(e => e.to === node.id);
        const outgoing = edges.filter(e => e.from === node.id);
        const optional = (!/\b(?:not|never) optional\b/i.test(node.label) && conditional.test(node.label)) || (incoming.length === 1 && conditional.test(incoming[0].label ?? '')) ||
          (/\bregistry (?:check|lookup)\b/i.test(node.label) &&
           /\bregistry (?:check|lookup)s?\b[^.!?\n]{0,45}\b(?:optional|only (?:when|if)|if (?:needed|authori[sz]ed))\b/i.test(context));
        if (!optional || !incoming.length || !outgoing.length) continue;
        // A split may precede several steps on the optional branch. Require
        // an alternative that actually rejoins downstream, without looping
        // back through the conditional step or merely going to a dead end.
        const bypass = nodes.some(a => {
          if (a === node || !path(a.id, node.id) || edges.filter(e => e.from === a.id).length < 2) return false;
          // A rework branch that returns to its own decision already has
          // an exit when the other outcome proceeds without the rework.
          if (outgoing.some(e => e.to === a.id) &&
              edges.some(e => e.from === a.id && e.to !== node.id && !path(e.to, node.id))) return true;
          const alternate = reachable(edges, a.id, node.id);
          return outgoing.some(e => alternate.has(e.to) && e.to !== a.id) ||
            nodes.some(n => n !== a && alternate.has(n.id) && path(node.id, n.id) && !path(n.id, node.id));
        });
        if (!bypass) flag('Step ' + (i + 1) + ' is conditional but has no bypass to the next stage. Show the supported alternative.');
      }
      for (const [i,e] of edges.entries()) {
        if (exchange.test(e.label ?? '') && !path(e.to, e.from))
          flag('Connection ' + (i + 1) + ' combines a request and a result on a one-way arrow. Show the return path.');
      }
      const both = /\b(?:status|decision|result|update|response)s?\b[^.!?\n]{0,75}\b(?:both|all) (?:access |service |intake )?channels\b/i.test(context);
      const channels = nodes.filter(n => channel.test(n.label));
      const agencies = nodes.filter(n => decider.test(n.label));
      if (both && channels.length >= 2 && agencies.length &&
          !agencies.some(a => channels.every(c => a !== c && path(a.id, c.id))))
        flag('The promised decision or status does not reach both channels. Trace the arrows from the agency to each channel.');
      if (/\b(?:agency|decision|status|result)s?\b[^.!?\n]{0,55}\b(?:returns? to|updates?|feeds? back to|back to)\s+(?:the )?(?:shared |case )*tracker\b/i.test(context)) {
        const trackers = nodes.filter(n => /\btracker\b/i.test(n.label));
        if (agencies.length && trackers.length && !agencies.some(a => trackers.some(t => a !== t && path(a.id, t.id))))
          flag('The promised decision or status update has no directed path back to the tracker.');
      }
    }
  }
  return findings;
}

export const workflowGuide = [
  'Trace each promised request, result, notification and status update through the actual arrowheads. Draw return paths to the tracker and every promised channel. A single one-way request arrow cannot also carry the return.',
  'Show a labeled bypass to the correct next step for conditional checks and missing evidence. Keep independent candidate technologies distinct from required dependencies. Tie candidates to their proposed roles. Use concise labels and dedicated native diagrams.',
  'Reconcile phase gates, owners and approval conditions across slide text, diagrams, tables and speaker notes. Distinguish preparation from required sign-off. Report a conflict only where the claims refer to the same scope.',
].join(' ');

// Preserve cross-page gate wording in reduced-context review batches. Entries
// are excerpts for comparison, never independent evidence of a conflict.
export function gateContext(pages: SlideDefinition[]) {
  return pages.flatMap((s, i) => {
    const lines: string[] = [];
    const fields = [s.title, s.takeaway, s.description, s.content, s.exhibit?.callout,
      ...s.tableData?.rows.map(row => row.join(' | ')) ?? [],
      ...s.exhibit?.blocks.flatMap(b => b.kind === 'table' ? b.rows.map(row => row.join(' | ')) :
        b.kind === 'statement' ? [b.text, b.detail] : 'items' in b ? b.items.map(v => [v.label,v.detail].join(' ')) : []) ?? [],
      s.speakerNotes];
    for (const field of fields) for (const line of field?.split(/[\n.!?]+/) ?? []) {
      if (/\b(?:alpha|beta|pilot|launch|rollout|go.live|phase \w+)\b/i.test(s.title + ' ' + line) &&
          /\b(?:privacy|consent|sign.off|approval|gate|authori[zs]ation|legal|security)\b/i.test(line))
        lines.push(line.trim().slice(0,220));
    }
    return lines.length ? [{page:i+1,title:s.title.slice(0,100), gates:[...new Set(lines)].slice(0,3)}] : [];
  }).slice(0,24);
}
