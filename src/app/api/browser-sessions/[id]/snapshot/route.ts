/**
 * GET /api/browser-sessions/[id]/snapshot — live worker snapshot for the
 * owned session, including the current takeover epoch used to stamp human
 * input dispatches.
 */

import { NextRequest, NextResponse } from 'next/server';
import { getBrowserWorkerClient } from '@/lib/browser/client';
import { requireOwnedSession, toErrorResponse } from '../../_helpers';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    await requireOwnedSession(id, 'snapshot');

    const snap = await getBrowserWorkerClient().getSnapshot(id);
    return NextResponse.json(snap);
  } catch (err) {
    const { status, body } = toErrorResponse(err);
    return NextResponse.json(body, { status });
  }
}
