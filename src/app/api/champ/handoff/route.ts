import {getReadyDb} from '@/lib/db/kysely';
import {handoff} from '@/lib/dev/handoff';
import {BrowserPolicyError} from '@/lib/browser/routing';
import {readBoundedJson} from '@/lib/site-hosting/http';
import {SiteError} from '@/lib/site-hosting/policy';
import {ApiError,isSameOrigin,requireDbUserId} from '../../browser-sessions/_helpers';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});

export async function POST(request:Request) {
  try {
    const origin=request.headers.get('origin');
    if (!origin || !isSameOrigin(request) || request.headers.has('x-agent-bot-api-key') ||
        request.headers.has('x-workspace-slug') || (process.env.NEXTAUTH_URL && origin!==new URL(process.env.NEXTAUTH_URL).origin))
      return json({error:'Access denied.'},403);
    const user=await requireDbUserId();
    const input=await readBoundedJson(request,4096);
    return json(await handoff(await getReadyDb(),user,input));
  } catch (e) {
    if (e instanceof ApiError || e instanceof SiteError) return json({error:e.message},e.status);
    if (e instanceof BrowserPolicyError) return json({error:e.message},409);
    return json({error:'Handoff unavailable. Refresh the report and try again.'},503);
  }
}
