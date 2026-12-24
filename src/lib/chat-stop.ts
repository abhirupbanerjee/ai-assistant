import { sql } from 'kysely';
import { getReadyDb } from './db/kysely';

// One submission per HTTP attempt, including Resume. A tab closing is not a stop.
// A short-lived marker also covers Stop racing the initial request or another worker.
export const validAttempt = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);

export async function requestStop(thread: string, attempt: string) {
  const db = await getReadyDb();
  await sql`INSERT INTO chat_stops(thread_id,attempt) VALUES (${thread},${attempt}::uuid)
    ON CONFLICT DO NOTHING`.execute(db);
  await sql`DELETE FROM chat_stops WHERE created_at < now()-interval '1 hour'`.execute(db);
}

export function watchStop(thread: string, attempt: string) {
  const controller = new AbortController();
  const {signal} = controller;
  let pending = false;
  const check = async () => {
    signal.throwIfAborted();
    const db = await getReadyDb();
    const {rows} = await sql`SELECT 1 FROM chat_stops WHERE thread_id=${thread}
      AND attempt=${attempt}::uuid AND created_at > now()-interval '1 hour'`.execute(db);
    if (rows.length) controller.abort(new Error('Generation stopped.'));
    signal.throwIfAborted();
  };
  const timer = setInterval(async () => {
    if (pending || signal.aborted) return;
    pending = true;
    try { await check(); }
    catch { if (!signal.aborted) console.warn('[Chat] Stop check unavailable'); }
    finally { pending = false; }
  }, 1000);
  timer.unref();
  return {signal, check, close: () => clearInterval(timer)};
}
