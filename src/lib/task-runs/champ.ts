import {asSelection} from '../agent-registry/catalogue';
import { bonfirePortal } from './champ-urls';
import {cancelHandoffs} from './handoff-worker';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { activeOrganization } from '../active-membership';
import { browserSettings } from '../browser/access';
import { settings } from '../browser/settings';
import { BrowserPolicyError } from '../browser/routing';
import { firstInstant, type Cadence } from './calendar';
import { comparison, MAX_ATTEMPTS, revision, uuid, type Brief, type Definition } from './definition';
import { authorize, champThread, checkBudget, owner, type Store, type Run } from './store';
import type { Source } from './champ-report';

const invalid=()=>new BrowserPolicyError('Responsibility unavailable or changed. Refresh My Day.');
type Responsibility = {
  id:string; thread_id:string; generation:number; definition:Definition; cadence:Cadence|'event';
  zone:string; local_start:string; next_at:string|null; state:string; last_success:string|null;
};
type Activity = {
  id:string;thread_id:string;state:string;objective:string;output:Brief['output'];created_at:string;
  handoff:string|null; cents:number;reason:string|null;coverage:string|null;change:string|null;audio_state:string|null;
};

export async function myDay(db:Store,user:number) {
  const org=await activeOrganization(db,user);
  const policy=await browserSettings(db);
  const config=settings(policy.start?.config ?? {});
  const enabled=!!(policy.start?.isEnabled && policy.next?.isEnabled && config.champEnabled && config.backgroundEnabled &&
    config.schedulesEnabled && config.cloudEnabled && config.allowlist.trim());
  const owned=champThread(user,org);
  const scope=sql`${owned} AND x.user_id=${user} AND x.organization_id IS NOT DISTINCT FROM ${org}::integer
    AND x.definition->>'surface'='champ'`;
  const {rows:responsibilities}=await sql<Responsibility>`SELECT x.id,x.thread_id,x.generation,x.definition,x.cadence,
    x.zone,x.local_start,x.next_at,x.state,x.last_success FROM task_schedules x JOIN threads t ON x.thread_id=t.id
    WHERE ${scope} ORDER BY x.next_at,x.updated_at DESC`.execute(db);
  const {rows:activity}=await sql<Activity>`SELECT x.id,x.thread_id,x.state,x.created_at,x.reason,
    x.cents+coalesce((SELECT cents FROM task_runs WHERE handoff_parent=x.id),0) AS cents,
    (SELECT CASE WHEN child.state='completed' THEN CASE WHEN evidence.evidence->>'status'='ok'
        THEN 'readable' ELSE 'unverified' END WHEN child.state IN ('failed','cancelled') THEN child.state ELSE h.state END
      FROM champ_handoffs h LEFT JOIN task_runs child ON child.handoff_parent=h.run_id
      LEFT JOIN task_run_results evidence ON evidence.run_id=child.id AND evidence.step=0
      WHERE h.run_id=x.id AND r.expires_at>now()) handoff,
    x.definition->'champ'->>'objective' objective,x.definition->'champ'->>'output' output,r.coverage,r.change,r.audio_state
    FROM task_runs x JOIN threads t ON t.id=x.thread_id LEFT JOIN champ_reports r ON r.run_id=x.id AND r.expires_at>now()
    WHERE ${scope} AND x.handoff_parent IS NULL ORDER BY (x.state IN ('completed','failed','cancelled')),x.created_at DESC LIMIT 50`.execute(db);
  const threads=enabled ? (await sql<{id:string;title:string}>`SELECT t.id,t.title FROM threads t
    WHERE ${owned} ORDER BY t.updated_at DESC LIMIT 100`.execute(db)).rows : [];
  const bindings=enabled && org!==null ? (await sql<{id:string;revision:number;generation:number;provider:string}>`
    SELECT b.id,b.revision,c.generation,c.provider FROM knowledge_bindings b JOIN mcp_connections c
      ON c.id=b.connection_id AND b.owner_id=c.owner_id AND b.organization_id=c.organization_id
    WHERE c.status='connected' AND b.owner_id=${user} AND b.organization_id=${org} ORDER BY b.created_at DESC LIMIT 100`.execute(db)).rows : [];
  const online=!!(await sql`SELECT 1 FROM task_worker_status WHERE id=1 AND seen_at>now()-interval '60 seconds'`.execute(db)).rows.length;
  return {handoffs:enabled && config.handoffsEnabled && config.devEnabled,context:user+'/'+org,enabled,online,rate:config.cloudStartCents,threads,bindings,responsibilities,activity};
}
export type MyDay=Awaited<ReturnType<typeof myDay>>;

export async function chatRequest(db:Store,user:number,thread:unknown) {
  const scope=await owner(db,user,thread);
  const {rows:[row]}=await sql<{content:string}>`SELECT left(m.content,3000) content FROM messages m JOIN threads t ON t.id=m.thread_id
    WHERE t.id=${scope.thread_id} AND ${champThread(user,scope.organization_id)} AND m.role='user'
    ORDER BY m.created_at DESC LIMIT 1`.execute(db);
  if (!row) throw new BrowserPolicyError('No user request in this conversation.');
  return row;
}

function integer(value:unknown,min:number,max:number) {
  if (typeof value!=='number' || !Number.isInteger(value) || value<min || value>max)
    throw new BrowserPolicyError(`Choose a whole number between ${min} and ${max}.`);
  return value;
}
function short(value:unknown,max:number) {
  if (typeof value!=='string' || value.length>max || /[\x00-\x1f]/.test(value)) throw invalid();
  return value.trim();
}

export function prepare(input:Record<string,unknown>,now:number) {
  const plan=comparison(input,integer(input.rate,0,1000000),1,true);
  const {mode,output,cadence,ask}=input;
  const objective=short(input.objective,300);
  if (!objective || (mode!=='research' && mode!=='health') || typeof ask!=='boolean' ||
      (output!=='report' && output!=='podcast' && output!=='xlsx' && output!=='slides') ||
      (cadence!=='once' && cadence!=='weekdays' && cadence!=='daily' && cadence!=='weekly' && cadence!=='event')) throw invalid();
  const zone=short(input.zone,80);
  const start=cadence==='event'?'':short(input.start,16);
  const at=start ? firstInstant(start,zone) : null;
  if (cadence==='event') firstInstant('2026-01-15T12:00',zone);
  else if (!at || at<=now) throw new BrowserPolicyError('Choose a future start.');
  if (cadence==='weekdays' && [0,6].includes(new Date(start+'Z').getUTCDay())) throw new BrowserPolicyError('Choose a weekday to start.');
  const quietStart=short(input.quietStart,5),quietEnd=short(input.quietEnd,5);
  if ((quietStart || quietEnd) && (quietStart===quietEnd || ![quietStart,quietEnd].every(t=>/^([01]\d|2[0-3]):[0-5]\d$/.test(t))))
    throw new BrowserPolicyError('Choose both quiet hours, or leave both blank.');
  const depth=mode==='health'?0:integer(input.depth,0,2);
  if(input.render===true && mode==='research' && depth) throw new BrowserPolicyError('Rendered pages must use listed pages only.');
  const pages=depth ? integer(input.pages,plan.urls.length,10) : plan.urls.length;
  const flex=cadence==='once'||cadence==='event'?0:integer(input.flex,0,120);
  const binding=cadence==='event'?short(input.binding,200):'';
  if (cadence==='event' && !binding) throw new BrowserPolicyError('Select an active connector binding.');
  plan.champ={...(input.specialist?{specialist:asSelection(input.specialist)}:{}),objective,mode,output,ask,zone,depth,pages,
    ...(mode==='research' && plan.urls.some(bonfirePortal)?{bonfire:true}:{}),
    ...(mode==='research' && input.render===true?{render:true}:{}),quietStart,quietEnd,flex,binding,
    bindingRevision:binding?integer(input.bindingRevision,1,2147483647):0,
    connectionGeneration:binding?integer(input.connectionGeneration,1,2147483647):0};
  plan.surface='champ';
  if (mode==='health') plan.term='';
  plan.maxCents=pages*MAX_ATTEMPTS*plan.rate;
  if (integer(input.ceiling,0,30000000)<plan.maxCents)
    throw new BrowserPolicyError('Allow at least '+plan.maxCents+' cents for all attempts or reduce the page limit.');
  return {plan,cadence,zone,start,next:at?new Date(at):null};
}

export async function responsibility(db:Store,user:number,input:Record<string,unknown>) {
  return db.transaction().execute(async tx=>{
    const scope=await owner(tx,user,input.threadId);
    if (input.context!==user+'/'+scope.organization_id) throw invalid();
    const {id,action,requestId}=input;
    const owned=sql`user_id=${user} AND organization_id IS NOT DISTINCT FROM ${scope.organization_id}::integer
      AND thread_id=${scope.thread_id} AND definition->>'surface'='champ'`;
    async function record(target:string,operation:string) {
      await sql`INSERT INTO task_operations(actor,organization_id,operation,target,outcome)
        VALUES (${user},${scope.organization_id},${operation},${target},'allowed')`.execute(tx);
    }
    if (id!==undefined) {
      if (typeof id!=='string' || !uuid.test(id) || !Number.isInteger(input.generation)) throw invalid();
      // Same lock order as checkpoint (run before schedule). An edit fences any outstanding lease.
      await sql`SELECT id FROM task_runs WHERE schedule_id=${id} AND ${owned}
        AND state NOT IN ('completed','failed','cancelled') FOR UPDATE`.execute(tx);
      if (!(await sql`SELECT id FROM task_schedules WHERE id=${id} AND ${owned}
        AND generation=${input.generation} FOR UPDATE`.execute(tx)).rows.length) throw invalid();
      if (action==='delete') {
        await record(id,'champ_delete');
        await sql`DELETE FROM task_runs WHERE schedule_id=${id}`.execute(tx);
        await sql`DELETE FROM task_schedules WHERE id=${id}`.execute(tx);
        return {id};
      }
      if (action==='suspend') {
        await record(id,'champ_suspend');
        await cancelHandoffs(tx,{schedule:id});
        await sql`UPDATE task_runs SET state='cancelled',generation=generation+1,lease_until=NULL,lease_owner=NULL,
          updated_at=now() WHERE schedule_id=${id} AND state NOT IN ('completed','cancelled','failed')`.execute(tx);
        await sql`UPDATE task_schedules SET state='disabled',next_at=NULL,generation=generation+1,updated_at=now()
          WHERE id=${id}`.execute(tx);
        return {id};
      }
    }
    if (action!=='preview' && action!=='save') throw invalid();
    const {plan,cadence,start,zone,next}=prepare(input,Date.now());
    if(plan.champ?.specialist){
      try{await (await import('../agent-registry/directory')).resolveSelection(tx,{user,thread:scope.thread_id,surface:'champ'},plan.champ.specialist);}
      catch{throw new BrowserPolicyError('Analysis unavailable. Refresh or remove the agent or team.');}
    }
    const {config}=await authorize(tx,scope,plan,true);
    const hash=revision(plan);
    if (action==='preview') return {plan,next,cadence};
    if (typeof requestId!=='string' || !uuid.test(requestId)) throw invalid();
    await sql`SELECT pg_advisory_xact_lock(72824,0)`.execute(tx);
    if (!id) {
      const {rows:[prev]}=await sql<{id:string;matches:boolean}>`SELECT id,(${owned} AND revision=${hash}
        AND cadence=${cadence} AND local_start=${start}) matches FROM task_schedules
        WHERE user_id=${user} AND request_id=${requestId}`.execute(tx);
      if (prev) { if (!prev.matches) throw invalid(); return {id:prev.id}; }
    }
    if ((await sql`SELECT 1 FROM task_schedules WHERE user_id=${user} AND state='active'
      AND id IS DISTINCT FROM ${id ?? null}::uuid OFFSET 19 LIMIT 1`.execute(tx)).rows.length)
      throw new BrowserPolicyError('Limit of 20 active schedules. Suspend one first.');
    await checkBudget(tx,scope,config,plan.champ!.pages);
    if (id) {
      await cancelHandoffs(tx,{schedule:id});
      await record(id,input.forget===true?'champ_forget':'champ_edit');
      await sql`DELETE FROM task_runs WHERE schedule_id=${id} AND (${input.forget===true}
        OR state NOT IN ('completed','failed','cancelled'))`.execute(tx);
      if (input.forget===true) await sql`DELETE FROM task_alerts WHERE schedule_id=${id}`.execute(tx);
      await sql`UPDATE task_schedules SET definition=${JSON.stringify(plan)}::jsonb,revision=${hash},cadence=${cadence},
        local_start=${start},zone=${zone},next_at=${next},state='active',generation=generation+1,updated_at=now(),
        consent_at=now(),last_success=NULL,last_digest=NULL,last_attempt_digest=NULL,champ_snapshot='{}' WHERE id=${id}`.execute(tx);
      return {id};
    }
    const key=randomUUID();
    await sql`INSERT INTO task_schedules(id,request_id,user_id,organization_id,thread_id,definition,revision,cadence,local_start,zone,catch_up,next_at)
      VALUES (${key},${requestId},${user},${scope.organization_id},${scope.thread_id},${JSON.stringify(plan)}::jsonb,${hash},${cadence},${start},${zone},true,${next})`.execute(tx);
    await record(key,'champ_create');
    return {id:key};
  });
}

export async function getReport(db:Store,user:number,id:string,audio=false) {
  if (!uuid.test(id)) throw invalid();
  const org=await activeOrganization(db,user);
  const {rows:[row]}=await sql<Run & {change:string;coverage:string;audio:Buffer|null;audio_state:string|null;expires_at:string}>`
    SELECT r.*,c.change,c.coverage,c.expires_at,c.audio_state,${audio?sql`c.audio`:sql`NULL`} AS audio
    FROM task_runs r JOIN champ_reports c ON c.run_id=r.id WHERE r.id=${id} AND r.user_id=${user}
      AND r.organization_id IS NOT DISTINCT FROM ${org}::integer AND c.expires_at>now() AND r.state='completed'`.execute(db);
  if (!row?.definition.champ || row.revision!==revision(row.definition)) throw invalid();
  await authorize(db,row,row.definition,true);
  const {rows:sources}=await sql<Source>`SELECT observed_at AS at,evidence FROM task_run_results
    WHERE run_id=${id} AND observed_at>now()-interval '24 hours' ORDER BY step`.execute(db);
  if (!sources.length || sources.length!==row.next_step) throw invalid();
  const analysis=row.definition.champ.specialist?(await sql<{state:string;result:string|null}>
    `SELECT state,result FROM agent_champ_analysis WHERE run_id=${id}`.execute(db)).rows[0]:undefined;
  return {analysis,id,brief:row.definition.champ,term:row.definition.term,created:row.created_at,expires:row.expires_at,
    change:row.change,coverage:row.coverage,audioState:row.audio_state,audio:row.audio,sources};
}
export type Report=Awaited<ReturnType<typeof getReport>>;
