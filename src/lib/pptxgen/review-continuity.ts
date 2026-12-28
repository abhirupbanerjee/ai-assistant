import type { PresentationReview } from '@/types/pptx-gen';
import { fingerprint } from './disposition';
import { pageSignatures, type Base } from './revisions';
import type { Candidate } from './produce';
import type { Story } from './storyboard';
import type { ReviewOptions } from './review-agent';

export type PageProof = { page: number; key: string; model: string; localOnly?: boolean };
export type ReviewRecord = { digest: string; pages: PageProof[] };
export type Continuity = { prior?: ReviewRecord; current?: ReviewRecord };

// This is host-only state in the encrypted revision snapshot. Never import
// proofs from the writer, another thread, an unbound deck or a structural edit.
export function reviewContinuity(base?: Base): Continuity {
  const previous = base?.data.reviewRecord;
  if (
    !base ||
    base.structural ||
    !base.indices.length ||
    !previous?.pages.length ||
    previous.digest !== base.label.digest ||
    fingerprint(base.bytes) !== previous.digest
  )
    return {};
  const selected = new Set(base.indices.map((i) => base.data.scenes[i].id));
  return {
    prior: {
      digest: previous.digest,
      pages: previous.pages.filter(
        (p) => base.data.pages[p.page - 1] && !selected.has(base.data.pages[p.page - 1]),
      ),
    },
  };
}

// A clean reviewer response cannot override a subsequent source, requirement
// or technical finding. Exclude those pages after the final receipt is sealed.
export function retainChecks(
  record: ReviewRecord | undefined,
  r: PresentationReview,
): ReviewRecord | undefined {
  const receipt = r.receipt;
  if (!record || !receipt || !r.digest || receipt.digest !== r.digest || record.digest !== r.digest) return;
  const blocked = new Set([...receipt.unchecked, ...receipt.exceptions]);
  for (const f of receipt.findings) {
    if (f.state === 'resolved') continue;
    if (!f.pages.length) return;
    f.pages.forEach((n) => blocked.add(n));
  }
  for (const e of r.evidence ?? []) if (e.status === 'unverified') blocked.add(e.page);
  const pages = record.pages.filter(
    (p) => !p.localOnly && r.finalReview?.checkedPages?.includes(p.page) && !blocked.has(p.page),
  );
  return pages.length ? { digest: r.digest, pages } : undefined;
}

// Bind each visual check to the Office slide including notes and assets,
// its rendered pixels, position, shared decision context and source material.
// A failure to determine identity always falls back to a fresh review.
export function reviewKeys(story: Story, deck: Candidate, options: ReviewOptions, images: string[]) {
  try {
    const r = deck.review;
    if (
      !deck.pdf ||
      r.digest !== fingerprint(deck.buffer) ||
      r.pages !== images.length ||
      r.checks?.layout !== 'passed' ||
      r.checks.render !== 'passed' ||
      r.checks.editability !== 'passed'
    )
      return [];
    const signatures = pageSignatures(deck.buffer, r.pages);
    const shared = fingerprint([
      'pptx-review-v1',
      story.title,
      story.brief,
      story.decisionData,
      deck.resolvedFigures ?? story.figures,
      story.evidenceMap,
      !!story.protectHintNotes,
      deck.plan.pages.map((p, i) => p.sourceIndex ?? i),
      options.related,
      options.batch,
    ]);
    return signatures.map((signature, i) => {
      const p = deck.plan.pages[i];
      if (!p || p.revisionGuide || r.alternatives?.some(a => a.page === i+1) || !images[i]) return '';
      const source = p.sourceIndex ?? i;
      const evidence = options.evidenceFor?.([p]) ?? options.publicEvidence;
      return fingerprint([
        shared,
        i,
        signature,
        images[i],
        evidence,
        story.intent?.[source],
        p.claims,
        p.evidence,
      ]);
    });
  } catch {
    return [];
  }
}
