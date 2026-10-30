import type { VectorQueryResult } from './types';

interface RankedPoint {
  id: string | number;
  score: number;
}

/** Rank fusion is an ordering signal, not cosine similarity or a probability. */
export function mergeWithRRF<T extends RankedPoint>(dense: T[], sparse: T[], k = 60): T[] {
  const points = new Map<string | number, T>();
  const scores = new Map<string | number, number>();
  for (const results of [dense, sparse]) {
    for (const [rank, point] of results.entries()) {
      if (!points.has(point.id)) points.set(point.id, point);
      scores.set(point.id, (scores.get(point.id) ?? 0) + 1 / (k + rank + 1));
    }
  }
  return Array.from(points.values(), point => ({ ...point, score: scores.get(point.id)! }))
    .sort((a, b) => b.score - a.score);
}

/** Dense candidates are thresholded before fusion; sparse candidates are lexical matches. */
export function passesSimilarityThreshold(
  score: number,
  threshold: number,
  scoreKind: VectorQueryResult['scoreKind'] = 'similarity',
): boolean {
  return Number.isFinite(score) && (scoreKind === 'rrf' || score >= threshold);
}
