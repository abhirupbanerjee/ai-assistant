/**
 * Tests for the worker's takeover input guard (validation + epoch semantics).
 * Run: cd services/browser-worker && npx tsx --test src/input.test.ts
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkInputDispatch, isValidInputEvent, MAX_INPUT_TEXT } from './input';

// ===== checkInputDispatch =====

test('accepts input while in takeover with matching epoch', () => {
  assert.deepEqual(checkInputDispatch('takeover', 3, 3), { ok: true });
});

test('rejects input when not in takeover (e.g. resumed to observing)', () => {
  const r = checkInputDispatch('observing', 3, 3);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, 'not_in_takeover');
});

test('rejects late events after handback (stale epoch)', () => {
  const r = checkInputDispatch('takeover', 2, 3);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, 'stale_epoch');
});

test('rejects events from before a fresh takeover period', () => {
  const r = checkInputDispatch('takeover', 5, 6);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, 'stale_epoch');
});

test('rejects agent-controlled states even with matching epoch', () => {
  for (const state of ['created', 'observing', 'needs_form_input', 'final_confirm', 'completed']) {
    assert.equal(checkInputDispatch(state, 1, 1).ok, false, state);
  }
});

// ===== isValidInputEvent =====

test('accepts the whitelisted event shapes', () => {
  assert.equal(isValidInputEvent({ type: 'click', x: 10, y: 20 }), true);
  assert.equal(isValidInputEvent({ type: 'scroll', x: 1, y: 2, deltaX: 0, deltaY: -120 }), true);
  assert.equal(isValidInputEvent({ type: 'type', text: 'a' }), true);
  assert.equal(isValidInputEvent({ type: 'paste', text: 'secret' }), true);
  for (const key of ['Backspace', 'Tab', 'Enter', 'Shift+Tab']) {
    assert.equal(isValidInputEvent({ type: 'key', key }), true, key);
  }
});

test('rejects malformed or non-whitelisted events', () => {
  assert.equal(isValidInputEvent(null), false);
  assert.equal(isValidInputEvent('click'), false);
  assert.equal(isValidInputEvent({ type: 'click' }), false); // missing coords
  assert.equal(isValidInputEvent({ type: 'click', x: '10', y: 20 }), false); // string coord
  assert.equal(isValidInputEvent({ type: 'click', x: NaN, y: 20 }), false); // NaN coord
  assert.equal(isValidInputEvent({ type: 'key', key: 'F12' }), false); // not whitelisted
  assert.equal(isValidInputEvent({ type: 'navigate', url: 'https://x' }), false); // agent action
  assert.equal(isValidInputEvent({ type: 'type', text: 'x'.repeat(MAX_INPUT_TEXT + 1) }), false);
});

test('text length boundary is inclusive', () => {
  assert.equal(isValidInputEvent({ type: 'paste', text: 'x'.repeat(MAX_INPUT_TEXT) }), true);
});
