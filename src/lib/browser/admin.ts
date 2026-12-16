import { adminProfiles, clearProfile, closeProfiles, pruneProfiles } from './profiles';
import { operations, intervene } from '../task-runs/operations';
import { randomUUID } from 'node:crypto';
import { getReadyDb, sql } from '../db/kysely';
import { expireStaleBrowserSessions, terminateBrowserSession } from '../db/compat/browser-sessions';
import { audit, browserSettings } from './policy';
import { listShares, ownedGrant, revokeShare } from './desktop';
import { backgroundHostCheck, profileWorker, workerHealth, getBrowserWorkerClient } from './client';
import { browserHosts, settings } from './settings';
import { purgeBrowserHistory } from '../db/browser-migration';
import { BrowserPolicyError } from './routing';

const tools = ['browser_task_start','browser_task_continue'];
const active = ['created','observing','needs_form_input','takeover','final_confirm'];
type Event = { id:string; created_at:string; user_id:number; organization_id:number|null; provider:string;
  session_id:string|null; action:string; outcome:string; origin:string|null; elapsed_ms:number };
type Usage = { bucket:number; starts:number; cents:string };

export async function dashboard(actor?:number) {
  const db = await getReadyDb();
  const {start,next,revision} = await browserSettings(db);
  const config = settings(start?.config ?? {});
  if (next?.config.screenshotEnabled === false) config.screenshotEnabled = false;
  await expireStaleBrowserSessions();
  // Redis outages must not prevent an operator from stopping a cloud session.
  const hosts = browserHosts(config.allowlist, false);
  const [health,shares,sessions,events,usage,categories,profilesReady,hostCheck] = await Promise.all([
    workerHealth(), Promise.race([listShares().catch(() => null), new Promise<null>(resolve => setTimeout(() => resolve(null), 2000))]),
    db.selectFrom('browser_sessions').select(['id','user_id','organization_id','provider','state','created_at','expires_at'])
      .where('state','in',active).orderBy('created_at','desc').execute(),
    sql<Event>`SELECT id,created_at,user_id,organization_id,provider,session_id,action,outcome,origin,elapsed_ms
      FROM browser_audit ORDER BY created_at DESC,id DESC LIMIT 150`.execute(db),
    sql<Usage>`SELECT bucket,starts,cents FROM browser_daily_usage WHERE day=(now() AT TIME ZONE 'UTC')::date ORDER BY starts DESC`.execute(db),
    db.selectFrom('categories').select(['id','name']).orderBy('name').execute(),
    profileWorker.ready(),
    backgroundHostCheck(hosts.filter(h => !h.startsWith('*.'))),
  ]);
  return { config, revision, hostCheck, wildcardCount:hosts.filter(h => h.startsWith('*.')).length,
    start: !!start?.isEnabled, next: !!next?.isEnabled, health, categories, shares,
    profilesReady, profiles:actor ? await adminProfiles(db,actor) : [],
    tasks:actor ? await operations(db,actor) : null, sessions, events: events.rows, usage: usage.rows };
}

export type Dashboard = Awaited<ReturnType<typeof dashboard>>;

export async function saveSettings(input: Record<string, unknown>, email: string) {
  if (typeof input.start !== 'boolean' || typeof input.next !== 'boolean' || !input.config || typeof input.config !== 'object')
    throw new BrowserPolicyError('Invalid settings.');
  let config;
  try { config = settings(input.config as Record<string,unknown>, true); }
  catch (e) { throw new BrowserPolicyError(e instanceof Error ? e.message : 'Invalid settings.'); }
  const db = await getReadyDb();
  const revoked=await db.transaction().execute(async tx => {
    await sql`SELECT pg_advisory_xact_lock(72823, 1)`.execute(tx);
    const rows = await tx.selectFrom('tool_configs').selectAll().where('tool_name','in',tools)
      .orderBy('tool_name').forUpdate().execute();
    const current = await browserSettings(tx);
    if (current.revision !== input.revision) throw new BrowserPolicyError('Policy changed. Refresh before saving.');
    for (const tool_name of tools) {
      const row = rows.find(r => r.tool_name === tool_name);
      const first = tool_name === tools[0];
      const old = row ? JSON.parse(row.config_json) : {};
      const merged = { ...old, ...(first ? config : { screenshotEnabled: config.screenshotEnabled }) };
      const values = { config_json: JSON.stringify(merged), is_enabled: Number(first ? input.start : input.next),
        updated_by: email, updated_at: new Date().toISOString() };
      if (row) await tx.updateTable('tool_configs').set(values).where('id','=',row.id).execute();
      else await tx.insertInto('tool_configs').values({ ...values, id:randomUUID(), tool_name }).execute();
      const snapshot = (value: object, enabled: number) => JSON.stringify({ config: value, isEnabled: !!enabled,
        descriptionOverride: row?.description_override ?? null });
      await tx.insertInto('tool_config_audit').values({ tool_name, operation: row ? 'update' : 'create',
        old_config: row ? snapshot(old,row.is_enabled) : null, new_config: snapshot(merged,values.is_enabled), changed_by: email }).execute();
    }
    const ids=await pruneProfiles(tx,config,input.start===true && input.next===true);
    await purgeBrowserHistory(tx, config.retentionDays);
    return ids;
  });
  if (!await closeProfiles(revoked)) throw new BrowserPolicyError('Policy saved and access revoked. Worker shutdown unconfirmed.');
}

export async function administer(action: unknown, id: unknown, userId: number, generation?:unknown) {
  const db = await getReadyDb();
  if (action==='clearProfile') return clearProfile(db,userId,id,true);
  if (action==='cancelRun' || action==='stopSchedule') return intervene(db,userId,action,id,generation);
  if (action === 'revoke' && typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)) {
    const grant = await revokeShare(id);
    await db.updateTable('browser_sessions').set({ state:'terminated', terminated_at:new Date().toISOString(),
      grant_id:null, pending_checkpoint:null, current_url:null }).where('grant_id','=',grant.id).where('state','in',active).execute();
    await audit({ userId, organizationId:grant.organizationId, threadId:null },'desktop','admin_revoke','ended');
    return;
  }
  if (action !== 'terminate' || typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new BrowserPolicyError('Invalid action.');
  const session = await db.selectFrom('browser_sessions').select(['provider','user_id','organization_id','thread_id','grant_id'])
    .where('id','=',id).where('state','in',active).executeTakeFirst();
  if (!session) throw new BrowserPolicyError('Session already closed. Refresh the dashboard.');
  const provider = session.provider === 'desktop' ? 'desktop' : 'cloud';
  const scope = { userId, organizationId:session.organization_id, threadId:null };
  // Fence in-flight writes and stream reauthorization before sidecar cleanup.
  await terminateBrowserSession(id);
  try {
    if (provider === 'cloud') await getBrowserWorkerClient().terminate(id);
    else if (session.grant_id) await ownedGrant(session.user_id,session.thread_id,session.grant_id,true)
      .catch(e => { if (!(e instanceof BrowserPolicyError)) throw e; });
  } catch {
    await audit(scope,provider,'admin_terminate','cleanup_failed',id);
    throw new BrowserPolicyError('Session blocked. Provider cleanup could not be confirmed. Check worker health or revoke the desktop share.');
  }
  await audit(scope,provider,'admin_terminate','ended',id);
}
