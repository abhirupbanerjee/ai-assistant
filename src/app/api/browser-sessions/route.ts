import { listBrowserSessionsForThread } from '@/lib/db/compat/browser-sessions';
import { policy } from '@/lib/browser/policy';
import { ownedGrant } from '@/lib/browser/desktop';
/**
 * POST /api/browser-sessions — create a browser session (manual/panel entry point).
 *
 * The model-driven path goes through the `browser_task_start` tool; this route
 * exists so the UI can create a session directly and for testing.
 */

import { NextRequest, NextResponse } from 'next/server';
import { userOwnsThread } from '@/lib/db/compat';
import { browserMode } from '@/lib/browser/routing';
import { BrowserPolicyError, startBrowserSession } from '@/lib/tools/browser';
import { isSameOrigin, requireDbUserId, toErrorResponse } from './_helpers';

export async function POST(request: NextRequest) {
  try {
    const userId = await requireDbUserId();
    if (!isSameOrigin(request)) return NextResponse.json({ error: 'Origin mismatch' }, { status: 403 });

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const threadId = typeof body.threadId === 'string' ? body.threadId : null;
    const startUrl = typeof body.startUrl === 'string' ? body.startUrl : undefined;

    if (threadId && !(await userOwnsThread(userId, threadId))) {
      return NextResponse.json({ error: 'Thread not found' }, { status: 404 });
    }
    const result = await startBrowserSession(userId, threadId, null, startUrl, browserMode(body.browserMode),
      typeof body.desktopGrant === 'string' ? body.desktopGrant : undefined);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof BrowserPolicyError) return NextResponse.json({ error: err.message }, { status: 403 });
    const { status, body } = toErrorResponse(err);
    return NextResponse.json(body, { status });
  }
}

/** Only return labels the signed-in owner may reopen from this thread. */
export async function GET(request: NextRequest) {
  try {
    const userId = await requireDbUserId();
    const threadId = request.nextUrl.searchParams.get('threadId');
    if (!threadId || !await userOwnsThread(userId,threadId)) return new Response(null,{status:404});
    const rows = await listBrowserSessionsForThread(threadId,userId);
    const sessions = [];
    for (const session of rows.slice(0,10)) {
      try {
        await policy(userId,threadId,session.provider,true,session);
        if (session.provider === 'desktop') await ownedGrant(userId,threadId,session.grantId ?? '');
        const origin = session.currentUrl?.startsWith('http') ? new URL(session.currentUrl).hostname : '';
        sessions.push({id:session.sessionId,provider:session.provider,origin,createdAt:session.createdAt,
          expired:!!session.expiresAt && Date.parse(session.expiresAt) <= Date.now()});
      } catch (error) { if (!(error instanceof BrowserPolicyError)) throw error; }
    }
    return Response.json({sessions},{headers:{'Cache-Control':'no-store'}});
  } catch (error) {
    const {status,body} = toErrorResponse(error);
    return Response.json(body,{status});
  }
}
