import { getCurrentUser } from '@/lib/auth';
import { getUserByEmail } from '@/lib/db/compat/users';
import { isSameOrigin } from '@/lib/http-origin';
import { readBoundedJson } from '@/lib/site-hosting/http';
import { SiteError } from '@/lib/site-hosting/policy';
import { BrowserPolicyError } from '@/lib/browser/routing';
import { administer, dashboard, saveSettings } from '@/lib/browser/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

async function handle(request: Request) {
  try {
    if (request.headers.has('x-agent-bot-api-key') || request.headers.has('x-workspace-slug')) return json({error:'Access denied'},403);
    const user = await getCurrentUser();
    if (!user?.isAdmin) return json({error:'Platform administrator required'}, user ? 403 : 401);
    if (request.method === 'GET') return json(await dashboard((await getUserByEmail(user.email))?.id));
    if (!request.headers.has('origin') || !isSameOrigin(request)) return json({error:'Origin mismatch'},403);
    const actor = await getUserByEmail(user.email);
    if (!actor) return json({error:'Administrator unavailable'},403);
    const input = await readBoundedJson(request, 65536);
    if (input.action === 'save') await saveSettings(input, user.email);
    else if (input.action==='cancelRun' || input.action==='stopSchedule')
      await administer(input.action,input.id,actor.id,input.generation);
    else await administer(input.action, input.id, actor.id);
    return json({ok:true});
  } catch (error) {
    if (error instanceof BrowserPolicyError) return json({error:error.message},409);
    if (error instanceof SiteError) return json({error:error.code},error.status);
    return json({error:'Browser administration unavailable'},503);
  }
}

export { handle as GET, handle as POST };
