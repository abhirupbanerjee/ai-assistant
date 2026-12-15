import { NextRequest } from 'next/server';
import { viewerControl } from '@/lib/browser/viewer';
import { audit, policy } from '@/lib/browser/policy';
import { getBrowserWorkerClient } from '@/lib/browser/client';
import { updateBrowserSession } from '@/lib/db/compat/browser-sessions';
import { isSameOrigin, requireDbUserId, requireOwnedSession, toErrorResponse } from '../../_helpers';

export async function POST(request:NextRequest, {params}:{params:Promise<{id:string}>}) {
  try {
    if (!isSameOrigin(request) || !request.headers.get('origin') ||
        !request.headers.get('content-type')?.startsWith('application/json')) return new Response(null,{status:403});
    const size = Number(request.headers.get('content-length'));
    if (!size || size > 800000) return new Response(null,{status:413});
    const {id} = await params;
    const userId = await requireDbUserId();
    const session = await requireOwnedSession(id);
    if (session.provider !== 'cloud') return new Response(null,{status:403});
    const access = await policy(userId,session.threadId,'cloud',true,session);
    const body = await request.json();
    let action = 'control';
    try {
      const c = viewerControl(body,access.config,session.task);
      action = c.type;
      if ('url' in c) access.origin(c.url);
      await audit(access,'cloud',action,'authorized',id);
      const snap = await getBrowserWorkerClient().control(id,c,access.revision);
      await updateBrowserSession(id,{state:snap.state,pendingCheckpoint:snap.checkpoint,expiresAt:snap.expiresAt,
        currentUrl:snap.state === 'takeover' ? null : snap.url.split(/[?#]/)[0],
        pageTitle:snap.state === 'takeover' ? null : snap.title});
      await audit(access,'cloud',action,'ok',id,snap.url);
      return Response.json({state:snap.state,threadId:session.threadId,file:snap.file},{headers:{'Cache-Control':'no-store'}});
    } catch (error) {
      await audit(access,'cloud',action,'denied',id);
      throw error;
    }
  } catch(error) {
    const {status,body} = toErrorResponse(error);
    return Response.json(body,{status});
  }
}
