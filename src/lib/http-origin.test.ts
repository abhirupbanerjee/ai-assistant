/**
 * Tests for the pure same-origin check used by browser-session routes.
 * Run: npx tsx --test src/lib/http-origin.test.ts
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSameOrigin } from './http-origin';

function reqWith(headers: Record<string, string>): { headers: Headers } {
  return { headers: new Headers(headers) };
}

test('allows requests with no Origin header (server-to-server callers)', () => {
  assert.equal(isSameOrigin(reqWith({ host: 'app.example.com' })), true);
});

test('allows same-origin requests', () => {
  assert.equal(
    isSameOrigin(reqWith({ host: 'app.example.com', origin: 'https://app.example.com' })),
    true
  );
});

test('rejects cross-site requests (CSRF)', () => {
  assert.equal(
    isSameOrigin(reqWith({ host: 'app.example.com', origin: 'https://evil.example.com' })),
    false
  );
});

test('rejects requests with Origin but no Host', () => {
  assert.equal(isSameOrigin(reqWith({ origin: 'https://app.example.com' })), false);
});

test('rejects malformed Origin headers', () => {
  assert.equal(isSameOrigin(reqWith({ host: 'app.example.com', origin: 'not a url' })), false);
});
