import { createHash } from 'node:crypto';
import type { PresentationAlternative, PresentationReview } from '@/types/pptx-gen';
import type { Frame, Story } from './storyboard';
import { fingerprint } from './disposition';
import { requiresNative, workflowSource } from './workflow-fallback';
import { graphOf } from './workflow-pages';

// Host-only comparison material. The encrypted snapshot stores the expected
// content hash, never the author's prompt or a reusable approval.
export type Substitution = {
  from: PresentationAlternative['from'];
  expected: string;
  sourceDigest?: string;
  columns?: number;
  rows?: number;
  workflow?: ReturnType<typeof import('./intent').relationships>;
  required?: string;
};
type Grid = { headers: string[]; rows: string[][] };
const optionalArt = /\b(?:(?:optional|decorative|nonessential)\s+(?:background\s+)?(?:images?|illustrations?|artwork|photos?)|(?:images?|illustrations?|artwork|photos?)\s+(?:are |is )?(?:optional|decorative))\b/i;
export function permitsCaption(request = '') {
  return optionalArt.test(request) &&
    !/\b(?:must|required|include|provide|show|add)\s+(?:an? |the )?(?:decorative )?(?:images?|illustrations?|artwork|photos?)\b|\b(?:images?|illustrations?|photos?) (?:are |is )?(?:mandatory|required)\b/i.test(request);
}

// A replacement may not silently override a requested medium. Ambiguity
// stays with the reviewer. An explicit choice of either medium permits it.
function requirement(request: string, from: Substitution['from'], to: PresentationAlternative['to']) {
  const brief = request.replace(/\b(?:charts?|graphs?|diagrams?|flowcharts?|workflows?)\s+(?:or|\/)\s+(?:an? |editable |native )*tables?\b/gi, '')
    .replace(/\btables?\s+(?:or|\/)\s+(?:an? |editable |native )*(?:charts?|graphs?|diagrams?|flowcharts?)\b/gi, '')
    .replace(/\b(?:optional (?:charts?|graphs?|diagrams?|flowcharts?)|(?:charts?|graphs?|diagrams?|flowcharts?) (?:are |is )?optional)\b/gi, '');
  if (to === 'mermaid' && requiresNative(request)) return 'The requested diagram format excludes Mermaid.';
  if (to === 'table' && /\b(?:no|avoid|without|exclude|do not use)\s+(?:any )?tables?\b/i.test(brief))
    return 'The brief excludes tables.';
  if (from === 'chart' && /\b(?:charts?|graphs?|plots?|histograms?|scatters?|visuali[sz]ations?)\b/i.test(brief))
    return 'Keep the requested chart visible.';
  if (from === 'workflow' && to === 'table' &&
      (requiresNative(brief) || /\b(?:diagrams?|flowcharts?|swimlanes?|schematics?|mermaid|draw|visuali[sz]e|map out|connectors?)\b/i.test(brief)))
    return 'Keep the requested diagram visible.';
  if (from === 'image' && !permitsCaption(request) && /\b(?:images?|artwork|illustrations?|photos?)\b/i.test(request))
    return 'Keep the requested illustration visible.';
}

function contents(frame: Frame, grid?: Grid) {
  return fingerprint([frame.title, frame.description, frame.content, grid?.headers, grid?.rows,
    frame.evidence, frame.claims, frame.speakerNotes]);
}

export function substitution(from: Substitution['from'], page: Frame, request: string, original?: Grid): Substitution {
  return {
    from, expected: contents(page, original), columns: original?.headers.length, rows: original?.rows.length,
    required: requirement(request, from, original ? 'table' : 'text'),
  };
}

// Normalize only the renderer's two-up layout, preserving order, units,
// signed values, missing values, both headings and every repeated category.
export function matchesSubstitution(frame: Frame) {
  const proof = frame.substitution;
  if (!proof || !frame.revisionGuide) return false;
  if (proof.from === 'image') return frame.type === 'content' && !!frame.content && proof.expected === contents(frame);
  const table = frame.tableData;
  const n = proof.columns;
  if (frame.type !== 'table' || !table || !n || !proof.rows) return false;
  const { headers, rows } = table;
  if (headers.length === n) return contents(frame, table) === proof.expected;
  if (headers.length !== n * 2 || headers.some((v,i) => v !== headers[i % n])) return false;
  const unfolded = rows.map(r => r.slice(0, n)).concat(rows.map(r => r.slice(n)));
  if (unfolded.length !== proof.rows + proof.rows % 2 || unfolded.slice(proof.rows).some(r => r.some(Boolean))) return false;
  return contents(frame, { headers: headers.slice(0,n), rows: unfolded.slice(0,proof.rows) }) === proof.expected;
}

// The package critic checks the physical cells and renderer output. Compare
// their plan to the complete original material before asking the reviewer.
export function alternatives(story: Story, pages: Frame[], review: PresentationReview) {
  const result: PresentationAlternative[] = [];
  const request = story.request ?? '';
  for (const [i,p] of pages.entries()) {
    const proof = p.substitution;
    const mode = p.workflowFallback;
    if (!proof && mode !== 'table' && mode !== 'vector') continue;
    const source = p.sourceIndex ?? i;
    const from = proof?.from ?? 'workflow';
    const to = mode === 'vector' ? 'mermaid' : p.type === 'table' ? 'table' : 'text';
    const entry = review.manifest?.[i];
    let valid = !!entry && entry.source === source + 1;
    if (proof) {
      valid &&= matchesSubstitution(p);
    } else {
      const graph = graphOf(story.slides[source]);
      if (!graph) valid = false;
      else if (mode === 'vector') {
        valid &&= !!entry?.objects.some(o => o.kind === 'svg' && o.name === 'Mermaid diagram') &&
          (['LR','TB'] as const).some(dir => {
            const code = workflowSource(graph,dir);
            return !!code && code === p.mermaid && createHash('sha256').update(code).digest('hex') === entry?.workflowSourceDigest;
          });
      } else {
        const names = new Map(graph.nodes.map(n => [n.id, [n.label,n.detail].filter(Boolean).join(' · ')]));
        const expected = graph.edges.map(e => [names.get(e.from),e.label || '→',names.get(e.to)]);
        const parts = pages.filter(part => part.sourceIndex === source);
        valid &&= new Set(names.values()).size === names.size && parts.every(part =>
          part.workflowFallback === 'table' && part.tableData?.headers.join('|') === 'From|Condition or exchange|To') &&
          fingerprint(parts.flatMap(part => part.tableData!.rows)) === fingerprint(expected);
      }
    }
    const stale = proof?.sourceDigest && (p.evidence !== story.fallbackReferences?.get(source) ||
      proof.sourceDigest !== fingerprint(story.fallbackSources?.get(source) ?? []));
    const blocked = (stale ? 'Verify the original source before approving the replacement.' : undefined) ||
      proof?.required || requirement(request, from, to) ||
      (!valid ? 'The alternative does not preserve the original content.' : undefined);
    result.push({page:i+1,source:source+1,from,to,guide:!!proof,digest:review.digest!,blocked});
  }
  return result;
}

// Enforce explicit minimums against exported objects. A table never counts
// as a chart, and a decorative picture never counts as a diagram.
export function visualGaps(request: string, pages: Frame[], review: PresentationReview) {
  const missing = new Set<string>();
  const counts = { chart: 0, diagram: 0 };
  for (const [i, p] of pages.entries()) {
    const objects = review.manifest?.[i]?.objects ?? [];
    counts.chart += objects.filter(o => o.kind === 'chart').length;
    if (p.revisionGuide) continue;
    const native = objects.some(o => o.kind === 'connector' || o.kind === 'freeform');
    const vector = p.type === 'mermaid' && !/^\s*pie\b/i.test(p.mermaid ?? '') &&
      objects.some(o => o.kind === 'svg' && o.name === 'Mermaid diagram');
    if (native || (vector && !requiresNative(request))) counts.diagram++;
  }
  const numbers = ['zero','one','two','three','four','five','six','seven','eight','nine','ten'];
  for (const m of request.toLowerCase().matchAll(
    /\b(?:(exactly|up to|at most|at least|no more than|maximum of|minimum of)\s+)?(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:(?:editable|native|powerpoint|separate|dedicated|mermaid)\s+)*(charts?|diagrams?|flowcharts?)\b(?!\s+(?:or|\/)\s+(?:an? |editable )*tables?)/g,
  )) {
    const count = Number(m[2]) || numbers.indexOf(m[2]);
    const type = m[3].startsWith('chart') ? 'chart' : 'diagram';
    const actual = counts[type];
    const maximum = /^(up to|at most|no more than|maximum of)$/.test(m[1]);
    if (maximum ? actual > count : actual < count || (m[1] === 'exactly' && actual !== count))
      missing.add('Check the requested ' + type + ' count. The brief specifies ' + m[0] + ' and the export contains ' + actual + '.');
  }
  return [...missing];
}
