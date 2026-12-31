import { champUrl } from './champ-urls';
import { createHash, randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db/db-types';
import { completeReport, quietUntil } from './champ-report';
import { activeOrganization } from '../active-membership';
import { browserSettings, threadRestriction } from '../browser/access';
import { BrowserPolicyError, coerceAllowlist, publicBrowserOrigin } from '../browser/routing';
import { settings } from '../browser/settings';
import { comparison, publicUrl, revision, uuid, type Definition, type Page } from './definition';

export type Store = Kysely<DB>;
export type Owner = { user_id: number; thread_id: string; organization_id: number | null };
export type Run = Owner & {
  handoff_parent?:string|null; champ_pages:Page[]; schedule_id:string|null; id:string; generation:number; state:string; definition:Definition; revision:string;
  next_step:number; attempts:number; launches:number; cents:number; reason:string|null;
  deadline:string; created_at:string; lease_owner:string|null; source_plan_id:string|null;
};
export function pages(run:Run):Page[] {
  return [...run.definition.urls.map(url=>({url,depth:0})),...(run.champ_pages ?? [])];
}
const denied = () => new BrowserPolicyError('Background comparison unavailable under the current policy.');
export const terminal = ['completed','cancelled','failed'];

export async function owner(db: Store, userId: number, thread: unknown): Promise<Owner> {
  if (typeof thread !== 'string' || !thread || thread.length > 200) throw denied();
  const org = await activeOrganization(db,userId);
  const row = await db.selectFrom('threads').select(['user_id','organization_id']).where('id','=',thread).executeTakeFirst();
  if (!row || row.user_id !== userId || (row.organization_id !== null && row.organization_id !== org)) throw denied();
  return { user_id:userId, thread_id:thread, organization_id:org };
}

// Ordinary uncategorized chats have a null organization. Never admit a
// mixed-organization thread or infer the responsibility's scope from that null.
export function champThread(user:number,org:number|null) {
  return sql`t.user_id=${user} AND t.thread_kind='owned' AND
    (t.organization_id=${org}::integer OR (t.organization_id IS NULL AND NOT EXISTS
      (SELECT 1 FROM thread_categories tc JOIN categories cat ON cat.id=tc.category_id
        WHERE tc.thread_id=t.id AND cat.organization_id IS NOT NULL)))`;
}

// Do not inherit a chat request's model, cookies, tool overrides or desktop grant.
export async function authorize(db: Store, scope: Owner, plan?: Definition, scheduled = false) {
  const { user_id:user, thread_id:thread, organization_id:org } = scope;
  const current = await browserSettings(db);
  if (!current.start?.isEnabled || !current.next?.isEnabled ||
      (await owner(db,user,thread)).organization_id !== org) throw denied();
  if (org !== null && !await db.selectFrom('organizations').select('id')
    .where('id','=',org).where('status','=','active').executeTakeFirst()) throw denied();
  const config = settings(current.start.config);
  if (!config.backgroundEnabled || (plan?.surface==='champ' ? !config.champEnabled : !config.comparisonsEnabled) || (scheduled && !config.schedulesEnabled) || !config.cloudEnabled ||
      await threadRestriction(db,user,org,thread,true,current.start.config)) throw denied();
  if (plan) {
    if (plan.kind !== 'public-comparison' || plan.version !== 1 || plan.rate !== config.cloudStartCents) throw denied();
    if (plan.surface==='champ') {
      const brief=plan.champ;
      if (!scheduled || !brief || !(await sql`SELECT 1 FROM threads t WHERE t.id=${thread}
        AND ${champThread(user,org)}`.execute(db)).rows.length) throw denied();
      if (brief.binding && !(await sql`SELECT 1 FROM knowledge_bindings b JOIN mcp_connections c
        ON c.id=b.connection_id AND c.owner_id=b.owner_id AND c.organization_id=b.organization_id
        WHERE b.id=${brief.binding} AND b.owner_id=${user} AND b.organization_id=${org}
          AND b.revision=${brief.bindingRevision} AND c.generation=${brief.connectionGeneration}
          AND c.status='connected'`.execute(db)).rows.length) throw denied();
    }
    const blocked = coerceAllowlist(config.champBlockedHosts);
    if (plan.surface==='champ' && plan.champ?.render && config.champDisableRendering)
      throw new BrowserPolicyError('JavaScript rendering is disabled. Turn it off to check public HTML.');
    for (const [index,url] of plan.urls.entries()) {
      const target = plan.surface === 'champ' ? champUrl(url) : publicUrl(url);
      try { publicBrowserOrigin(target, blocked); }
      catch (e) { throw new BrowserPolicyError('Link '+(index+1)+' — '+(e as Error).message); }
    }
  }
  return { config, revision:current.revision };
}

export async function alert(db:Store, target:'run'|'schedule', id:string, generation:number, kind:string) {
  await sql`INSERT INTO task_alerts(delivery_key,run_id,schedule_id,kind)
    VALUES (${[target,id,generation].join('/')},${target==='run'?id:null},${target==='schedule'?id:null},${kind})
    ON CONFLICT DO NOTHING`.execute(db);
}

export async function event(db: Store, run: Run, name: string) {
  // Delivery key for the owner feed. No URLs, excerpts, phrases or provider errors.
  await sql`INSERT INTO task_run_events(run_id,generation,step,event)
    VALUES (${run.id},${run.generation},${run.next_step},${name}) ON CONFLICT DO NOTHING`.execute(db);
  if (run.handoff_parent) {
    if (terminal.includes(run.state)) {
      // A verification is evidence on the original run, never another report.
      await sql`INSERT INTO task_run_events(run_id,generation,step,event)
        SELECT h.run_id,0,h.step,CASE WHEN r.state='completed' AND result.evidence->>'status'='ok'
          THEN 'handoff_readable' WHEN r.state='cancelled' THEN 'handoff_cancelled' ELSE 'handoff_unverified' END
        FROM task_runs r JOIN champ_handoffs h ON h.run_id=r.handoff_parent
        LEFT JOIN task_run_results result ON result.run_id=r.id AND result.step=0
        WHERE r.id=${run.id} ON CONFLICT DO NOTHING`.execute(db);
    }
    return;
  }
  let kind:string|undefined;
  if (run.state==='completed') {
    kind='completed';
    if (run.schedule_id && run.definition.champ) {
      kind=await completeReport(db,run);
      if (!kind) return;
    } else if (run.schedule_id) {
      const {rows}=await sql<{evidence:string}>`SELECT evidence::text FROM task_run_results
        WHERE run_id=${run.id} ORDER BY step`.execute(db);
      const digest=createHash('sha256').update(JSON.stringify(rows)).digest('hex');
      const {rows:[before]}=await sql<{last_digest:string|null}>`SELECT last_digest FROM task_schedules
        WHERE id=${run.schedule_id} FOR UPDATE`.execute(db);
      if (before.last_digest && before.last_digest!==digest) kind='changed';
      await sql`UPDATE task_schedules SET last_digest=${digest}, last_success=now()
        WHERE id=${run.schedule_id}`.execute(db);
    }
    if (kind==='completed' && (await sql`SELECT 1 FROM task_preferences WHERE user_id=${run.user_id}
      AND bucket=${run.organization_id ?? -run.user_id} AND muted`.execute(db)).rows.length) return;
  } else if (run.state==='failed') kind='failed';
  else if (run.state==='waiting_for_user') kind='approval';
  else if (run.state==='paused' && run.reason) kind='blocked';
  else if (name==='admin_cancel') kind='cancelled';
  if (kind==='blocked') {
    await sql`INSERT INTO task_operations(actor,organization_id,operation,target,outcome)
      VALUES (${run.user_id},${run.organization_id},'worker',${run.id},${name})`.execute(db);
  }
  if (kind) {
    await alert(db,'run',run.id,run.generation,kind);
    const brief=run.definition.champ;
    if (brief?.quietStart && run.state==='completed') {
      const until=quietUntil(brief,Date.now());
      if (until) await sql`UPDATE task_alerts SET available_at=${new Date(until)}
        WHERE run_id=${run.id} AND kind=${kind}`.execute(db);
    }
  }
}

export async function enqueue(db: Store, user: number, input: Record<string,unknown>) {
  const requestId = input.requestId;
  if (typeof requestId !== 'string' || !uuid.test(requestId)) throw denied();
  return db.transaction().execute(async tx => {
    await sql`SELECT pg_advisory_xact_lock(72824,0)`.execute(tx);
    const scope = await owner(tx,user,input.threadId);
    const {config} = await authorize(tx,scope);
    const plan = comparison(input,config.cloudStartCents);
    await authorize(tx,scope,plan);
    const source = input.planId ?? null;
    if (source !== null && (typeof source !== 'string' || !(await sql`SELECT 1 FROM task_plans p
      JOIN users u ON u.id=${user} WHERE p.id=${source} AND p.thread_id=${scope.thread_id}
        AND p.user_id IN (u.email,u.id::text)`.execute(tx)).rows.length)) throw denied();
    const existing = (await sql<Run>`SELECT * FROM task_runs WHERE user_id=${user} AND request_id=${requestId}`.execute(tx)).rows[0];
    if (existing) {
      if (existing.revision !== revision(plan) || existing.thread_id !== scope.thread_id ||
          existing.organization_id !== scope.organization_id || existing.source_plan_id !== source) throw denied();
      return existing.id;
    }
    return insertRun(tx,scope,config,plan,requestId,source);
  });
}

// Caller holds the global admission lock inside its transaction.
export async function insertRun(tx:Store, scope:Owner, config:ReturnType<typeof settings>, plan:Definition,
  requestId:string, source:unknown, schedule?:{id:string;at:Date},parent?:string) {
  const user=scope.user_id;
  const {rows:[limits]} = await sql<{full:boolean}>`SELECT count(*) >= 100 OR
    count(*) FILTER (WHERE user_id=${user}) >= 5 AS full FROM task_runs
    WHERE deadline>now() AND state NOT IN ('completed','failed','cancelled')`.execute(tx);
  if (limits.full) throw new BrowserPolicyError('Background queue full. Finish or cancel a run first.');
  await checkBudget(tx,scope,config,plan.champ?.pages ?? plan.urls.length);
  const {rows:[run]} = await sql<Run>`INSERT INTO task_runs
    (id,user_id,thread_id,organization_id,request_id,definition,revision,source_plan_id,schedule_id,occurrence,handoff_parent)
    VALUES (${randomUUID()},${user},${scope.thread_id},${scope.organization_id},${requestId},
      ${JSON.stringify(plan)}::jsonb,${revision(plan)},${source},${schedule?.id ?? null},${schedule?.at ?? null},${parent ?? null}) RETURNING *`.execute(tx);
  await event(tx,run,'queued');
  return run.id;
}

export async function checkBudget(db: Store, scope: Owner, config: ReturnType<typeof settings>, pages: number) {
  const {rows:[usage]} = await sql<{over:boolean}>`SELECT EXISTS (
    SELECT 1 FROM task_user_usage WHERE user_id=${scope.user_id} AND day=(now() AT TIME ZONE 'UTC')::date
      AND (starts+${pages} > ${config.backgroundUserStarts} OR
        (${config.backgroundUserCents} > 0 AND cents+${config.cloudStartCents*pages} > ${config.backgroundUserCents}))
    UNION ALL SELECT 1 FROM browser_daily_usage WHERE bucket=${scope.organization_id ?? -scope.user_id}
      AND day=(now() AT TIME ZONE 'UTC')::date AND (starts+${pages} > ${config.dailyStarts} OR
        (${config.dailyBudgetCents} > 0 AND cents+${config.cloudStartCents*pages} > ${config.dailyBudgetCents}))
    ) AS over`.execute(db);
  if (usage.over || pages > Math.min(config.dailyStarts,config.backgroundUserStarts) ||
      [config.backgroundUserCents,config.dailyBudgetCents].some(cap => cap && pages*config.cloudStartCents > cap)) {
    throw new BrowserPolicyError('Daily background or browser budget reached.');
  }
}

export async function control(db: Store, user: number, input: Record<string,unknown>) {
  const { id, generation, action } = input;
  if (typeof id !== 'string' || !uuid.test(id) || !Number.isSafeInteger(generation)) throw denied();
  return db.transaction().execute(async tx => {
    const scope = await owner(tx,user,input.threadId);
    const {rows:[run]} = await sql<Run>`SELECT * FROM task_runs WHERE id=${id} AND user_id=${user}
      AND thread_id=${scope.thread_id} AND organization_id IS NOT DISTINCT FROM ${scope.organization_id}
      AND generation=${generation} AND deadline>clock_timestamp() FOR UPDATE`.execute(tx);
    if (!run || run.handoff_parent || terminal.includes(run.state)) throw new BrowserPolicyError('Run changed or closed. Refresh before continuing.');
    let next: string;
    if (action === 'cancel') next='cancelled';
    else if (action === 'pause' && ['queued','running','recovering'].includes(run.state)) next='paused';
    else if ((action === 'resume' && run.state === 'paused') || (action === 'retry' && run.state === 'waiting_for_user')) {
      const {config} = await authorize(tx,run,run.definition,!!run.schedule_id);
      await checkBudget(tx,run,config,pages(run).length-run.next_step);
      next='queued';
    } else throw denied();
    if (run.state === 'waiting_for_user') {
      const decision = await sql`UPDATE task_run_decisions SET decision=${action},decided_at=clock_timestamp()
        WHERE run_id=${id} AND generation=${generation} AND actor=${user} AND revision=${run.revision}
        AND step=${run.next_step} AND decision IS NULL AND expires_at>clock_timestamp() RETURNING step`.execute(tx);
      if (!decision.rows.length && action !== 'cancel') throw new BrowserPolicyError('Decision expired. Start a new run.');
    }
    const {rows:[updated]} = await sql<Run>`UPDATE task_runs SET state=${next},reason=NULL,generation=generation+1,
      ready_at=now(),lease_until=NULL,lease_owner=NULL,updated_at=now() WHERE id=${id} RETURNING *`.execute(tx);
    await event(tx,updated,next);
  });
}

// Let an owner reach cancellation even when new background work is disabled.
export async function hasRuns(db: Store, user: number, thread: string) {
  try {
    const scope = await owner(db,user,thread);
    return !!(await sql`SELECT 1 FROM task_runs WHERE user_id=${user} AND thread_id=${thread}
      AND organization_id IS NOT DISTINCT FROM ${scope.organization_id} LIMIT 1`.execute(db)).rows.length;
  } catch (e) {
    if (e instanceof BrowserPolicyError) return false;
    throw e;
  }
}

export async function listRuns(db: Store, user: number, thread: unknown, selected?:string|null) {
  if (selected && !uuid.test(selected)) throw denied();
  const scope = await owner(db,user,thread);
  let access: Awaited<ReturnType<typeof authorize>> | undefined;
  try { access = await authorize(db,scope); }
  catch (e) { if (!(e instanceof BrowserPolicyError)) throw e; }
  const {rows} = await sql<Run & {results:unknown[]; expired:boolean}>`SELECT r.*,
    r.state NOT IN ('completed','failed','cancelled') AND (r.deadline<=now() OR EXISTS (
      SELECT 1 FROM task_run_decisions d WHERE d.run_id=r.id AND d.generation=r.generation AND d.expires_at<=now()
    )) AS expired,
    coalesce((SELECT jsonb_agg(jsonb_build_object('step',step,'at',observed_at,'evidence',evidence)
      ORDER BY step) FROM task_run_results WHERE run_id=r.id AND observed_at>now()-interval '24 hours'),'[]') results
    FROM task_runs r WHERE r.handoff_parent IS NULL AND (${selected || null}::uuid IS NULL OR r.id=${selected || null}) AND user_id=${user} AND thread_id=${scope.thread_id}
      AND organization_id IS NOT DISTINCT FROM ${scope.organization_id}
    ORDER BY (state IN ('completed','failed','cancelled') OR deadline<=now()), created_at DESC LIMIT 25`.execute(db);
  const {rows:[pulse]} = await sql<{online:boolean}>`SELECT seen_at>now()-interval '60 seconds' AS online FROM task_worker_status WHERE id=1`.execute(db);
  return { online:!!pulse?.online, rate:access?.config.cloudStartCents, schedulesEnabled:access?.config.schedulesEnabled, runs:await Promise.all(rows.map(async r => {
    let visible=!!access && (!r.schedule_id || access.config.schedulesEnabled);
    try { for (const url of r.definition.urls) publicBrowserOrigin(url,coerceAllowlist(access?.config.champBlockedHosts)); }
    catch { visible=false; }
    if (r.definition.surface==='champ') {
      try { await authorize(db,r,r.definition,true); visible=true; }
      catch (error) { if (!(error instanceof BrowserPolicyError)) throw error; visible=false; }
    }
    return { id:r.id, scheduleId:r.schedule_id, generation:r.generation, state:r.expired ? 'failed' : r.state, reason:r.expired ? 'expired' : r.reason, done:r.next_step, total:pages(r).length,
      launches:r.launches, cents:r.cents, deadline:r.deadline, created:r.created_at,
      urls:visible ? pages(r).map(p=>p.url) : [], term:visible ? r.definition.term : '', results:visible ? r.results : [] };
  })) };
}
