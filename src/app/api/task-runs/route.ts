import { createSchedule, disableSchedule } from '@/lib/task-runs/scheduler';
import { badge, overview, preferences } from '@/lib/task-runs/inbox';
import { rejected } from '@/lib/task-runs/operations';
import { getReadyDb } from '@/lib/db/kysely';
import { BrowserPolicyError } from '@/lib/browser/routing';
import { control, enqueue, listRuns } from '@/lib/task-runs/store';
import { readBoundedJson } from '@/lib/site-hosting/http';
import { SiteError } from '@/lib/site-hosting/policy';
import { ApiError, isSameOrigin, requireDbUserId } from '../browser-sessions/_helpers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function json(data: unknown, status = 200) {
  return Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
}

async function handle(request: Request) {
  try {
    if (request.headers.has('x-agent-bot-api-key') || request.headers.has('x-workspace-slug') ||
        (request.method !== 'GET' && (!request.headers.get('origin') || !isSameOrigin(request)))) {
      return json({error:'Access denied.'},403);
    }
    const user = await requireDbUserId();
    const db = await getReadyDb();
    if (request.method === 'GET') {
      const params=new URL(request.url).searchParams;
      if (params.get('view')==='overview') return json(await overview(db,user));
      if (params.get('view')==='badge') return json(await badge(db,user));
      return json(await listRuns(db,user,params.get('threadId'),params.get('runId')));
    }
    const input = await readBoundedJson(request,16384);
    try {
      if (input.action==='compare') return json({id:await enqueue(db,user,input)},202);
      if (input.action==='schedule') return json({id:await createSchedule(db,user,input)},201);
      if (input.action==='disableSchedule') await disableSchedule(db,user,input);
      else if (input.action==='mute' || input.action==='read') await preferences(db,user,input);
      else await control(db,user,input);
    } catch (error) {
      if (error instanceof BrowserPolicyError) await rejected(db,user,input.action);
      throw error;
    }
    return json({ok:true});
  } catch (error) {
    if (error instanceof BrowserPolicyError) return json({error:error.message},409);
    if (error instanceof ApiError || error instanceof SiteError) return json({error:error.message},error.status);
    return json({error:'Task service unavailable.'},503);
  }
}
export { handle as GET, handle as POST };
