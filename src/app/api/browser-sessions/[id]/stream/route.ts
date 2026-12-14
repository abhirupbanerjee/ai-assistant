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
    const access = await policy(await requireDbUserId(),session.threadId,session.provider,false,session);
    const upstream = await adapter(access, session).stream(request.signal);
    if (!upstream.ok || !upstream.body) return new Response(null, {status:502});
    return new Response(sessionEventStream(upstream.body, id), { headers: getSSEHeaders() });
  } catch (err) {
    const { status, body } = toErrorResponse(err);
    return Response.json(body, {status});
  }
}
