import { publicWebPolicy } from './settings';
import { liveProfile } from './profiles';
import { browserSettings, threadRestriction } from './access';
export { browserSettings } from './access';
import { getReadyDb, sql } from '../db/kysely';
import { resolveActiveOrganizationIdByUserId } from '../org-membership';
import type { BrowserProvider, BrowserSessionInfo } from '../../types/browser';
import { selectedSession, browserMode, BrowserPolicyError, coerceAllowlist, permittedOrigin, publicBrowserOrigin, privateHost, webUrl } from './routing';

export interface Scope {
  userId: number;
  organizationId: number | null;
  threadId: string | null;
}

export async function audit(scope: Scope, provider: BrowserProvider, action: string, outcome: string,
  sessionId?: string, url?: string, started = Date.now()) {
  const db = await getReadyDb();
  const origin = url && /^https?:\/\//i.test(url) ? new URL(url).origin : null;
  await sql`INSERT INTO browser_audit(user_id, organization_id, provider, session_id, action, outcome, origin, elapsed_ms)
    VALUES (${scope.userId}, ${scope.organizationId}, ${provider}, ${sessionId ?? null}, ${action}, ${outcome},
      ${origin}, ${Date.now() - started})`.execute(db);
}

// Both chat transports must handle a stale Auto selection without silently
// routing a previously shared tab to public tools.
export async function chatBrowser(body: {webSearchEnabled?: boolean; browserSessionId?: unknown; browserMode?: unknown; desktopGrant?: unknown; sourcePolicy?: {webEnabled?: boolean}}) {
  const requestedBrowser = body.sourcePolicy?.webEnabled === false ? 'off' : browserMode(body.browserMode);
  const autoEnabled = requestedBrowser !== 'auto' ||
    (await browserSettings(await getReadyDb())).start?.config.autoEnabled !== false;
  const selectedBrowser = browserMode(requestedBrowser, autoEnabled);
  const desktopGrant = typeof body.desktopGrant === 'string' && ['desktop','auto'].includes(selectedBrowser)
    ? body.desktopGrant : undefined;
  const error = !autoEnabled && body.desktopGrant
    ? 'Automatic routing is disabled. Disconnect and select Desktop to share again.' : undefined;
  const webSearchEnabled = body.webSearchEnabled !== false && body.sourcePolicy?.webEnabled !== false;
  return {requestedBrowser, selectedBrowser, webSearchEnabled, desktopGrant, browserSessionId: selectedSession(body.browserSessionId,selectedBrowser), error};
}

export async function policy(userId: number, threadId: string | null, provider: BrowserProvider,
  continuation = false, session?: BrowserSessionInfo, model?: string) {
  const db = await getReadyDb();
  const organizationId = await resolveActiveOrganizationIdByUserId(userId, db);
  const scope = { userId, threadId, organizationId };
  const deny = async (reason: string): Promise<never> => {
    await audit(scope, provider, continuation ? 'continue' : 'access', 'denied', session?.sessionId);
    throw new BrowserPolicyError(reason);
  };
  if (session && (session.organizationId !== organizationId || session.threadId !== threadId ||
      ['expired','completed','terminated','error'].includes(session.state))) return deny('Session unavailable.');
  const { start, next: continueTool, revision } = await browserSettings(db);
  const next = continuation ? continueTool : start;
  if (!start?.isEnabled || !next?.isEnabled) return deny('Browser tools disabled.');
  const config = start.config;
  const models = coerceAllowlist(config.browserModels);
  if (model !== undefined && models.length && !models.includes(model)) return deny('Choose an approved browser model.');
  const desktop = provider === 'desktop';
  const domains = coerceAllowlist(config.allowlist);
  const orgs = coerceAllowlist(config.desktopOrganizations);
  const publicWeb = desktop ? undefined : publicWebPolicy(config);
  if ((desktop ? (!domains.length || !threadId || config.desktopEnabled !== true ||
      (orgs.length && !orgs.includes(String(organizationId)))) : config.cloudEnabled === false)) {
    return deny('Browser provider unavailable under administrator policy.');
  }
  if (threadId) {
    const reason = await threadRestriction(db,userId,organizationId,threadId,continuation,config);
    if (reason) return deny(reason);
  }
  if (session) {
    const row = await db.selectFrom('browser_sessions').select(['state','expires_at','allowlist_json','profile_id']).where('id','=',session.sessionId).executeTakeFirst();
    if (!row || ['terminated','expired','error','completed'].includes(row.state) ||
        (row.expires_at && Date.parse(row.expires_at) <= Date.now())) return deny('Session unavailable.');
    if (row.profile_id) {
      if (provider!=='cloud') return deny('Invalid profile.');
      const profile=await liveProfile(db,userId,organizationId,session.sessionId);
      if (threadId!==profile.thread_id) return deny('Conversation unavailable.');
      return { ...scope, domains:[new URL(profile.origin).hostname], publicWeb:undefined, config, revision,
        images: config.screenshotEnabled!==false && next.config.screenshotEnabled!==false,
        origin: (url:string)=>{
          if (permittedOrigin(url,domains)!==profile.origin) throw new BrowserPolicyError('Stay on the approved profile site.');
          return profile.origin;
        } };
    }
    if (publicWeb && row.allowlist_json !== JSON.stringify(publicWeb))
      return deny('Domain policy changed. Start a new session.');
  }
  return { ...scope, domains, publicWeb, config, revision, images: config.screenshotEnabled !== false && next.config.screenshotEnabled !== false,
    origin: (url: string) => publicWeb ? publicBrowserOrigin(url, publicWeb.blockedHosts) : permittedOrigin(url, domains, config.desktopInternal === true) };
}

// This exception is available exclusively to a reviewed Desktop snapshot.
// Never merge it into policy().domains, a session allowlist or a worker job.
export async function temporaryDesktopOrigin(access: Awaited<ReturnType<typeof policy>>, value: string) {
  const url = webUrl(value);
  const host = url.hostname;
  const restricted = coerceAllowlist(access.config.temporaryDesktopHosts);
  const denied = () => new BrowserPolicyError('Temporary Desktop access is unavailable for this website.');
  if (!access.threadId || url.protocol !== 'https:' || url.origin !== value || url.port ||
      host.length > 253 || privateHost(host) || /\.(?:lan|home|localdomain|onion|arpa|intranet)$/.test(host) ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
      (restricted.length && !restricted.some(entry=>entry.toLowerCase()===host))) throw denied();
  if (access.config.temporaryDesktopAccess !== true) {
    const user = await (await getReadyDb()).selectFrom('users').select('role').where('id','=',access.userId).executeTakeFirst();
    if (user?.role !== 'admin' && user?.role !== 'super_admin') throw denied();
  }
  return url.origin;
}
