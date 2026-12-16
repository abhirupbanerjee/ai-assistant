import { sql } from 'kysely';
import { browserSettings } from '../browser/access';
import { settings } from '../browser/settings';
import { activeOrganization } from '../active-membership';
import { BrowserPolicyError } from '../browser/routing';
import type { Store } from './store';

// Each query aliases an owned run or schedule as x and its thread as t.
const taskLabel = sql`CASE WHEN x.definition->>'surface'='champ' THEN 'Champ' ELSE 'Chat' END AS owner,
  coalesce(x.definition->'champ'->>'objective',t.title) AS title`;

async function context(db:Store,user:number) {
  const org=await activeOrganization(db,user);
  // All three queries join the current thread as well as the immutable scope.
  const owned=sql`t.user_id=${user} AND x.user_id=${user}
    AND x.organization_id IS NOT DISTINCT FROM ${org}::integer
    AND (t.organization_id IS NULL OR t.organization_id=x.organization_id)`;
  // Start from owned tasks so the frequent badge poll can use the owner
  // indexes without examining every tenant's notification history.
  const alerts=sql`FROM (
    SELECT a.*,x.thread_id,${taskLabel} FROM task_runs x JOIN threads t ON t.id=x.thread_id
      JOIN task_alerts a ON a.run_id=x.id WHERE ${owned}
    UNION ALL
    SELECT a.*,x.thread_id,${taskLabel} FROM task_schedules x JOIN threads t ON t.id=x.thread_id
      JOIN task_alerts a ON a.schedule_id=x.id WHERE ${owned}
  ) a WHERE a.available_at<=now()`;
  return {bucket:org ?? -user,owned,alerts};
}

export async function badge(db:Store,user:number) {
  const {alerts,owned}=await context(db,user);
  const policy=await browserSettings(db);
  const config=settings(policy.start?.config ?? {});
  const enabled=!!(policy.start?.isEnabled && policy.next?.isEnabled && config.champEnabled && config.backgroundEnabled && config.schedulesEnabled && config.cloudEnabled);
  return (await sql<{unread:number;available:boolean;champ:boolean;dev:boolean}>`SELECT
    ${!!policy.start?.isEnabled && config.devEnabled}::boolean dev,
    (${enabled} OR EXISTS(SELECT 1 FROM task_schedules x JOIN threads t ON t.id=x.thread_id
      WHERE ${owned} AND x.definition->>'surface'='champ')) champ,
    (SELECT count(*)::int ${alerts} AND a.read_at IS NULL) unread,
    (EXISTS (SELECT 1 FROM task_runs x JOIN threads t ON t.id=x.thread_id WHERE ${owned})
      OR EXISTS (SELECT 1 FROM task_schedules x JOIN threads t ON t.id=x.thread_id WHERE ${owned})) available`.execute(db)).rows[0];
}

export async function overview(db:Store,user:number) {
  const {bucket,owned,alerts}=await context(db,user);
  const [history,schedules,notifications,prefs]=await Promise.all([
    sql<{id:string;thread_id:string;title:string;owner:'Chat'|'Champ';state:string;done:number;total:number;created_at:string;cents:number;schedule_id:string|null}>`
      SELECT x.id,x.thread_id,
        ${taskLabel},
        x.created_at,x.cents,x.schedule_id,x.next_step done,jsonb_array_length(x.definition->'urls')+jsonb_array_length(x.champ_pages) total,
        CASE WHEN x.state NOT IN ('completed','failed','cancelled') AND (x.deadline<=now() OR EXISTS (
          SELECT 1 FROM task_run_decisions d WHERE d.run_id=x.id AND d.generation=x.generation AND d.expires_at<=now()
        )) THEN 'failed' ELSE x.state END state
      FROM task_runs x JOIN threads t ON t.id=x.thread_id WHERE ${owned} AND x.handoff_parent IS NULL
      ORDER BY (x.state IN ('completed','failed','cancelled') OR x.deadline<=now()), x.created_at DESC LIMIT 100`.execute(db),
    sql<{id:string;thread_id:string;title:string;owner:'Chat'|'Champ';state:string;generation:number;zone:string;cadence:string;
      local_start:string;next_at:string|null;last_success:string|null;max_cents:number;catch_up:boolean}>`
      SELECT x.id,x.thread_id,${taskLabel},x.state,x.generation,x.zone,x.cadence,x.local_start,x.next_at,
        x.last_success,(x.definition->>'maxCents')::int max_cents,x.catch_up
      FROM task_schedules x JOIN threads t ON t.id=x.thread_id WHERE ${owned}
      ORDER BY (x.state='active') DESC,x.next_at,x.updated_at DESC LIMIT 100`.execute(db),
    sql<{id:string;thread_id:string;title:string;owner:'Chat'|'Champ';kind:string;created_at:string;read_at:string|null;run_id:string|null;schedule_id:string|null}>`
      SELECT a.id::text,a.kind,a.created_at,a.read_at,a.run_id,a.schedule_id,a.thread_id,a.owner,a.title
      ${alerts} ORDER BY (a.read_at IS NULL) DESC,a.id DESC LIMIT 100`.execute(db),
    sql`SELECT 1 FROM task_preferences WHERE user_id=${user} AND bucket=${bucket} AND muted`.execute(db),
  ]);
  const policy = await browserSettings(db);
  const config = settings(policy.start?.config ?? {});
  const canSchedule = !!(policy.start?.isEnabled && policy.next?.isEnabled && config.cloudEnabled &&
    config.backgroundEnabled && config.comparisonsEnabled && config.schedulesEnabled);
  return {canSchedule,runs:history.rows,schedules:schedules.rows,alerts:notifications.rows,muted:!!prefs.rows.length};
}
export type Overview=Awaited<ReturnType<typeof overview>>;

export async function preferences(db:Store,user:number,input:Record<string,unknown>) {
  const {bucket,alerts}=await context(db,user);
  if (input.action==='mute' && typeof input.muted==='boolean') {
    await sql`INSERT INTO task_preferences(user_id,bucket,muted) VALUES (${user},${bucket},${input.muted})
      ON CONFLICT(user_id,bucket) DO UPDATE SET muted=excluded.muted`.execute(db);
  } else if (input.action==='read' && typeof input.id==='string' && /^\d{1,18}$/.test(input.id)) {
    await sql`UPDATE task_alerts SET read_at=now() WHERE read_at IS NULL AND id IN
      (SELECT a.id ${alerts} AND a.id=${input.id})`.execute(db);
  } else throw new BrowserPolicyError('Unknown notification setting.');
}
