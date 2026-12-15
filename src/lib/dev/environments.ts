import { describe } from './review';
import { runner } from './runner-config';
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db/db-types';
import { SiteError } from '../site-hosting/policy';
import { devAccess, review } from './service';
import { syntaxLanguage } from './languages';

type Store=Kysely<DB>;
type Input=Record<string,unknown>;
type Actor={user_id:number;organization_id:number|null};
type Session=Actor & {
  id:string;context:string;confirmation:string|null;state:'pairing'|'confirming'|'ready'|'queued'|'running';
  expires_at:string;job:string|null;online:boolean;result:string|null;late:boolean;
};
const invalid=()=>new SiteError('Session unavailable or changed. Refresh Dev and check permissions.',403);
const secret=()=>randomBytes(32).toString('hex');
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const allowed=(value:unknown)=>value==='passed'||value==='issues'||value==='unavailable';
const fields=(body:Input,keys:string[])=>{
  if (Object.keys(body).some(k=>!keys.includes(k))) throw invalid();
};

async function audit(db:Store,actor:Actor,id:string,operation:string,outcome='allowed') {
  await sql`INSERT INTO task_operations(actor,organization_id,target,operation,outcome)
    VALUES (${actor.user_id},${actor.organization_id},${id},${'dev_'+operation},${outcome})`.execute(db);
}

async function locked(tx:Store,where:ReturnType<typeof sql>) {
  const {rows:[row]}=await sql<Session>`SELECT *,seen_at>clock_timestamp()-interval '15 seconds' AS online,
    deadline<=clock_timestamp() AS late FROM dev_desktop_sessions WHERE ${where}
    AND expires_at>clock_timestamp() FOR UPDATE`.execute(tx);
  if (row?.late && row.job) {
    await finish(tx,row,'expired');
    row.state='ready';row.result='expired';row.job=null;
  }
  return row;
}

async function finish(db:Store,row:Session,status:string) {
  await sql`UPDATE dev_desktop_sessions SET state='ready',job=NULL,deadline=NULL,result=${status} WHERE id=${row.id}`.execute(db);
  await audit(db,row,row.job!,'desktop_check',status);
}

function publicSession(row:Session) {
  return {id:row.id,state:row.state,expires:row.expires_at,online:!!row.online,result:row.result};
}

export async function environments(db:Store,user:number) {
  const scope=await devAccess(db,user);
  const row=scope.desktop?await db.transaction().execute(tx=>locked(tx,sql`user_id=${user} AND context=${scope.context}`)):null;
  return {context:scope.context,changes:scope.changes,desktop:scope.desktop,cloud:scope.sandbox && !!runner(),
    session:row?publicSession(row):null};
}
export type Environments=Awaited<ReturnType<typeof environments>>;

export async function desktopControl(db:Store,user:number,body:Input) {
  const {action,id,confirmation}=body;
  fields(body,['context','action','id','confirmation']);
  return db.transaction().execute(async tx=>{
    const scope=await devAccess(tx,user);
    if (!scope.desktop || scope.context!==body.context) throw invalid();
    const actor={user_id:user,organization_id:scope.org};
    await sql`SELECT pg_advisory_xact_lock(72828,${user})`.execute(tx);
    const row=await locked(tx,sql`user_id=${user}`);
    if (action==='start') {
      if (row && row.context===scope.context) throw invalid();
      const code=secret(),key=randomUUID();
      await sql`DELETE FROM dev_desktop_sessions WHERE user_id=${user}`.execute(tx);
      await sql`INSERT INTO dev_desktop_sessions(id,user_id,organization_id,context,credential,state,expires_at)
        VALUES (${key},${user},${scope.org},${scope.context},${digest(code)},'pairing',now()+interval '3 minutes')`.execute(tx);
      await audit(tx,actor,key,'desktop_start');
      return {code};
    }
    if (!row || row.id!==id || row.context!==scope.context) throw invalid();
    if (action==='disconnect') {
      await sql`DELETE FROM dev_desktop_sessions WHERE id=${id}`.execute(tx);
      await audit(tx,row,id,'desktop_disconnect');
    } else if (action==='confirm' && row.state==='confirming') {
      if (typeof confirmation!=='string' || !/^\d{6}$/.test(confirmation) ||
          row.confirmation!==digest(id+confirmation)) throw invalid();
      await sql`UPDATE dev_desktop_sessions SET state='ready',confirmation=NULL,expires_at=now()+interval '30 minutes'
        WHERE id=${id}`.execute(tx);
      await audit(tx,row,id,'desktop_confirm');
    } else if (action==='request' && row.state==='ready' && row.online) {
      const job=randomUUID();
      await sql`UPDATE dev_desktop_sessions SET state='queued',job=${job},deadline=least(expires_at,now()+interval '2 minutes'),
        result=NULL WHERE id=${id}`.execute(tx);
      await audit(tx,row,job,'desktop_request');
    } else throw invalid();
    return {ok:true};
  });
}

// No remote command, filename, directory or source transport in this protocol.
export async function agentControl(db:Store,token:string,body:Input) {
  if (!/^[a-f0-9]{64}$/.test(token)) throw invalid();
  fields(body,['action','job','status']);
  return db.transaction().execute(async tx=>{
    const row=await locked(tx,sql`credential=${digest(token)}`);
    if (!row) throw invalid();
    const {action,job,status}=body;
    if (action==='close' && row.state!=='pairing') {
      await sql`DELETE FROM dev_desktop_sessions WHERE id=${row.id}`.execute(tx);
      await audit(tx,row,row.id,'desktop_close');
      return {ok:true};
    }
    const scope=await devAccess(tx,row.user_id);
    if (!scope.desktop || scope.context!==row.context || scope.org!==row.organization_id) throw invalid();
    if (row.state==='pairing') {
      if (action!=='pair') throw invalid();
      const grant=secret(),confirmation=String(randomInt(1000000)).padStart(6,'0');
      await sql`UPDATE dev_desktop_sessions SET state='confirming',credential=${digest(grant)},
        confirmation=${digest(row.id+confirmation)},seen_at=now() WHERE id=${row.id}`.execute(tx);
      return {token:grant,confirmation};
    }
    if (action==='poll') {
      await sql`UPDATE dev_desktop_sessions SET seen_at=now() WHERE id=${row.id}`.execute(tx);
      return {job:row.state==='queued'?row.job:null};
    }
    if (!row.job || row.job!==job) throw invalid();
    if (action==='claim' && row.state==='queued') {
      await sql`UPDATE dev_desktop_sessions SET state='running',seen_at=now() WHERE id=${row.id}`.execute(tx);
      return {ok:true,changes:scope.changes};
    } else if (action==='authorize' && row.state==='running' && scope.changes) {
      return {ok:true};
    } else if (action==='finish' && ((row.state==='running' && (allowed(status) ||
        (scope.changes && typeof status==='string' && ['applied','declined','built','tested','failed','stale'].includes(status)))) ||
        (row.state==='queued' && status==='declined'))) {
      await finish(tx,row,String(status));
    } else throw invalid();
    return {ok:true};
  });
}

export async function cloudCheck(db:Store,user:number,input:Input) {
  fields(input,['action','context','site','repo','page','pr','head','base','targetTip','path','approved','draft','operation']);
  const remote=runner();
  const scope=await devAccess(db,user);
  const language=typeof input.path==='string'?syntaxLanguage(input.path):undefined;
  if (!scope.sandbox || !remote || input.context!==scope.context || !language || input.action!=='cloud'
    || input.approved!==true || typeof input.head!=='string' || (input.site===undefined)===(input.repo===undefined)) throw invalid();
  const operation=input.operation ?? 'syntax';
  const draft=input.draft;
  if ((operation!=='syntax' && (!scope.changes || language!=='py' || (operation!=='build' && operation!=='test'))) ||
      (draft!==undefined && (!scope.changes || typeof draft!=='string' || !draft || Buffer.byteLength(draft)>131072 ||
        draft.includes('\0') || Buffer.from(draft).toString()!==draft))) throw invalid();
  const id=randomUUID(),actor={user_id:user,organization_id:scope.org};
  const {rows}=await sql`INSERT INTO dev_cloud_leases(user_id,id,expires_at)
    VALUES (${user},${id},clock_timestamp()+interval '90 seconds')
    ON CONFLICT(user_id) DO UPDATE SET id=excluded.id,expires_at=excluded.expires_at
      WHERE dev_cloud_leases.expires_at<clock_timestamp() RETURNING id`.execute(db);
  if (!rows.length) throw new SiteError('A cloud check is already in progress.',409);
  let outcome='unavailable';
  try {
    // Reauthorize the pinned original even for an explicitly submitted browser draft.
    const file=await review(db,user,{...input,action:'file'});
    if (!('current' in file) || file.current===null || file.redacted ||
        Buffer.byteLength(file.current)>131072) throw invalid();
    if (typeof draft==='string' && describe({...file,current:draft}).redacted) throw invalid();
    await audit(db,actor,id,'cloud_request_'+operation);
    const options={redirect:'error',cache:'no-store',signal:AbortSignal.timeout(14000)} as const;
    const challenge=secret();
    const bootResponse=await fetch(remote.origin+'/v1/boot',{...options,headers:{'X-Dev-Challenge':challenge}});
    if (!bootResponse.ok) throw new SiteError('Runner unavailable. No file sent.',503);
    const {boot,proof,pythonJobs}=await bootResponse.json();
    if (typeof boot!=='string' || !/^[a-f0-9]{48}$/.test(boot) ||
        typeof proof!=='string' || !/^[a-f0-9]{64}$/.test(proof) ||
        !timingSafeEqual(Buffer.from(proof,'hex'),createHmac('sha256',remote.key).update('dev-boot/'+challenge+'/'+boot).digest()))
      throw new SiteError('Runner identity check failed. No file sent.',503);
    if (operation!=='syntax' && pythonJobs!==true) throw new SiteError('Runner has Python jobs disabled. No file sent.',503);
    if ((await devAccess(db,user)).context!==scope.context || !(await sql`SELECT 1 FROM dev_cloud_leases
      WHERE user_id=${user} AND id=${id} AND expires_at>clock_timestamp()`.execute(db)).rows.length) throw invalid();
    const payload=JSON.stringify({boot,id,until:Math.floor(Date.now()/1000)+20,language,source:draft ?? file.current,...(operation==='syntax'?{}:{operation})});
    const response=await fetch(remote.origin+'/v1/check',{...options,method:'POST',body:payload,headers:{
      'Content-Type':'application/json','X-Dev-Signature':createHmac('sha256',remote.key).update(payload).digest('hex'),
    }});
    if (!response.ok) throw new SiteError('Sandbox declined this check.',503);
    const reply=await response.json();
    if (reply.id!==id || !allowed(reply.status) || (await devAccess(db,user)).context!==scope.context) throw invalid();
    outcome=reply.status;
    return {id,status:outcome};
  } finally {
    await sql`DELETE FROM dev_cloud_leases WHERE user_id=${user} AND id=${id}`.execute(db);
    await audit(db,actor,id,'cloud_'+operation,outcome);
  }
}
