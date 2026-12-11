/**
 * Pure validation + epoch guard for human takeover input.
 *
 * Kept free of Playwright/HTTP imports so it is unit-testable with node:test
 * (repo convention: pure, co-located tests). Payloads are validated but never
 * logged.
 */

import type { InputEvent } from './types';

const INPUT_KEYS = new Set(['Backspace', 'Tab', 'Enter', 'Shift+Tab']);
export const MAX_INPUT_EVENTS = 100;
export const MAX_INPUT_TEXT = 4096;

function num(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function isValidInputEvent(e: unknown): e is InputEvent {
  if (!e || typeof e !== 'object') return false;
  const ev = e as Record<string, unknown>;
  switch (ev.type) {
    case 'click':
      return num(ev.x) && num(ev.y);
    case 'scroll':
      return num(ev.x) && num(ev.y) && num(ev.deltaX) && num(ev.deltaY);
    case 'type':
    case 'paste':
      return typeof ev.text === 'string' && ev.text.length <= MAX_INPUT_TEXT;
    case 'key':
      return INPUT_KEYS.has(ev.key as string);
    default:
      return false;
  }
}

/** Result of checking a human input dispatch against the session state. */
export type InputDispatchCheck =
  | { ok: true }
  | { ok: false; reason: 'not_in_takeover' | 'stale_epoch' };

/**
 * Dispatch-time guard: input is accepted only while the session is in
 * takeover AND the event's epoch matches the current takeover period.
 * Late events after handback carry a stale epoch and are rejected —
 * passwords and Enter presses are never replayed.
 */
export function checkInputDispatch(
  state: string,
  eventEpoch: number,
  currentEpoch: number
): InputDispatchCheck {
  if (state !== 'takeover') return { ok: false, reason: 'not_in_takeover' };
  if (eventEpoch !== currentEpoch) return { ok: false, reason: 'stale_epoch' };
  return { ok: true };
}
