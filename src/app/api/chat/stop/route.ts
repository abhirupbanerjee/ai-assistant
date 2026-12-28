import { NextRequest } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { getUserId } from '@/lib/users';
import { activeOrganization } from '@/lib/active-membership';
import { getReadyDb } from '@/lib/db/kysely';
import { cancelRun } from '@/lib/chat-runs/store';
import { validAttempt } from '@/lib/chat-stop';
import { rateLimitMiddleware } from '@/lib/rate-limiter';

export async function POST(request: NextRequest) {
  const limited = rateLimitMiddleware(request, { maxRequests: 30, windowMs: 60000 });
  if (limited) return limited;
  if (
    request.headers.get('sec-fetch-site') === 'cross-site' ||
    !request.headers.get('content-type')?.startsWith('application/json')
  )
    return new Response(null, { status: 403 });
  const user = await getCurrentUser();
  if (!user) return new Response(null, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!validAttempt(body?.submissionId) || typeof body?.threadId !== 'string')
    return new Response(null, { status: 400 });
  const id = await getUserId(user.id);
  if (!id) return new Response(null, { status: 404 });
  const db = await getReadyDb();
  const accepted = await cancelRun(db, {
    user: id,
    org: await activeOrganization(db, id),
    thread: body.threadId,
    submission: body.submissionId,
  });
  if (!accepted) return new Response(null, { status: 404 });
  if (accepted === 'delivered')
    return new Response(null, { status: 200, headers: { 'X-Chat-Run-State': 'completed' } });
  return new Response(null, { status: 202 });
}
