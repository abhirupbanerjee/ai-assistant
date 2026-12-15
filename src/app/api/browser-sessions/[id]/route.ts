/**
 * GET    /api/browser-sessions/[id] — session state (+ optional live screenshot)
 * DELETE /api/browser-sessions/[id] — terminate the session
 */

import { NextRequest, NextResponse } from 'next/server';
import { getBrowserSessionForUser, terminateBrowserSession } from '@/lib/db/compat';
import { getBrowserWorkerClient } from '@/lib/browser/client';
import { ownedGrant } from '@/lib/browser/desktop';
import { liveProfile } from '@/lib/browser/profiles';
import { getReadyDb } from '@/lib/db/kysely';
import { command } from '@/lib/browser/providers';
import { audit } from '@/lib/browser/policy';
import { resolveActiveOrganizationIdByUserId } from '@/lib/org-membership';
import { isSameOrigin, requireOwnedSession, requireDbUserId, toErrorResponse } from '../_helpers';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const userId = await requireDbUserId();
    const session = await requireOwnedSession(id);
    const url = new URL(request.url);
    if (url.searchParams.get('screenshot') === '1') {
      const { observation } = await command(userId,session,{type:'observe'},true);
      return NextResponse.json({ session, observation });
    }

    if (session.provider==='cloud' && session.profileBound) {
      const p=await liveProfile(await getReadyDb(),userId,session.organizationId,id);
      return NextResponse.json({session,profile:{origin:p.origin,saved:!!p.consent_at,until:new Date(p.expires_at).getTime()}},
        {headers:{'Cache-Control':'private, no-store'}});
    }
    return NextResponse.json({ session });
  } catch (err) {
    const { status, body } = toErrorResponse(err);
    return NextResponse.json(body, { status });
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    const userId = await requireDbUserId();
    const session = await getBrowserSessionForUser(id, userId);
    if (!session) {
      return NextResponse.json({ error: 'Not found', code: 'NOT_FOUND' }, { status: 404 });
    }

    if (!isSameOrigin(_request) || session.organizationId !== await resolveActiveOrganizationIdByUserId(userId)) {
      return NextResponse.json({error:'Access denied'}, {status:403});
    }
    if (session.provider === 'cloud') await getBrowserWorkerClient().terminate(id);
    else if (session.grantId) await ownedGrant(userId, session.threadId, session.grantId, true);
    await audit({userId,threadId:session.threadId,organizationId:session.organizationId},session.provider,'terminate','ended',id);
    await terminateBrowserSession(id, userId);
    return NextResponse.json({ success: true });
  } catch (err) {
    const { status, body } = toErrorResponse(err);
    return NextResponse.json(body, { status });
  }
}
