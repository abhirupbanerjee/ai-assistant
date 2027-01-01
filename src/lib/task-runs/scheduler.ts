import {cancelHandoffs} from './handoff-worker';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { BrowserPolicyError } from '../browser/routing';
import { monitorCheck } from '../projects/monitor-check';
import { comparison, revision, uuid, type Definition } from './definition';
import { firstInstant, slots, type Cadence } from './calendar';
import { alert, authorize, insertRun, owner, type Owner, type Store } from './store';

type Schedule = Owner & {
  id:string; state:string; generation:number; revision:string; definition:Definition;
  local_start:string; zone:string; cadence:Cadence; catch_up:boolean; next_at:string;
};
const invalid = () => new BrowserPolicyError('Schedule unavailable or changed. Refresh and try again.');
const timestamp = async (db:Store) => Number((await sql<{ms:string}>`SELECT floor(extract(epoch from clock_timestamp())*1000) AS ms`.execute(db)).rows[0].ms);

export async function createSchedule(db:Store,user:number,input:Record<string,unknown>) {
  const {requestId,cadence,start,zone,catchUp}=input;
  if (typeof requestId!=='string' || !uuid.test(requestId) || typeof catchUp!=='boolean' ||
      typeof start!=='string' || typeof zone!=='string' ||
      (cadence!=='once' && cadence!=='daily' && cadence!=='weekly')) throw invalid();
  const at=firstInstant(start,zone);
  return db.transaction().execute(async tx=>{
    await sql`SELECT pg_advisory_xact_lock(72824,0)`.execute(tx);
    const scope=await owner(tx,user,input.threadId);
    const {config}=await authorize(tx,scope,undefined,true);
    const plan=comparison(input,config.cloudStartCents);
    await authorize(tx,scope,plan,true);
    const {rows:[prev]}=await sql<Schedule>`SELECT * FROM task_schedules
      WHERE user_id=${user} AND request_id=${requestId}`.execute(tx);
    if (prev) {
      if (prev.thread_id!==scope.thread_id || prev.organization_id!==scope.organization_id ||
          prev.revision!==revision(plan) || prev.cadence!==cadence || prev.zone!==zone ||
          prev.local_start!==start || prev.catch_up!==catchUp) throw invalid();
      return prev.id;
    }
    if (at<=await timestamp(tx)) throw new BrowserPolicyError('Choose a future start time.');
    if ((await sql`SELECT 1 FROM task_schedules WHERE user_id=${user} AND state='active' OFFSET 19 LIMIT 1`.execute(tx)).rows.length)
      throw new BrowserPolicyError('Limit of 20 active schedules. Disable a schedule first.');
    const id=randomUUID();
    await sql`INSERT INTO task_schedules(id,request_id,user_id,organization_id,thread_id,definition,
      revision,cadence,local_start,zone,catch_up,next_at)
      VALUES (${id},${requestId},${user},${scope.organization_id},${scope.thread_id},${JSON.stringify(plan)}::jsonb,
        ${revision(plan)},${cadence},${start},${zone},${catchUp},${new Date(at)})`.execute(tx);
    return id;
  });
}

export async function disableSchedule(db:Store,user:number,input:Record<string,unknown>) {
  if (typeof input.id!=='string' || !uuid.test(input.id) || !Number.isSafeInteger(input.generation)) throw invalid();
  const scope=await owner(db,user,input.threadId);
  const id=input.id;
  await db.transaction().execute(async tx=>{
    const result=await sql`UPDATE task_schedules SET state='disabled',next_at=NULL,updated_at=now(),generation=generation+1
      WHERE id=${input.id} AND thread_id=${scope.thread_id} AND user_id=${user}
      AND organization_id IS NOT DISTINCT FROM ${scope.organization_id} AND generation=${input.generation}
      AND state='active' RETURNING id`.execute(tx);
    if (!result.rows.length) throw invalid();
    await cancelHandoffs(tx,{schedule:id});
  });
}

// One short, atomic transaction per schedule. Use the database clock, never a
// worker's wall clock. The optional clock is only supplied by integration tests.
export async function dispatchDue(db:Store, clock?:number) {
  return db.transaction().execute(async tx=>{
    const now=clock ?? await timestamp(tx);
    const {rows:[item]}=await sql<Schedule>`SELECT * FROM task_schedules WHERE state='active'
      AND next_at<=${new Date(now)} ORDER BY next_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`.execute(tx);
    if (!item) return false;
    const {due,next}=slots(item.local_start,item.zone,item.cadence,now);
    const flex=(item.definition.champ?.flex ?? 0)*60000;
    let state=next===undefined?'finished':'active';
    let notice:string|undefined;
    try {
      if (revision(item.definition)!==item.revision) throw invalid();
      if(item.definition.champ)await monitorCheck(tx,item.id);
      const {config}=await authorize(tx,item,item.definition,true);
      if (due===undefined || due+flex<new Date(item.next_at).getTime() || (!item.catch_up && now-due>300_000)) {
        notice='missed';
      } else if ((await sql`SELECT 1 FROM task_runs WHERE schedule_id=${item.id}
        AND occurrence=${new Date(due)}`.execute(tx)).rows.length) {
        // A repeated slot can survive a clock correction or an edited schedule.
        // Preserve its original result and advance without admitting it again.
      } else if ((await sql`SELECT 1 FROM task_runs WHERE schedule_id=${item.id}
        AND state NOT IN ('completed','failed','cancelled')`.execute(tx)).rows.length) {
        notice='overlap';
      } else {
        await sql`SELECT pg_advisory_xact_lock(72824,0)`.execute(tx);
        await insertRun(tx,item,config,item.definition,randomUUID(),null,{id:item.id,at:new Date(due)});
      }
    } catch (e) {
      if (!(e instanceof BrowserPolicyError)) throw e;
      if (/budget|queue full/i.test(e.message)) notice='capacity';
      else { state='blocked'; notice='schedule_blocked'; }
    }
    if (notice==='schedule_blocked' || notice==='capacity') {
      await sql`INSERT INTO task_operations(actor,organization_id,operation,target,outcome)
        VALUES (${item.user_id},${item.organization_id},'scheduler',${item.id},${notice})`.execute(tx);
    }
    if (state==='blocked') await cancelHandoffs(tx,{schedule:item.id});
    if (notice) await alert(tx,'schedule',item.id,item.generation,notice);
    await sql`UPDATE task_schedules SET state=${state},generation=generation+1,updated_at=now(),
      next_at=${state==='active' && next!==undefined ? new Date(next):null} WHERE id=${item.id}`.execute(tx);
    return true;
  });
}

// Only the successful sync ID crosses this boundary. Never read connector
// contracts, credentials or source content. Deduplication and admission commit together.
export async function dispatchEvent(db:Store) {
  return db.transaction().setIsolationLevel('read committed').execute(async tx=>{
    if (!(await sql`SELECT 1 FROM task_schedules WHERE cadence='event' AND state='active' LIMIT 1`.execute(tx)).rows.length) return false;
    const eligible=sql`FROM task_schedules s
      LEFT JOIN knowledge_bindings b ON b.id=s.definition->'champ'->>'binding'
        AND b.owner_id=s.user_id AND b.organization_id=s.organization_id AND b.revision::text=s.definition->'champ'->>'bindingRevision'
      LEFT JOIN mcp_connections c ON c.id=b.connection_id AND c.owner_id=b.owner_id AND c.organization_id=b.organization_id
        AND c.status='connected' AND c.generation::text=s.definition->'champ'->>'connectionGeneration'
      LEFT JOIN LATERAL (SELECT k.id event_id FROM knowledge_runs k WHERE k.binding_id=b.id AND k.owner_id=s.user_id
        AND k.organization_id=s.organization_id AND k.status='succeeded' AND k.created_at>s.consent_at
        AND NOT EXISTS (SELECT 1 FROM champ_events d WHERE d.schedule_id=s.id AND d.event_id=k.id)
        ORDER BY k.created_at,k.id LIMIT 1) e ON true
      WHERE s.cadence='event' AND s.state='active' AND (c.id IS NULL OR e.event_id IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM task_runs WHERE schedule_id=s.id AND state NOT IN ('completed','failed','cancelled'))
    `;
    // SKIP LOCKED can find a row just after another dispatcher commits. Its
    // statement snapshot still predates that dispatcher's run and event receipt.
    const {rows:[locked]}=await sql<{id:string}>`SELECT s.id ${eligible}
      ORDER BY s.updated_at,s.id LIMIT 1 FOR UPDATE OF s SKIP LOCKED`.execute(tx);
    if (!locked) return false;
    // Recheck eligibility with a fresh READ COMMITTED snapshot under the schedule lock.
    const {rows:[item]}=await sql<Schedule & {event_id:string|null}>`SELECT s.*,e.event_id
      ${eligible} AND s.id=${locked.id}`.execute(tx);
    if (!item) return false;
    try {
      if (!item.event_id || !item.definition.champ?.binding || revision(item.definition)!==item.revision) throw invalid();
      await monitorCheck(tx,item.id);
      const {config}=await authorize(tx,item,item.definition,true);
      await sql`SELECT pg_advisory_xact_lock(72824,0)`.execute(tx);
      await insertRun(tx,item,config,item.definition,randomUUID(),null,{id:item.id,at:new Date()});
      await sql`INSERT INTO champ_events(schedule_id,event_id) VALUES (${item.id},${item.event_id})`.execute(tx);
      await sql`UPDATE task_schedules SET generation=generation+1,updated_at=now() WHERE id=${item.id}`.execute(tx);
    } catch (error) {
      if (!(error instanceof BrowserPolicyError)) throw error;
      if (/budget|queue full/i.test(error.message)) {
        await sql`UPDATE task_schedules SET updated_at=now() WHERE id=${item.id}`.execute(tx);
        return false;
      }
      await sql`UPDATE task_schedules SET state='blocked',generation=generation+1,updated_at=now() WHERE id=${item.id}`.execute(tx);
      await cancelHandoffs(tx,{schedule:item.id});
      await alert(tx,'schedule',item.id,item.generation,'schedule_blocked');
    }
    return true;
  });
}
