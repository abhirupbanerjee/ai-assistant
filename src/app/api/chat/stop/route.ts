import { NextRequest } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { getThread } from '@/lib/threads';
import { requestStop, validAttempt } from '@/lib/chat-stop';
import { rateLimitMiddleware } from '@/lib/rate-limiter';

export async function POST(request: NextRequest) {
  const limited = rateLimitMiddleware(request, {maxRequests: 30, windowMs: 60000});
  if (limited) return limited;
  if (request.headers.get('sec-fetch-site') === 'cross-site' ||
      !request.headers.get('content-type')?.startsWith('application/json'))
    return new Response(null, {status: 403});
  const user = await getCurrentUser();
  if (!user) return new Response(null, {status: 401});
  const body = await request.json().catch(() => null);
  if (!validAttempt(body?.submissionId) || typeof body?.threadId !== 'string')
    return new Response(null, {status: 400});
  if (!await getThread(user.id, body.threadId)) return new Response(null, {status: 404});
  await requestStop(body.threadId, body.submissionId);
  return new Response(null, {status: 202});
}
