import { createHash } from 'node:crypto';
import { verifiedRender, hasLabel } from './rendered-evidence';
import { gridFor } from './text-hint';
import { confirmedAlternative } from './policy';
import { graphOf } from './workflow-pages';
import { workflowSource } from './workflow-fallback';
import { clearLabel, type Point } from './routing';
import { DOMParser } from '@xmldom/xmldom';
import { nativeEquivalent } from './mermaid';
import { linksTo } from './slide-links';
import { openPackage } from '../projects/office';
import { relationships, type Intent } from './intent';
import type { PresentationReview, SlideDefinition } from '@/types/pptx-gen';
import type { Topic } from '../agent-registry/requirements';

const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase().trim();
const contains = (text: string, value: string) => norm(text).includes(norm(value));
const all = (doc: Document | Element, name: string) => Array.from(doc.getElementsByTagName(name));
const nameOf = (shape: Element) => all(shape, 'p:cNvPr')[0]?.getAttribute('name') ?? '';
const copy = (shape: Element) =>
  norm(
    all(shape, 'a:t')
      .map((t) => t.textContent)
      .join(' '),
  );
function geometry(shape: Element) {
  const t = all(shape, 'a:xfrm')[0];
  if (!t) return;
  const off = all(t, 'a:off')[0],
    ext = all(t, 'a:ext')[0];
  const unit = (el: Element, key: string) =>
    el?.hasAttribute(key) ? Number(el.getAttribute(key)) / 914400 : NaN;
  const box = { x: unit(off, 'x'), y: unit(off, 'y'), w: unit(ext, 'cx'), h: unit(ext, 'cy') };
  if (!Object.values(box).every(Number.isFinite) || box.w < 0 || box.h < 0) return;
  return { t, box };
}

// Invert the straight and elbow presets emitted by finishNative. Do not
// trust the planned route when checking the delivered file.
function routeFromXml(c: Element): Point[] {
  const geo = geometry(c);
  if (!geo) return [];
  const {
    t,
    box: { x, y, w, h },
  } = geo;
  const rot = Number(t.getAttribute('rot') || 0);
  if (rot !== 0 && rot !== 5400000) return [];
  const preset = all(c, 'a:prstGeom')[0]?.getAttribute('prst') ?? '';
  const count = preset === 'straightConnector1' ? 1 : Number(/^bentConnector([234])$/.exec(preset)?.[1]);
  if (!count) return [];
  const adj = all(c, 'a:gd').map(
    (g) => Number(/^val (-?\d+)$/.exec(g.getAttribute('fmla') ?? '')?.[1]) / 100000,
  );
  if (adj.length !== Math.max(0, count - 2) || !adj.every(Number.isFinite)) return [];
  const u = adj[0] ?? 1,
    v = adj[1] ?? 1;
  const points = [[0, 0]];
  if (count >= 2) points.push([u, 0]);
  if (count >= 3) points.push([u, v]);
  if (count === 4) points.push([1, v]);
  points.push([1, 1]);
  const sign = (key: string) => (/^(1|true)$/.test(t.getAttribute(key) ?? '') ? -1 : 1);
  return points.map(([a, b]) => {
    const dx = (a - 0.5) * sign('flipH') * w,
      dy = (b - 0.5) * sign('flipV') * h;
    return { x: x + w / 2 + (rot ? -dy : dx), y: y + h / 2 + (rot ? dx : dy) };
  });
}

function endpoints(d: Document) {
  const points = new Map<string, string>();
  for (const g of all(d, 'p:grpSp')) {
    const id = all(g, 'p:cNvPr')[0]?.getAttribute('id');
    const title = all(g, 'p:sp').find((p) =>
      /^(?:Step \d+ title|Region \d+ node title \d+)$/.test(nameOf(p)),
    );
    if (id && title) points.set(id, copy(title));
  }
  const labels = new Map<string, Element | null>();
  for (const shape of all(d, 'p:sp')) {
    const name = nameOf(shape);
    if (name.endsWith(' label')) labels.set(name, labels.has(name) ? null : shape);
  }
  const connectors = all(d, 'p:cxnSp');
  const paths = connectors.map(routeFromXml);
  return connectors.map((c, i) => {
    const end = (tag: string) => points.get(all(c, 'a:' + tag)[0]?.getAttribute('id') ?? '') ?? '';
    const label = labels.get(nameOf(c) + ' label');
    const g = label && geometry(label);
    const attached =
      label &&
      g &&
      g.box.w > 0 &&
      g.box.h > 0 &&
      !/^(1|true)$/.test(all(label, 'p:cNvPr')[0].getAttribute('hidden') ?? '') &&
      clearLabel(
        g.box,
        paths[i],
        paths.filter((_, j) => i !== j),
      );
    return {
      from: end('stCxn'),
      to: end('endCxn'),
      directed: all(c, 'a:tailEnd').some((v) => v.getAttribute('type') === 'triangle'),
      label: attached && label ? copy(label) : undefined,
    };
  });
}
// A connector cannot cross a slide boundary. Only an implicit linear
// sequence can continue via Next, and only between adjacent authored steps.
function boundaryStep(doc: Document, index: 0 | -1) {
  const group = all(doc, 'p:grpSp').filter(g => /^Step \d+$/.test(nameOf(g))).at(index);
  if (!group || /^(1|true)$/.test(all(group, 'p:cNvPr')[0].getAttribute('hidden') ?? '')) return;
  const title = all(group, 'p:sp').find(p => nameOf(p) === nameOf(group) + ' title');
  if (!title || /^(1|true)$/.test(all(title, 'p:cNvPr')[0].getAttribute('hidden') ?? '')) return;
  return { number: Number(nameOf(group).slice(5)), title: copy(title) };
}
// Advisory to the delivery path, blocking for approval. Never infer correctness
// from the heading, a graphic elsewhere or material hidden in speaker notes.
export function semanticReview(
  bytes: Buffer,
  visible: { text: string }[],
  review: PresentationReview,
  slides: SlideDefinition[],
  intent: Intent[],
  brief: string,
) {
  const archive = openPackage(bytes),
    issues = new Set<string>();
  const signatures = new Map<string, { topic: Topic; page: number }>();
  const pages = review.manifest ?? [];
  const rendered = verifiedRender(bytes, review);
  for (const [i, row] of intent.entries()) {
    const mapped = pages.filter((p) => p.source === i + 1);
    let text = mapped.map((p) => visible[p.page - 1]?.text ?? '').join(' ');
    const page = mapped[0]?.page;
    const flag = (reason: string) => issues.add((page ? 'Page ' + page + ' · ' : '') + reason);
    if (!page) {
      flag('Check slide mapping against the approved outline.');
      continue;
    }
    const source = slides[i];
    const entry = mapped[0];
    const mode = entry.workflowFallback;
    let verifiedWorkflow = false;
    // Only accept an export-bound transformation of this exact authored graph.
    // Ordinary pictures and free-form Mermaid remain subject to normal review.
    if (source && mode && mapped.every(p => p.workflowFallback === mode) &&
        review.digest === createHash('sha256').update(bytes).digest('hex')) {
      const graph = graphOf(source);
      const vector = mode === 'vector' && entry.objects.some(o => o.kind === 'svg' && o.name === 'Mermaid diagram');
      const illustration = mode === 'image' && review.finalReview?.digest === review.digest &&
        review.finalReview?.status === 'passed' && review.finalReview.checkedPages?.includes(entry.page) &&
        entry.objects.some(o => o.kind === 'image' && o.name === 'Generated diagram');
      if (graph && mapped.length === 1 && (vector || illustration)) {
        verifiedWorkflow = (['LR','TB'] as const).some(dir => {
          const source = workflowSource(graph,dir);
          return source && createHash('sha256').update(source).digest('hex') === entry.workflowSourceDigest;
        });
        if (verifiedWorkflow)
          text += ' ' + [...graph.nodes.flatMap(n => [n.label,n.detail]), ...graph.edges.map(e => e.label)].join(' ');
      } else if (graph && mode === 'table') {
        const names = new Map(graph.nodes.map(n => [n.id,norm([n.label,n.detail].filter(Boolean).join(' · '))]));
        const rows = mapped.flatMap(p => {
          const xml = archive.readAsText('ppt/slides/slide'+p.page+'.xml');
          const doc = new DOMParser().parseFromString(xml,'application/xml');
          return all(doc,'a:tr').slice(1).map(r => all(r,'a:tc').map(copy));
        });
        const expected = graph.edges.map(e => [names.get(e.from),norm(e.label || '→'),names.get(e.to)]);
        verifiedWorkflow = JSON.stringify(rows) === JSON.stringify(expected);
      }
    }
    // A complete, reviewed ID table represents a workflow only when the
    // actual cells reproduce the authored owners, steps and directed links.
    // Required diagram coverage is checked separately from content fidelity.
    const guide = review.alternatives?.find(a => a.page === page && a.guide && a.from === 'workflow');
    if (guide && mapped.length === 1 && source && confirmedAlternative(review, page) &&
        review.digest === createHash('sha256').update(bytes).digest('hex')) {
      const expected = gridFor(source);
      const doc = new DOMParser().parseFromString(archive.readAsText('ppt/slides/slide' + page + '.xml'), 'application/xml');
      const cells = all(doc, 'a:tr').map(r => all(r, 'a:tc').map(copy));
      if (expected) {
        let [headers, ...rows] = cells;
        const n = expected.headers.length;
        if (headers?.length === n * 2 && headers.every((v,i) => v === headers[i % n])) {
          headers = headers.slice(0,n);
          rows = rows.map(r => r.slice(0,n)).concat(rows.map(r => r.slice(n)));
          if (rows.length === expected.rows.length + 1 && rows.at(-1)?.every(v => !v)) rows.pop();
        }
        verifiedWorkflow = JSON.stringify([headers, ...rows]) ===
          JSON.stringify([expected.headers, ...expected.rows].map(r => r.map(norm)));
      }
      if (!verifiedWorkflow) flag('Check the exported workflow table against the planned connections.');
    }
    // Native chart values and categories are absent from slide text runs.
    // Only count a chart label on the matching rendered page, never in notes
    // or a chart cache. Keep the editable text check for ordinary labels.
    const missing = row.visible?.filter(label => !mapped.some(p =>
      hasLabel(visible[p.page - 1]?.text ?? '', label) ||
      hasLabel(rendered[p.page - 1] ?? '', label),
    ));
    if (missing?.length)
      flag('Restore the required visible evidence or qualifier: ' +
        missing.slice(0, 3).map(label => JSON.stringify(label.slice(0, 90))).join(', '));
    const topic = row.topic;
    // Use the authored source, never the connectors being tested. Auto can
    // fall back to vector output, so first check the committed page layout.
    const nativeFlow = source?.type === 'mermaid' && source.mermaid && source.mermaidMode !== 'vector' &&
      mapped.every(p => ['process', 'swimlane', 'timeline'].includes(p.layout));
    const s = nativeFlow ? nativeEquivalent(source) ?? source : source;
    const reconcile = /inspector/i.test(brief) && /converg|both records|two records/i.test(brief);
    if (
      !s ||
      (!topic &&
        !row.links?.length &&
        !s.processData &&
        !s.swimlaneData &&
        !s.exhibit?.blocks?.some((b) => b.kind === 'graph'))
    )
      continue;
    const savedWorkflow = verifiedWorkflow && guide ? row.recovery?.substitution?.workflow : undefined;
    const { labels, links, decisions, owners } = savedWorkflow ?? relationships(s);
    if (topic && review.teamCoverage?.[topic] !== page && !row.links?.length && !labels.length) continue;
    const signature = JSON.stringify([labels.map(norm), links.map((e) => [e.from, e.to, e.label])]);
    if (topic && labels.length) {
      const prior = signatures.get(signature);
      if (
        prior &&
        prior.topic !== topic &&
        !/same (?:diagram|flow|process)|reuse (?:the )?diagram/i.test(brief)
      ) {
        flag(
          'Different diagram requests share the same steps and connections. Check the ' + topic + ' view.',
        );
        issues.add('Page ' + prior.page + ' · Check the repeated ' + prior.topic + ' diagram.');
      }
      signatures.set(signature, { page, topic });
    }
    const xml = (path: string) => new DOMParser().parseFromString(archive.readAsText(path), 'application/xml') as unknown as Document;
    const docs = mapped.map(p => xml('ppt/slides/slide' + p.page + '.xml'));
    const actual = docs.flatMap(endpoints);
    if (s.type === 'process' && s.processData && !s.processData.edges && !s.processData.lanes &&
        mapped.every(p => p.layout === 'process')) {
      for (let j = 1; j < mapped.length; j++) {
        const prev = mapped[j-1].page;
        const a = boundaryStep(docs[j-1], -1), b = boundaryStep(docs[j], 0);
        if (mapped[j].page === prev+1 && a && b && a.number+1 === b.number &&
            a.title === norm(labels[a.number-1] ?? '') && b.title === norm(labels[b.number-1] ?? '') &&
            linksTo(docs[j-1], xml('ppt/slides/_rels/slide' + prev + '.xml.rels'), 'Navigation', prev+1))
          actual.push({from:a.title, to:b.title, directed:true, label:undefined});
      }
    }
    const expected = links.map((e) => ({ from: labels[e.from - 1], to: labels[e.to - 1], label: e.label }));
    for (const edge of row.links ?? []) {
      if (
        !expected.some(
          (link) =>
            link.from &&
            link.to &&
            norm(link.from) === norm(edge.from) &&
            norm(link.to) === norm(edge.to) &&
            (!edge.label || norm(edge.label) === norm(link.label ?? '')),
        )
      )
        flag('Verify the planned connection and its branch label.');
    }
    for (const edge of verifiedWorkflow ? [] : [...expected, ...(row.links ?? [])]) {
      if (
        !edge.from ||
        !edge.to ||
        !actual.some(
          (a) =>
            a.directed &&
            a.from === norm(edge.from) &&
            a.to === norm(edge.to) &&
            (!edge.label || (a.label === norm(edge.label) && contains(text, edge.label))),
        )
      )
        flag('Check the direction, attachment and label of the planned connection.');
    }
    if (labels.some((v) => !contains(text, v)))
      flag('A required diagram label is missing from the visible slide.');
    if (
      topic === 'architecture' &&
      (!links.length ||
        (!s.exhibit?.blocks?.some((b) => b.kind === 'graph') &&
          !/api|gateway|server|system|portal|platform|database|registry|application|service|layer|queue/i.test(
            labels.join(' '),
          )))
    )
      flag('Show the required system components and directional interfaces.');
    if (
      topic === 'deployment' &&
      !/hosting|hosted|cluster|network|server|environment|zone|region|on.prem|cloud|tenant|runtime|instance|container|data cent|production|staging|infrastructure|boundary|edge node/i.test(
        [...labels, ...owners, s.description ?? ''].join(' '),
      ) &&
      !s.exhibit?.blocks?.some((b) => b.kind === 'layers')
    )
      flag('Identify the deployment environments or hosting boundaries.');
    if (topic === 'timeline' && !s.timelineData?.events.length && !links.length)
      flag('Check the milestone order and dates.');
    if (topic === 'workflow' || topic === 'onboarding') {
      if (!links.length) flag('Show the service steps and handoffs.');
      if (/owner|swimlane|responsib|handoff/i.test(brief) && new Set(owners).size < 2)
        flag('Verify ownership at each handoff.');
      if (
        /if rejected|if denied|conditional|otherwise|return path|rework|resubmit/i.test(brief) &&
        !links.some((e) => e.label && links.some((o) => o !== e && e.from === o.from))
      )
        flag('Show the conditional path and alternate outcome.');
      if (/return path|rework|resubmit/i.test(brief) && !links.some((e) => e.to <= e.from))
        flag('Verify the requested return path.');
    }
    for (const n of decisions) {
      const outgoing = links.filter((e) => e.from === n);
      if (
        outgoing.length < 2 ||
        outgoing.some((e) => !e.label) ||
        new Set(outgoing.map((e) => e.label)).size !== outgoing.length
      )
        flag('Label both outcomes of the decision.');
    }
    if (reconcile && (topic === 'architecture' || labels.some((v) => /inspector/i.test(v)))) {
      const n = labels.findIndex((v) => /inspector/i.test(v)) + 1;
      const branches = links.filter((e) => e.from === n && e.label);
      if (
        !n ||
        new Set(links.filter((e) => e.to === n).map((e) => e.from)).size < 2 ||
        new Set(branches.map((e) => e.to)).size < 2 ||
        new Set(branches.map((e) => norm(e.label!))).size < 2
      )
        flag('Verify both records reach the inspector and both outcomes are shown.');
    }
  }
  return [...issues];
}
