/**
 * POST /api/browser-sessions/[id]/resume — user returns control to the agent.
 */

import { NextRequest, NextResponse } from 'next/server';
import { updateBrowserSession } from '@/lib/db/compat';
import { getBrowserWorkerClient } from '@/lib/browser/client';
import { isSameOrigin, requireOwnedSession, toErrorResponse } from '../../_helpers';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const session = await requireOwnedSession(id, 'resume');

    if (!isSameOrigin(request)) {
      return NextResponse.json(
        { error: 'Cross-origin request is not allowed', code: 'ORIGIN_MISMATCH' },
        { status: 403 }
      );
    }

    // The worker rechecks the page: if it is still a sensitive sign-in screen,
    // takeover stays active and the snapshot reflects that.
    const snap = await getBrowserWorkerClient().resume(id);
    await updateBrowserSession(id, {
      expiresAt: snap.expiresAt,
      state: snap.state,
      pendingCheckpoint: snap.checkpoint,
      currentUrl: snap.url,
      pageTitle: snap.title,
    });

    return NextResponse.json({ success: true, threadId: session.threadId, state: snap.state, checkpoint: snap.checkpoint });
  } catch (err) {
    const { status, body } = toErrorResponse(err);
    return NextResponse.json(body, { status });
  }
}
