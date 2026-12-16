import { getReadyDb } from '@/lib/db/kysely';
import { adminView, reviewPolicy, RetentionError } from '@/lib/chat-retention';
import { readBoundedJson } from '@/lib/site-hosting/http';
import { SiteError } from '@/lib/site-hosting/policy';
import { ApiError, isSameOrigin, requireDbUserId } from '../../../browser-sessions/_helpers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
function json(data:unknown,status=200) {
  return Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
}

async function handle(request:Request) {
  try {
    if (request.headers.has('x-agent-bot-api-key') || request.headers.has('x-workspace-slug') ||
        (request.method==='POST' && (!request.headers.get('origin') || !isSameOrigin(request)))) {
      return json({error:'Access denied.'},403);
    }
    const user=await requireDbUserId();
    const db=await getReadyDb();
    if (request.method==='GET') {
      const id=new URL(request.url).searchParams.get('scope');
      if (id!==null && !/^\d+$/.test(id)) return json({error:'Invalid workspace.'},400);
      return json(await adminView(db,user,id===null?undefined:Number(id)));
    }
    return json(await reviewPolicy(db,user,await readBoundedJson(request,4096)));
  } catch (error) {
    if (error instanceof RetentionError || error instanceof ApiError || error instanceof SiteError) {
      return json({error:error.message},error.status);
    }
    console.error('[Retention] Policy request failed',error);
    return json({error:'Could not process retention settings. Reload and try again.'},500);
  }
}

export { handle as GET, handle as POST };
