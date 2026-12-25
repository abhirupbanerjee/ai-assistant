import { DOMParser } from '@xmldom/xmldom';
import { openPackage } from '../projects/office';
import { relationships, type Intent } from './intent';
import type { PresentationReview, SlideDefinition } from '@/types/pptx-gen';
import type { Topic } from '../agent-registry/requirements';

const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase().trim();
const contains = (text: string, value: string) => norm(text).includes(norm(value));
const all = (doc: Document | Element, name: string) => Array.from(doc.getElementsByTagName(name));
function endpoints(xml: string) {
  const d = new DOMParser().parseFromString(xml, 'application/xml') as unknown as Document;
  const points = new Map<string, string>();
  for (const g of all(d, 'p:grpSp')) {
    const id = all(g, 'p:cNvPr')[0]?.getAttribute('id');
    if (id)
      points.set(
        id,
        all(g, 'a:t')
          .map((t) => t.textContent)
          .join(' '),
      );
  }
  return all(d, 'p:cxnSp').map((c) => {
    const end = (tag: string) => points.get(all(c, 'a:' + tag)[0]?.getAttribute('id') ?? '') ?? '';
    return {
      from: end('stCxn'),
      to: end('endCxn'),
      directed: all(c, 'a:tailEnd').some((v) => v.getAttribute('type') !== 'none'),
    };
  });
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
  for (const [i, row] of intent.entries()) {
    const mapped = pages.filter((p) => p.source === i + 1);
    const text = mapped.map((p) => visible[p.page - 1]?.text ?? '').join(' ');
    const page = mapped[0]?.page;
    const flag = (reason: string) => issues.add((page ? 'Page ' + page + ' · ' : '') + reason);
    if (!page) {
      flag('Check slide mapping against the approved outline.');
      continue;
    }
    if (row.visible?.some((label) => !contains(text, label)))
      flag('Restore the required visible evidence or qualifier.');
    const s = slides[i],
      topic = row.topic;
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
    const { labels, links, decisions, owners } = relationships(s);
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
    const actual = mapped.flatMap((p) => endpoints(archive.readAsText('ppt/slides/slide' + p.page + '.xml')));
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
    for (const edge of [...expected, ...(row.links ?? [])]) {
      if (
        !edge.from ||
        !edge.to ||
        !actual.some((a) => a.directed && contains(a.from, edge.from) && contains(a.to, edge.to)) ||
        (edge.label && !contains(text, edge.label))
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
