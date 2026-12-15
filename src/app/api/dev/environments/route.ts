import { getReadyDb } from '@/lib/db/kysely';
import { cloudCheck, desktopControl, environments } from '@/lib/dev/environments';
import { readBoundedJson } from '@/lib/site-hosting/http';
import { SiteError } from '@/lib/site-hosting/policy';
import { ApiError, isSameOrigin, requireDbUserId } from '../../browser-sessions/_helpers';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});

async function handle(request:Request) {
  try {
    if (request.headers.has('x-agent-bot-api-key') || request.headers.has('x-workspace-slug') ||
        (request.method!=='GET' && (!request.headers.get('origin') || !isSameOrigin(request) ||
          (process.env.NEXTAUTH_URL && request.headers.get('origin')!==new URL(process.env.NEXTAUTH_URL).origin)))) {
      return json({error:'Access denied.'},403);
    }
    const user=await requireDbUserId();
    const db=await getReadyDb();
    if (request.method==='GET') return json(await environments(db,user));
    const input=await readBoundedJson(request,800000);
    return json(input.action==='cloud'?await cloudCheck(db,user,input):await desktopControl(db,user,input));
  } catch (error) {
    if (error instanceof ApiError || error instanceof SiteError) return json({error:error.message},error.status);
    return json({error:'Dev environment unavailable. No fallback was used.'},503);
  }
}
export {handle as GET,handle as POST};
