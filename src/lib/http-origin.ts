/**
 * Pure same-origin check for user-driven API routes. Free of DB/auth imports
 * so it is unit-testable with node:test.
 */

/**
 * Same-origin check for mutating session routes. Cross-site requests
 * (CSRF-style) are rejected. A missing Origin header is allowed for
 * non-browser callers that already pass the session-cookie auth check.
 */
export function isSameOrigin(request: Pick<Request, 'headers'>): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  const host = request.headers.get('host');
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
