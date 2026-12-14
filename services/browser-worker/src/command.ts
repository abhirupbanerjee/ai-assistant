/** Reject expired or replayed deliveries before interacting with the page.
 * Dedupe is scoped to one live session. Never retain command payloads. */
export function acceptCommand(delivery: unknown, sessionId: string, revision: string | undefined,
  processed: Map<string, number>, now = Date.now()) {
  if (!delivery || typeof delivery !== 'object') return false;
  const d = delivery as Record<string, unknown>;
  if (d.version !== 1 || d.sessionId !== sessionId || typeof d.id !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(d.id) || typeof d.expires !== 'number' || !Number.isSafeInteger(d.expires) ||
      d.expires <= now || d.expires > now + 90000 || processed.has(d.id) ||
      (d.expectedRevision !== undefined && d.expectedRevision !== revision)) return false;
  for (const [id, expiry] of processed) if (expiry <= now) processed.delete(id);
  processed.set(d.id, d.expires);
  return true;
}
