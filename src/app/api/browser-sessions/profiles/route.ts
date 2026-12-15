import { getReadyDb } from '@/lib/db/kysely';
import { clearProfile, openProfile, profileList, remember } from '@/lib/browser/profiles';
import { readBoundedJson } from '@/lib/site-hosting/http';
import { SiteError } from '@/lib/site-hosting/policy';
import { isSameOrigin, requireDbUserId, toErrorResponse } from '../_helpers';

export const runtime='nodejs';
export const dynamic='force-dynamic';

function json(data:unknown,status=200) {
  return Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
}

// Only the signed-in owner's UI can create, restore or clear a profile. Never
// accept browser storage, a user ID, an organization or a destination path.
export async function POST(request:Request) {
  try {
    if (!request.headers.get('origin') || !isSameOrigin(request) ||
        request.headers.has('x-agent-bot-api-key') || request.headers.has('x-workspace-slug')) {
      return json({error:'Access denied.'},403);
    }
    const user=await requireDbUserId();
    const input=await readBoundedJson(request,4096);
    const db=await getReadyDb();
    if (input.action==='list') return json(await profileList(db,user,input.threadId));
    if (input.action==='open' || input.action==='start') return json(await openProfile(db,user,input),201);
    if (input.action==='clear') await clearProfile(db,user,input.id);
    else if (input.action==='remember') await remember(db,user,input);
    else return json({error:'Unknown profile operation.'},400);
    return json({ok:true});
  } catch (error) {
    if (error instanceof SiteError) return json({error:'Invalid profile request.'},error.status);
    const {status,body}=toErrorResponse(error);
    return json(body,status);
  }
}
