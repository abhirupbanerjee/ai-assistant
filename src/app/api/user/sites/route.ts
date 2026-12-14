import { getCurrentUser } from '@/lib/auth';
import { getUserByEmail, listSiteProjects } from '@/lib/db/compat';
import { hostingConfig, siteOrigin, SiteError } from '@/lib/site-hosting/policy';
import { manageSiteProject } from '@/lib/site-hosting/lifecycle';
import { readBoundedJson, requireSameOrigin, siteErrorResponse } from '@/lib/site-hosting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
async function actor(request: Request) {
  if (request.headers.has('x-agent-bot-api-key') || request.headers.has('x-workspace-slug')) throw new SiteError('ACCESS_DENIED', 403);
  const { app } = hostingConfig();
  if (request.method !== 'GET') requireSameOrigin(request, app.origin);
  const user = await getCurrentUser();
  if (!user) throw new SiteError('AUTH_REQUIRED', 401);
  const dbUser = await getUserByEmail(user.email);
  if (!dbUser) throw new SiteError('USER_NOT_FOUND', 404);
  return dbUser.id;
}
export async function GET(request: Request) {
  try {
    const projects = await listSiteProjects(await actor(request));
    return Response.json({ projects: projects.map(project => ({ ...project, liveUrl: !project.deleting && project.live_revision ? siteOrigin(project.subdomain) : null })) }, { headers: { 'Cache-Control': 'no-store' } });
  }
  catch (e) { return siteErrorResponse(e); }
}
export async function POST(request: Request) {
  try {
    const owner = await actor(request);
    const result = await manageSiteProject(owner, await readBoundedJson(request), true);
    // Export returns a downloadable zip rather than a JSON wrapper.
    if (result && typeof result === 'object' && 'zipBase64' in result && typeof result.filename === 'string') {
      return new Response(Buffer.from(result.zipBase64 as string, 'base64'), {
        headers: { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${result.filename.replace(/[^a-zA-Z0-9._-]/g, '')}"`, 'Cache-Control': 'no-store' },
      });
    }
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) { return siteErrorResponse(e); }
}
