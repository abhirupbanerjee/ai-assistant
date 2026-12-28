import { warningIssue } from './data-warning';
import { createHash } from 'node:crypto';
import type { PresentationReview, PresentationDisposition } from '@/types/pptx-gen';
import { designPending, confirmedAlternative, alternativeNotice } from './policy';

export const fingerprint = (value: unknown) =>
  createHash('sha256')
    .update(Buffer.isBuffer(value) ? value : JSON.stringify(value))
    .digest('hex');
const unique = <T>(list: T[]) => [...new Set(list)];
const location = (text: string) =>
  unique(
    [...text.matchAll(/\b(?:page|slide)s?\s+(\d+)(?:[–-](\d+))?/gi)].flatMap((m) =>
      [+m[1], Number(m[2])].filter((n) => n > 0),
    ),
  );
const hint = /^Page \d+ uses a (?:text hint|fallback)/i;
const incomplete =
  /^(?:Renderer queue busy\.|Render service (?:disabled|could not verify this draft)\.|Final presentation review unavailable|Some pages could not be verified|Independent design review requested|Slide data inspection unavailable|Independent review (?:unavailable|disabled))/i;
const requirement =
  /requested|mandatory|include (?:a dedicated|an editable)|required (?:architecture|flow|diagram|content|slide)|missing (?:architecture|diagram|workflow)/i;

// Fold observations only after all validators have seen the selected bytes.
export function sealReview(r: PresentationReview, bytes: Buffer, holds: string[] = [], extra: string[] = [],
  reasons: ReadonlyMap<number, 'layout' | 'workflow' | 'evidence'> = new Map()) {
  const digest = fingerprint(bytes),
    f = r.finalReview;
  if (!r.pages || digest !== r.digest || (f && (f.digest !== digest || f.pages !== r.pages)))
    throw Error('Presentation receipt mismatch');
  if (r.manifest) {
    if (r.manifest.length !== r.pages || r.manifest.some((m, i) => m.page !== i + 1 || m.source < 1))
      throw Error('Invalid physical slide map');
    const counts = new Map<number, number>();
    r.physicalMap = r.manifest.map((m) => {
      const part = (counts.get(m.source) ?? 0) + 1;
      counts.set(m.source, part);
      return {
        id: 's' + m.source + '-p' + part,
        source: m.source,
        ...(m.workflowFallback && {workflowFallback:m.workflowFallback}),
        part,
        objects: m.objects.map((o) => o.id),
        fingerprint: fingerprint(m),
      };
    });
  }
  const checked = new Set(f?.checkedPages ?? []);
  if (
    f &&
    (f.checkedPages?.length !== checked.size ||
      checked.size !== f.reviewedPages ||
      [...checked].some((n) => !Number.isInteger(n) || n < 1 || n > r.pages))
  )
    throw Error('Invalid page coverage');
  const reused = f?.reusedPages ?? [];
  if (new Set(reused).size !== reused.length || reused.some(n => !checked.has(n)))
    throw Error('Invalid carried page coverage');
  const unchecked = Array.from({ length: r.pages }, (_, i) => i + 1).filter((n) => !checked.has(n));
  // A visible warning is a release blocker even if a later review call returns no findings.
  const substitutions: string[] = (r.dataWarnings ?? []).map(warningIssue);
  for (const a of r.alternatives ?? []) {
    if (a.digest !== digest || a.source !== r.manifest?.[a.page - 1]?.source)
      throw Error('Alternative page mapping mismatch');
    if (a.blocked) substitutions.push('Page ' + a.page + ' · ' + a.blocked);
    if (!confirmedAlternative(r, a.page)) {
      if (!r.issues.some(s => s.startsWith('Page ' + a.page + ' uses a fallback.')))
        substitutions.push('Page ' + a.page + ' uses a fallback. Independent confirmation is outstanding.');
    } else if (a.to !== 'mermaid') {
      r.warnings = unique([...r.warnings, alternativeNotice(a)]);
    }
  }
  const all = unique(
    [...r.issues, ...(f?.unresolvedIssues ?? []), ...holds, ...extra, ...substitutions].filter((i) => i !== designPending),
  );
  const hints = all.filter((i) => hint.test(i)),
    exceptions = unique(hints.flatMap(location));
  const gaps = all.filter((i) => !hint.test(i) && !incomplete.test(i) && requirement.test(i));
  const blockers = all.filter((i) => {
    if (hint.test(i) || incomplete.test(i)) return false;
    // A reviewer describing an already recorded placeholder adds no second defect.
    return !(
      /^Page \d+ · format ·/i.test(i) &&
      location(i).every((n) => exceptions.includes(n)) &&
      /text hint|placeholder|substitut|replaced by|rebuild (?:the|this)|speaker notes instead/i.test(i) &&
      !requirement.test(i)
    );
  });
  for (const note of hints) {
    if (/uses a fallback\..*(?:content withheld pending verification|unverified details were withheld)/i.test(note))
      blockers.push('Page ' + location(note)[0] + ' · Verify the withheld content before release.');
  }
  if (r.checks) {
    const { layout, editability, render } = r.checks;
    if ([layout, editability, render].includes('failed') && !blockers.length)
      blockers.push('Technical validation failed.');
    if (extra.some((i) => !incomplete.test(i))) r.checks.content = 'failed';
    if (r.checks.content === 'failed' && !blockers.length && !exceptions.length)
      blockers.push('Content validation failed.');
  }
  const pending =
    unchecked.length > 0 ||
    !!f?.verificationFailure ||
    !f?.model ||
    all.some((i) => incomplete.test(i)) ||
    !r.checks ||
    [r.checks.render, r.checks.editability, r.checks.layout].some((x) => x !== 'passed');
  const advisories = unique([...(f?.minorNotes ?? []), ...r.warnings]);
  const disposition: PresentationDisposition =
    blockers.length || gaps.length
      ? 'Draft'
      : pending
        ? 'Verification incomplete'
        : exceptions.length
          ? 'Delivered with exceptions'
          : !r.passed ||
              f?.status !== 'passed' ||
              r.checks?.design !== 'passed' ||
              r.checks.content !== 'passed'
            ? 'Draft'
            : advisories.length
              ? 'Approved with advisories'
              : 'Approved';
  r.passed = disposition === 'Approved' || disposition === 'Approved with advisories';
  r.verified = r.passed ? 'render' : 'draft';
  const coverage = unchecked.length ? 'Pages awaiting review: ' + unchecked.join(', ') : '';
  r.issues = unique(
    [...blockers, ...all.filter((i) => incomplete.test(i)), coverage, ...hints].filter(Boolean),
  );
  if (!r.passed && !r.issues.length) r.issues.push('Independent review unavailable or unresolved.');
  if (f) f.unresolvedIssues = [...r.issues];
  const record = (issue: string, state: 'open' | 'resolved' | 'exception') => {
    // A diagram label or a proof can itself contain one or more arrows.
    const match = state === 'resolved'
      ? r.verifiedFindings?.find(f => f.issue + ' → ' + f.proof === issue)
      : undefined;
    const text = match?.issue ?? issue;
    const proof = match?.proof;
    return { id: fingerprint(text).slice(0, 16), issue: text, pages: location(text), state, proof };
  };
  // Classify only open findings. The server knows why each replacement
  // was made, even when protected notes use the same wording for all holds.
  const evidence = new Set<number>(), layout = new Set<number>();
  for (const issue of [...hints, ...blockers]) {
    const primary = /^(?:Slide|Page) (\d+)\b/i.exec(issue);
    for (const n of primary ? [Number(primary[1])] : location(issue)) {
      if (n < 1 || n > r.pages) continue;
      const reason = reasons.get(n);
      if (hint.test(issue) && reason) {
        (reason === 'evidence' ? evidence : layout).add(n);
      } else if (/^Page \d+ uses a fallback\./i.test(issue) && !/withheld|evidence|verification/i.test(issue)) {
        layout.add(n);
      } else if (/original layout did not fit|review the layout|^(?:Page|Slide) \d+\s*·\s*(?:format|layout)\s*·/i.test(issue)) {
        // A format finding can quote a node such as "Evidence complete?".
        // Only separate evidence findings should create an evidence action.
        layout.add(n);
      }
      else if (/\b(evidence|citations?|sources?|unsourced|unsupported|unverified|unsubstantiated|withheld|misattributed)\b/i.test(issue)) evidence.add(n);
      else if (/\b(format|layout|overlap\w*|clipped|overflow|legib\w*|connector\w*|flowchart|diagram|workflow)\b/i.test(issue)) layout.add(n);
    }
  }
  r.receipt = {
    version: 2,
    disposition,
    digest,
    unchecked,
    exceptions,
    evidencePages: [...evidence].sort((a,b) => a-b),
    layoutPages: [...layout].sort((a,b) => a-b),
    blockers,
    requirementGaps: gaps,
    manifestDigest: r.physicalMap ? fingerprint(r.physicalMap) : undefined,
    findings: [
      ...blockers.map((i) => record(i, 'open')),
      ...hints.map((i) => record(i, 'exception')),
      ...unique(r.correctedIssues ?? []).map((i) => record(i, 'resolved')),
    ],
  };
  const last = r.attempts?.at(-1);
  if (last?.digest === digest)
    Object.assign(last, { verified: r.verified, passed: r.passed, issues: [...r.issues] });
  return r;
}
