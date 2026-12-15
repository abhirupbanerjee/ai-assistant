import { getReadyDb } from '@/lib/db/kysely';
import { websiteAction } from '@/lib/dev/websites';
import { readBoundedJson } from '@/lib/site-hosting/http';
import { SiteError } from '@/lib/site-hosting/policy';
import { ApiError, isSameOrigin, requireDbUserId } from '../../browser-sessions/_helpers';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});

export async function POST(request:Request) {
  try {
    if (request.headers.has('x-agent-bot-api-key') || request.headers.has('x-workspace-slug') ||
        (!request.headers.get('origin') || !isSameOrigin(request) ||
          (process.env.NEXTAUTH_URL && request.headers.get('origin')!==new URL(process.env.NEXTAUTH_URL).origin))) {
      return json({error:'Access denied.'},403);
    }
    const user=await requireDbUserId();
    const db=await getReadyDb();
    const input=await readBoundedJson(request,800000);
    return json(await websiteAction(db,user,input));
  } catch (error) {
    if (error instanceof ApiError || error instanceof SiteError) return json({error:error.message},error.status);
    return json({error:'Action unconfirmed. Inspect the project before retrying.'},503);
  }
}
