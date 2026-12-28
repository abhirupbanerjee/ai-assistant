import type { PresentationReview } from '@/types/pptx-gen';
export function confirmedAlternative(review: PresentationReview, page: number) {
  const a = review.alternatives?.find(item => item.page === page);
  const final = review.finalReview;
  return !!(a && !a.blocked && a.digest === review.digest && final?.digest === a.digest &&
    final.checkedPages?.includes(page) && final.acceptedAlternatives?.includes(page) &&
    !final.reusedPages?.includes(page) && (review.physicalMap ?? review.manifest)?.[page-1]?.source === a.source);
}

export function alternativeNotice(item: NonNullable<PresentationReview['alternatives']>[number]) {
  const prefix = 'Slide ' + item.page;
  if (item.to === 'text') return prefix + ' retains the full text without the optional illustration.';
  if (item.to === 'mermaid') return prefix + ' uses a verified Mermaid diagram.';
  return prefix + (item.from === 'chart' ? ' presents the chart values in an editable table.' :
    item.from === 'workflow' ? ' lists the workflow connections in an editable table.' :
      ' presents the complete data in a reformatted editable table.');
}

// Keep this predicate free of server dependencies so the same rules apply
// when a stored result is read back from a project or an agent payload.
export function releasable(review: PresentationReview | undefined, digest?: string) {
  if (
    !review ||
    review.passed !== true ||
    !!review.dataWarnings?.length ||
    review.verified !== 'render' ||
    !Array.isArray(review.issues) ||
    review.issues.length ||
    review.finalReview?.unresolvedIssues?.length ||
    !Number.isSafeInteger(review.pages) ||
    review.pages <= 0 ||
    !review.digest ||
    !/^[a-f0-9]{64}$/.test(review.digest) ||
    digest !== review.digest
  )
    return false;
  if (review.alternatives?.length) {
    const pages = review.alternatives.map(a => a.page);
    if (new Set(pages).size !== pages.length || pages.some(page => !confirmedAlternative(review, page)) ||
        review.finalReview?.status !== 'passed' || review.finalReview.verificationFailure) return false;
  }
  if (review.receipt) {
    const r = review.receipt, final = review.finalReview;
    const checked = new Set(final?.checkedPages);
    const reused = final?.reusedPages ?? [];
    if (new Set(reused).size !== reused.length || reused.some(n => !checked.has(n)) ||
        r.layoutPages?.length || r.evidencePages?.length) return false;
    if (r.version !== 2 || r.digest !== digest || !['Approved', 'Approved with advisories'].includes(r.disposition)
        || r.blockers.length || r.unchecked.length || r.exceptions.length || r.requirementGaps.length
        || r.findings.some(f=>f.state!=='resolved') || !final || final.verificationFailure
        || checked.size !== review.pages || final.checkedPages?.length !== review.pages
        || [...checked].some(n => !Number.isInteger(n) || n<1 || n>review.pages)) return false;
  }
  const c = review.checks;
  return (
    !!c &&
    c.content === 'passed' &&
    c.editability === 'passed' &&
    c.render === 'passed' &&
    c.layout === 'passed' &&
    (c.design === 'passed'
      ? review.finalReview?.status === 'passed' && review.finalReview.digest === digest &&
        review.finalReview.pages === review.pages &&
        (review.finalReview.reviewedPages ?? review.finalReview.pages) === review.pages && !!review.finalReview.model
      : !review.finalReview && !review.brief?.reviewRequired && c.design === 'not_requested')
  );
}
export const designPending = 'Independent design review requested. Review the rendered slides before release.';
export function conclude(
  review: PresentationReview,
  structure: string[],
  rendered: boolean,
  content: string[],
) {
  const layout = /overlap|outside|clipped|placement|intersects|beyond|spillover|boundary|distorted/i;
  const coverage =
    /content|table cells|chart data|workbook data|evidence|source revision|incorrect graph|changed layer/i;
  const issues = review.issues;
  review.checks = {
    content: content.length || issues.some((v) => coverage.test(v)) ? 'failed' : 'passed',
    editability: structure.some((v) => !layout.test(v) && !coverage.test(v)) ? 'failed' : 'passed',
    layout: issues.some((v) => layout.test(v)) ? 'failed' : rendered ? 'passed' : 'unavailable',
    render: rendered
      ? issues.some((v) => !structure.includes(v) && !content.includes(v))
        ? 'failed'
        : 'passed'
      : 'unavailable',
    design: review.brief?.reviewRequired ? 'unavailable' : 'not_requested',
  };
  if (review.brief?.reviewRequired)
    issues.push(designPending);
  if (!releasable(review, review.digest)) {
    review.passed = false;
    review.verified = 'draft';
  }
}
