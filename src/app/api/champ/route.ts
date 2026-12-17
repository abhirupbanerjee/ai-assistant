import { testChampUrl } from '@/lib/task-runs/test-champ-url';
import { myDay, responsibility, chatRequest, getReport } from '@/lib/task-runs/champ';
import { download } from '@/lib/task-runs/champ-files';
import { rejected } from '@/lib/task-runs/operations';
import { getReadyDb } from '@/lib/db/kysely';
import { BrowserPolicyError } from '@/lib/browser/routing';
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
      const id=params.get('report');
      if (!id) return json(await myDay(db,user));
      const format=params.get('format');
      const report=await getReport(db,user,id,format==='podcast');
      return format ? await download(report,format) : json(report);
    }
    const input=await readBoundedJson(request,16384);
    try {
      if (input.action==='testUrl') return json(await testChampUrl(db,user,input,request.signal));
      if (input.action==='draft') return json(await chatRequest(db,user,input.threadId));
      return json(await responsibility(db,user,input));
    } catch (error) {
      if (error instanceof BrowserPolicyError) await rejected(db,user,input.action);
      throw error;
    }
  } catch (error) {
    if (error instanceof BrowserPolicyError) return json({error:error.message},409);
    if (error instanceof ApiError || error instanceof SiteError) return json({error:error.message},error.status);
    return json({error:'Champ unavailable.'},503);
  }
}
export { handle as GET, handle as POST };
