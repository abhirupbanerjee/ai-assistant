import { getReadyDb } from '@/lib/db/kysely';
import { RetentionError } from '@/lib/chat-retention';
import { cleanupStatus, requestCleanup } from '@/lib/retention-cleanup';
import { readBoundedJson } from '@/lib/site-hosting/http';
import { SiteError } from '@/lib/site-hosting/policy';
import { ApiError, isSameOrigin, requireDbUserId } from '../../../../browser-sessions/_helpers';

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
      const params=new URL(request.url).searchParams;
      const scope=params.get('scope');
      if (!scope || !/^\d+$/.test(scope)) return json({error:'Invalid workspace.'},400);
      return json({run:await cleanupStatus(db,user,Number(scope),params.get('id')??undefined)});
    }
    return json(await requestCleanup(db,user,await readBoundedJson(request,4096)));
  } catch (error) {
    if (error instanceof RetentionError || error instanceof ApiError || error instanceof SiteError)
      return json({error:error.message},error.status);
    console.error('[Retention] Admin cleanup request failed',error instanceof Error?error.name:'error');
    return json({error:'Could not verify the cleanup. Check run status before trying again.'},500);
  }
}
export { handle as GET, handle as POST };
