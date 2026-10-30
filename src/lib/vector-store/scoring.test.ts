import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeWithRRF, passesSimilarityThreshold } from './scoring';

test('30 dense + zero sparse results survive cosine post-filtering without mutating inputs', () => {
  const dense = Array.from({ length: 30 }, (_, id) => ({ id, score: 0.9 - id * 0.01 }));
  const fused = mergeWithRRF(dense, []);
  assert.equal(fused.length, 30);
  assert.equal(fused[0].score, 1 / 61);
  assert.equal(fused.filter(point => passesSimilarityThreshold(point.score, 0.3, 'rrf')).length, 30);
  assert.equal(dense[0].score, 0.9);
  assert.deepEqual(fused.map(point => point.id), dense.map(point => point.id));
});

test('fusion deduplicates shared hits, preserves lexical-only hits, and ranks combined evidence first', () => {
  const fused = mergeWithRRF([{ id: 'dense', score: 0.9 }, { id: 'both', score: 0.8 }],
    [{ id: 'both', score: 200 }, { id: 'sparse', score: 100 }]);
  assert.deepEqual(fused.map(point => point.id), ['both', 'dense', 'sparse']);
  assert.equal(fused[0].score, 1 / 62 + 1 / 61);
  assert.ok(fused.every(point => passesSimilarityThreshold(point.score, 0.8, 'rrf')));
});

test('dense thresholds, including zero and boundary values, retain their semantics', () => {
  assert.equal(passesSimilarityThreshold(0.29, 0.3), false);
  assert.equal(passesSimilarityThreshold(0.3, 0.3, 'similarity'), true);
  assert.equal(passesSimilarityThreshold(0, 0, 'similarity'), true);
  for (const kind of ['similarity', 'rrf'] as const) {
    assert.equal(passesSimilarityThreshold(NaN, 0, kind), false);
    assert.equal(passesSimilarityThreshold(Infinity, 0, kind), false);
  }
});
