import { getReadyDb } from '@/lib/db/kysely';
import { agentControl } from '@/lib/dev/environments';
import { readBoundedJson } from '@/lib/site-hosting/http';

export const runtime='nodejs';
export const dynamic='force-dynamic';

export async function POST(request:Request) {
  const headers={'Cache-Control':'private, no-store'};
  const denied=()=>Response.json({error:'Pair again in Dev.'},{status:403,headers});
  const match=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') || '');
  if (!match || ['origin','cookie','x-agent-bot-api-key','x-workspace-slug'].some(key=>request.headers.has(key)))
    return denied();
  try {
    const body=await readBoundedJson(request,512);
    return Response.json(await agentControl(await getReadyDb(),match[1],body),{headers});
  } catch {return denied();}
}
