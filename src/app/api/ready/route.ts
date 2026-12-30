import { getReadyDb } from '@/lib/db/kysely';
import { designReady } from '@/lib/design-library/schedule';

export const dynamic = 'force-dynamic';

// Warm up the same database and migration path as real requests. No diagnostics
// or connection details are exposed by this unauthenticated readiness probe.
export async function GET() {
  let ready = false;
  try {
    ready = await designReady(await getReadyDb());
  } catch {
    // A failed initialization can be retried on the next health check.
  }
  return new Response(null, { status: ready ? 204 : 503, headers: { 'Cache-Control': 'no-store' } });
}
