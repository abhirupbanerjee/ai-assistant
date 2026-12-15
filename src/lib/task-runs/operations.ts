import {cancelHandoffs} from './handoff-worker';
import { sql } from 'kysely';
import { activeOrganization } from '../active-membership';
import { BrowserPolicyError } from '../browser/routing';
import { uuid } from './definition';
import { alert, event, type Run, type Store } from './store';

export async function adminScope(db:Store,actor:number) {
  const row=await db.selectFrom('users').select('role').where('id','=',actor).executeTakeFirst();
  if (row?.role==='super_admin') return sql`true`;
  if (row?.role==='admin') {
    const org=await activeOrganization(db,actor);
    if (org!==null && await db.selectFrom('organizations').select('id').where('id','=',org)
      .where('status','=','active').executeTakeFirst()) return sql`organization_id=${org}`;
  }
}

export async function operations(db:Store,actor:number) {
  const allowed=await adminScope(db,actor);
  if (!allowed) return null;
  type Item={id:string;state:string;user_id:number;organization_id:number|null;generation:number;scheduled:boolean};
  const {rows:[summary]}=await sql<{queued:number;age:number;failures:number;attempts:number;cents:number;online:boolean}>`
    SELECT count(*) FILTER (WHERE state IN ('queued','recovering'))::int queued,
      coalesce(floor(extract(epoch from now()-min(created_at) FILTER (WHERE state IN ('queued','recovering')))),0)::int age,
      count(*) FILTER (WHERE state='failed' AND updated_at>now()-interval '24 hours')::int failures,
      coalesce(sum(launches) FILTER (WHERE created_at>now()-interval '24 hours'),0)::int attempts,
      coalesce(sum(cents) FILTER (WHERE created_at>now()-interval '24 hours'),0)::float8 cents,
      EXISTS(SELECT 1 FROM task_worker_status WHERE seen_at>now()-interval '60 seconds') online
    FROM task_runs WHERE ${allowed}`.execute(db);
  const {rows:items}=await sql<Item>`SELECT id,user_id,organization_id,state,generation,false scheduled
    FROM task_runs WHERE ${allowed} AND state NOT IN ('completed','failed','cancelled') AND deadline>now()
    UNION ALL SELECT id,user_id,organization_id,state,generation,true scheduled
    FROM task_schedules WHERE ${allowed} AND state='active' ORDER BY scheduled,id LIMIT 200`.execute(db);
  const {rows:audit}=await sql<{actor:number;organization_id:number|null;operation:string;outcome:string;created_at:string;target:string|null}>`
    SELECT actor,organization_id,operation,outcome,created_at,target FROM task_operations
    WHERE ${allowed} ORDER BY id DESC LIMIT 50`.execute(db);
  return {summary,items,audit};
}

export async function rejected(db:Store,actor:number,operation:unknown) {
  const name=typeof operation==='string' && ['schedule','compare','resume','pause','retry','cancel',
    'disableSchedule','cancelRun','stopSchedule'].includes(operation) ? operation:'request';
  const org=await activeOrganization(db,actor);
  await sql`INSERT INTO task_operations(actor,organization_id,operation,outcome)
    VALUES (${actor},${org},${name},'rejected')`.execute(db);
}

export async function intervene(db:Store,actor:number,action:'cancelRun'|'stopSchedule',id:unknown,generation:unknown) {
  const invalid=()=>new BrowserPolicyError('Task unavailable or changed. Refresh before continuing.');
  try {
    if (typeof id!=='string' || !uuid.test(id) || !Number.isSafeInteger(generation)) throw invalid();
    await db.transaction().execute(async tx=>{
      const allowed=await adminScope(tx,actor);
      if (!allowed) throw invalid();
      let org:number|null;
      if (action==='cancelRun') {
        const {rows:[run]}=await sql<Run>`UPDATE task_runs SET state='cancelled',generation=generation+1,
          lease_until=NULL,lease_owner=NULL,reason=NULL,updated_at=now() WHERE ${allowed} AND id=${id}
          AND state NOT IN ('completed','cancelled','failed') AND deadline>now() AND generation=${generation}
          RETURNING *`.execute(tx);
        if (!run) throw invalid();
        org=run.organization_id;
        await event(tx,run,'admin_cancel');
      } else {
        const {rows:[schedule]}=await sql<{organization_id:number|null;generation:number}>`UPDATE task_schedules
          SET state='disabled',next_at=NULL,updated_at=now(),generation=generation+1 WHERE ${allowed}
          AND id=${id} AND generation=${generation} AND state='active' RETURNING organization_id,generation`.execute(tx);
        if (!schedule) throw invalid();
        org=schedule.organization_id;
        await cancelHandoffs(tx,{schedule:id});
        await alert(tx,'schedule',id,schedule.generation,'disabled');
      }
      await sql`INSERT INTO task_operations(actor,organization_id,operation,target,outcome)
        VALUES (${actor},${org},${action},${id},'allowed')`.execute(tx);
    });
  } catch (e) {
    if (e instanceof BrowserPolicyError) await rejected(db,actor,action);
    throw e;
  }
}
