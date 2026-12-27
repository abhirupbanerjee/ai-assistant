// Shared by the admin form, tool schema, planner and review worker.
export const MAX_SLIDES = 100;
export const MIN_SLIDE_LIMIT = 5;
export const DEFAULT_REVIEWER_OUTPUT_TOKENS = 64_000;
export const MAX_REVIEWER_OUTPUT_TOKENS = 128_000;

export function validReviewerOutputTokens(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= MAX_REVIEWER_OUTPUT_TOKENS;
}

export function reviewerOutputTokens(value: unknown) {
  return validReviewerOutputTokens(value) ? value : DEFAULT_REVIEWER_OUTPUT_TOKENS;
}

export function validSlideLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= MIN_SLIDE_LIMIT && value <= MAX_SLIDES;
}

export function presentationBudget(value: unknown) {
  // Older tool configurations may store a numeric string.
  const limit = typeof value === 'string' ? Number(value) : value;
  return validSlideLimit(limit) ? limit : MAX_SLIDES;
}

export function budgetInstructions(value: unknown) {
  return `Plan at most ${presentationBudget(value)} rendered slides including cover, closing and pagination. This is a ceiling, not a target. Respect any smaller requested count. Leave room for tables that may split. Keep labels and essential evidence visible. Put secondary detail in notes. Follow the selected page scope for an edit.`;
}
