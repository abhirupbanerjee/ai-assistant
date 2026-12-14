import { getReadyDb, sql } from '../db/kysely';
import { resolveActiveOrganizationIdByUserId } from '../org-membership';
import type { BrowserProvider, BrowserSessionInfo } from '../../types/browser';
import { browserMode, BrowserPolicyError, coerceAllowlist, permittedOrigin } from './routing';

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

// Read both switches and their PostgreSQL row versions in the same snapshot.
// A disable/enable cycle must invalidate existing grants even between heartbeats.
async function browserSettings(db: Awaited<ReturnType<typeof getReadyDb>>) {
  const rows = await db.selectFrom('tool_configs')
    .select(['id', 'tool_name', 'is_enabled', 'config_json', sql<string>`xmin::text`.as('version')])
    .where('tool_name', 'in', ['browser_task_start', 'browser_task_continue'])
    .orderBy('tool_name').execute();
  const revision = JSON.stringify(rows.map(row => [row.id, row.version]));
  const tool = (name: string) => {
    const row = rows.find(r => r.tool_name === name);
    return row && { isEnabled: row.is_enabled === 1, config: JSON.parse(row.config_json) as Record<string,unknown> };
  };
  return { start: tool('browser_task_start'), next: tool('browser_task_continue'), revision };
}

// Both chat transports must handle a stale Auto selection without silently
// routing a previously shared tab to public tools.
export async function chatBrowser(body: {browserMode?: unknown; desktopGrant?: unknown; sourcePolicy?: {webEnabled?: boolean}}) {
  const requestedBrowser = body.sourcePolicy?.webEnabled === false ? 'off' : browserMode(body.browserMode);
  const autoEnabled = requestedBrowser !== 'auto' ||
    (await browserSettings(await getReadyDb())).start?.config.autoEnabled !== false;
  const selectedBrowser = browserMode(requestedBrowser, autoEnabled);
  const desktopGrant = typeof body.desktopGrant === 'string' && ['desktop','auto'].includes(selectedBrowser)
    ? body.desktopGrant : undefined;
  const error = !autoEnabled && body.desktopGrant
    ? 'Automatic routing is disabled. Disconnect and select Desktop to share again.' : undefined;
  return {requestedBrowser, selectedBrowser, desktopGrant, error};
}

export async function policy(userId: number, threadId: string | null, provider: BrowserProvider,
  continuation = false, session?: BrowserSessionInfo) {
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
  const desktop = provider === 'desktop';
  const domains = coerceAllowlist(config.allowlist);
  const orgs = coerceAllowlist(config.desktopOrganizations);
  if (!domains.length || (desktop ? (!threadId || config.desktopEnabled !== true ||
      (orgs.length && !orgs.includes(String(organizationId)))) : config.cloudEnabled === false)) {
    return deny('Browser provider unavailable under administrator policy.');
  }
  if (threadId) {
    const thread = await db.selectFrom('threads').select(['user_id','organization_id']).where('id','=',threadId).executeTakeFirst();
    if (!thread || thread.user_id !== userId || (thread.organization_id != null && thread.organization_id !== organizationId)) {
      return deny('Conversation unavailable.');
    }
    const selection = await db.selectFrom('thread_source_policies').select('policy').where('thread_id','=',threadId).executeTakeFirst();
    if (selection) {
      const source = JSON.parse(selection.policy);
      if (source.mode !== 'auto' || source.webEnabled === false) return deny('Conversation source policy restricts browsing.');
    }
    const blocked = await db.selectFrom('thread_categories as tc')
      .innerJoin('category_tool_configs as c','c.category_id','tc.category_id')
      .where('tc.thread_id','=',threadId).where('c.is_enabled','=',0)
      .where('c.tool_name','in', continuation ? ['browser_task_start','browser_task_continue'] : ['browser_task_start'])
      .select('c.tool_name').executeTakeFirst();
    if (blocked) return deny('Category policy restricts browsing.');
  }
  if (session && provider === 'cloud') {
    const row = await db.selectFrom('browser_sessions').select('allowlist_json').where('id','=',session.sessionId).executeTakeFirst();
    if (!row || coerceAllowlist(row.allowlist_json).some(domain => !domains.includes(domain))) return deny('Domain policy changed. Start a new session.');
  }
  return { ...scope, domains, config, revision, images: config.screenshotEnabled !== false && next.config.screenshotEnabled !== false,
    origin: (url: string) => permittedOrigin(url, domains, desktop && config.desktopInternal === true) };
}
