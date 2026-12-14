/**
 * POST /api/browser-sessions — create a browser session (manual/panel entry point).
 *
 * The model-driven path goes through the `browser_task_start` tool; this route
 * exists so the UI can create a session directly and for testing.
 */

import { NextRequest, NextResponse } from 'next/server';
import { userOwnsThread } from '@/lib/db/compat';
import { isBrowserWorkerConfigured } from '@/lib/browser/client';
import { BrowserPolicyError, startBrowserSession } from '@/lib/tools/browser';
import { isSameOrigin, requireDbUserId, toErrorResponse } from './_helpers';

export async function POST(request: NextRequest) {
  try {
    const userId = await requireDbUserId();
    if (!isSameOrigin(request)) return NextResponse.json({ error: 'Origin mismatch' }, { status: 403 });

    if (!isBrowserWorkerConfigured()) {
      return NextResponse.json(
        { error: 'Browser worker is not configured', code: 'BROWSER_NOT_CONFIGURED' },
        { status: 503 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const threadId = typeof body.threadId === 'string' ? body.threadId : null;
    const startUrl = typeof body.startUrl === 'string' ? body.startUrl : undefined;

    if (threadId && !(await userOwnsThread(userId, threadId))) {
      return NextResponse.json({ error: 'Thread not found' }, { status: 404 });
    }
    const result = await startBrowserSession(userId, threadId, null, startUrl);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof BrowserPolicyError) return NextResponse.json({ error: err.message }, { status: 403 });
    const { status, body } = toErrorResponse(err);
    return NextResponse.json(body, { status });
  }
}
