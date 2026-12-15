import { getReadyDb } from '@/lib/db/kysely';
import { hasRuns } from '@/lib/task-runs/store';
import { NextRequest } from 'next/server';
import { challenge, disconnect, ownedGrant, requestDesktopStep } from '@/lib/browser/desktop';
import { getCurrentUser } from '@/lib/auth';
import { getToolConfig } from '@/lib/db/compat/tool-config';
import { isSameOrigin, requireDbUserId, toErrorResponse } from '../_helpers';

export async function POST(request: NextRequest) {
  try {
    if (!isSameOrigin(request)) return new Response(null,{status:403});
    const userId = await requireDbUserId();
    const {action,threadId,id} = await request.json();
    if (action === 'settings') {
      const cfg = await getToolConfig('browser_task_start');
      const history = typeof threadId === 'string' && !!threadId && await hasRuns(await getReadyDb(),userId,threadId);
      return Response.json({ history, profiles:cfg?.config.profilesEnabled===true, enabled: !!cfg?.isEnabled, background: cfg?.config.backgroundEnabled === true && cfg.config.comparisonsEnabled !== false, desktop: cfg?.config.desktopEnabled === true,
        auto: cfg?.config.autoEnabled !== false, cloud: cfg?.config.cloudEnabled !== false });
    }
    if (!threadId || typeof threadId !== 'string') return new Response(null,{status:400});
    if (action === 'pair') {
      const user = await getCurrentUser();
      if (!user?.email) return new Response(null,{status:401});
      return Response.json(await challenge(userId,threadId,user.email));
    }
    if (action === 'revoke') {
      await disconnect(userId,threadId,id);
      return Response.json({ok:true});
    }
    if (action === 'focus') {
      const grant = await ownedGrant(userId,threadId,id);
      await requestDesktopStep(grant,id,0);
      return Response.json({ok:true});
    }
    if (action === 'status') {
      const grant = await ownedGrant(userId,threadId,id);
      return Response.json({origin:grant.origin, expires:grant.expires});
    }
    return new Response(null,{status:400});
  } catch (error) {
    const {body,status} = toErrorResponse(error);
    return Response.json(body,{status});
  }
}
