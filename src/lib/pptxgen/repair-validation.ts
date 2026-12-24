import type { RepairGroup } from './author-repair';
import type { Candidate } from './produce';
import { fingerprint } from './disposition';
import { designPending } from './policy';
import { SlideProblem } from './problem';

class InvalidRevision extends Error {
  constructor(readonly code: string, readonly slides: number[] = [], readonly terminal = false) {
    super(code);
  }
}

export function checkRevision(base: Candidate, next: Candidate, authorized: Set<number>,
  seen: Set<string | undefined>) {
  const { review, plan } = next;
  const checks = review.checks;
  if (!review.digest || fingerprint(next.buffer) !== review.digest)
    throw new InvalidRevision('revision_digest', [], true);
  if (seen.has(review.digest)) throw new InvalidRevision('unchanged_revision');
  if (review.pages !== base.review.pages || plan.pages.length !== base.plan.pages.length)
    throw new InvalidRevision('page_count_changed');
  if (review.production?.renderer?.failure)
    throw new InvalidRevision(review.production.renderer.failure, [], true);
  for (const [i, p] of plan.pages.entries()) {
    const before = base.plan.pages[i], id = (p.sourceIndex ?? i) + 1;
    if (p.sourceIndex !== before.sourceIndex) throw new InvalidRevision('page_map_changed');
    if (!authorized.has(id) && fingerprint(p) !== fingerprint(before))
      throw new InvalidRevision('unrelated_change');
  }
  const added = review.issues.filter(i => i !== designPending && !base.review.issues.includes(i));
  const affected = added.flatMap(issue => {
    const page = /^(?:Page|Slide) (\d+)\b/.exec(issue);
    return page && plan.pages[Number(page[1])-1] ? [(plan.pages[Number(page[1])-1].sourceIndex ?? Number(page[1])-1)+1] : [];
  });
  if (!checks || checks.layout === 'failed') throw new InvalidRevision('revision_layout', affected);
  if (checks.editability === 'failed') throw new InvalidRevision('revision_editability', affected);
  if (!next.pdf || checks.render !== 'passed' || checks.layout !== 'passed' || checks.editability !== 'passed')
    throw new InvalidRevision('revision_render', affected);
  if (added.length) throw new InvalidRevision('new_findings', affected);
}

// Preserve a successful prefix while isolating a failing atomic group. Only
// the final, combined candidate goes to the reviewer. Every attempt counts.
export async function isolateRepairs(
  proposals: RepairGroup[],
  build: (groups: RepairGroup[]) => Promise<Candidate>,
  reject: (group: RepairGroup, reason: string) => void,
  allowed: () => boolean,
) {
  const queue = [proposals];
  let valid: RepairGroup[] = [];
  let candidate: Candidate | undefined;
  while (queue.length) {
    const group = queue.shift()!;
    if (!allowed()) {
      for (const g of [...group, ...queue.flat()]) reject(g, 'repair_budget');
      break;
    }
    const combined = [...valid, ...group];
    try {
      candidate = await build(combined);
      valid = combined;
    } catch (error) {
      const failure = error instanceof InvalidRevision ? error :
        error instanceof SlideProblem ? new InvalidRevision(error.code, error.affected) :
        (error as {code?: string})?.code === 'revision_evidence' ?
          new InvalidRevision('revision_evidence', [(error as {slide: number}).slide]) :
          new InvalidRevision('rebuild_failed');
      if (failure.terminal) {
        for (const g of [...group, ...queue.flat()]) reject(g, failure.code);
        break;
      }
      const bad = group.filter(g => g.slides.some(n => failure.slides.includes(n)));
      if (bad.length) {
        for (const g of bad) reject(g, failure.code);
        const others = group.filter(g => !bad.includes(g));
        if (others.length) queue.unshift(others);
      } else if (group.length > 1) {
        const mid = Math.ceil(group.length / 2);
        queue.unshift(group.slice(0, mid), group.slice(mid));
      } else reject(group[0], failure.code);
    }
  }
  return { groups: valid, candidate };
}
