/**
 * POST /api/browser-sessions/[id]/command — issue a user command to the live session.
 *
 * Body: { action: { type: 'observe'|'navigate'|'click'|'fill'|'select', ... } }
 */

import { isToolEnabled } from '@/lib/db/compat/tool-config';
import { NextRequest, NextResponse } from 'next/server';
import { updateBrowserSession } from '@/lib/db/compat';
import { getBrowserWorkerClient } from '@/lib/browser/client';
import type { BrowserAction } from '@/types/browser';
import { isSameOrigin, requireOwnedSession, toErrorResponse } from '../../_helpers';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    await requireOwnedSession(id);

    if (!isSameOrigin(request)) {
      return NextResponse.json(
        { error: 'Cross-origin request is not allowed', code: 'ORIGIN_MISMATCH' },
        { status: 403 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = body.action as BrowserAction | undefined;
    if (!action || typeof action.type !== 'string') {
      return NextResponse.json(
        { error: 'A valid action object is required', code: 'VALIDATION_ERROR' },
        { status: 400 }
      );
    }

    if (!(await isToolEnabled('browser_task_continue'))) {
      return NextResponse.json({ error: 'Browser commands disabled' }, { status: 403 });
    }
    const result = await getBrowserWorkerClient().executeAction(id, action);

    await updateBrowserSession(id, {
      expiresAt: result.expiresAt,
      state: result.state,
      pendingCheckpoint: result.checkpoint,
      currentUrl: result.observation?.url ?? null,
      pageTitle: result.observation?.title ?? null,
      lastAriaJson: result.observation ? JSON.stringify(result.observation.aria) : undefined,
    });

    return NextResponse.json(result);
  } catch (err) {
    const { status, body } = toErrorResponse(err);
    return NextResponse.json(body, { status });
  }
}
