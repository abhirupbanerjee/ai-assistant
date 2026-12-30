// Research only. Ordinary presentations and local pilot rendering are separate.
// The start threshold is fixed in USD, independent of the configured hard cap.
export const researchStartMicros = 7_500_000;
export const researchCeilingMicros = 10_000_000;

export function researchCap(budgetCents: number) {
  return Math.min(budgetCents * 10_000, researchCeilingMicros);
}
