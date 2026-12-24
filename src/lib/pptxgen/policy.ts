import type { PresentationReview } from '@/types/pptx-gen';
// Keep this predicate free of server dependencies so the same rules apply
// when a stored result is read back from a project or an agent payload.
export function releasable(review: PresentationReview | undefined, digest?: string) {
  if (
    !review ||
    review.passed !== true ||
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
