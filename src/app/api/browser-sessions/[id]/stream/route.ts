/**
 * GET /api/browser-sessions/[id]/stream — SSE stream of screenshot frames + state.
 *
 * Proxies the worker's SSE stream, re-emitting each event with `sessionId`
 * attached so the client can key frames to the right panel.
 */

import { NextRequest } from 'next/server';
import { getSSEHeaders } from '@/lib/streaming';
import { sessionEventStream } from '@/lib/browser/session-event-stream';
import { adapter } from '@/lib/browser/providers';
import { policy } from '@/lib/browser/policy';
import { requireDbUserId, requireOwnedSession, toErrorResponse } from '../../_helpers';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;

  try {
    const session = await requireOwnedSession(id);
    const userId = await requireDbUserId();
    const authorize = () => policy(userId, session.threadId, session.provider, true, session);
    const access = await authorize();
    const upstream = await adapter(access, session).stream(request.signal);
    if (!upstream.ok || !upstream.body) return new Response(null, {status:502});
    const stream = sessionEventStream(upstream.body, id, async () => {
      try {
        return (await authorize()).revision === access.revision;
      } catch {
        return false;
      }
    });
    return new Response(stream, { headers: getSSEHeaders() });
  } catch (err) {
    const { status, body } = toErrorResponse(err);
    return Response.json(body, {status});
  }
}
