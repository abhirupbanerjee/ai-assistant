import { getReadyDb } from '@/lib/db/kysely';
import { personalView, retentionWarnings, protectChat, RetentionError } from '@/lib/chat-retention';
import { readBoundedJson } from '@/lib/site-hosting/http';
import { SiteError } from '@/lib/site-hosting/policy';
import { ApiError, isSameOrigin, requireDbUserId } from '../../browser-sessions/_helpers';

export const dynamic='force-dynamic';
export async function GET(request:Request) {
  const headers={'Cache-Control':'private, no-store'};
  try {
    if (request.headers.has('x-agent-bot-api-key') || request.headers.has('x-workspace-slug')) {
      return Response.json({error:'Access denied.'},{status:403,headers});
    }
    const user=await requireDbUserId();
    const db=await getReadyDb();
    const params=new URL(request.url).searchParams;
    const offset=Number(params.get('offset')||0);
    if (!Number.isSafeInteger(offset) || offset<0) return Response.json({error:'Invalid offset.'},{status:400,headers});
    const result=params.get('warnings')==='1' ? await retentionWarnings(db,user) :
      await personalView(db,user,params.get('unassigned')==='1',offset);
    return Response.json(result,{headers});
  } catch (error) {
    return Response.json({error:'Could not load chat retention.'},{status:error instanceof ApiError?error.status:500,headers});
  }
}

export async function POST(request:Request) {
  try {
    if (!request.headers.get('origin') || !isSameOrigin(request) ||
        request.headers.has('x-agent-bot-api-key') || request.headers.has('x-workspace-slug')) {
      return Response.json({error:'Access denied.'},{status:403});
    }
    const user=await requireDbUserId();
    const {action,id,scope}=await readBoundedJson(request,1024);
    if (action!=='pin' || typeof id!=='string' || typeof scope!=='number' || !Number.isSafeInteger(scope)) {
      throw new RetentionError('Invalid request.');
    }
    return Response.json(await protectChat(await getReadyDb(),user,scope,id));
  } catch (error) {
    const status=error instanceof ApiError || error instanceof RetentionError || error instanceof SiteError ? error.status : 500;
    return Response.json({error:'Unable to pin chat.'},{status});
  }
}
