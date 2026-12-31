import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db/db-types';
import { activeOrganization } from '../active-membership';
import { adminScope } from '../task-runs/operations';
import { browserSettings, threadRestriction } from './access';
import { reserveStart } from './admission';
import { profileWorker } from './client';
import { BrowserPolicyError, coerceAllowlist, permittedOrigin } from './routing';
import { publicWebPolicy, settings, type Settings } from './settings';

type Store=Kysely<DB>;
type Profile={id:string;user_id:number;organization_id:number|null;origin:string;expires_at:string;consent_at:string|null};
type PrivateProfile=Profile & {encrypted:string|null};
type Worker=typeof profileWorker;
const invalid=()=>new BrowserPolicyError('Cloud sign-in unavailable, expired or no longer permitted.');
const uuid=(value:unknown):value is string=>typeof value==='string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(value);
const active=sql`state NOT IN ('expired','terminated','completed','error') AND expires_at>clock_timestamp()`;

function siteAllowed(config:Settings,origin:string) {
  try {
    const site=new URL(origin);
    return config.profilesEnabled && config.cloudEnabled && site.origin===origin && !site.port &&
      site.protocol==='https:' && coerceAllowlist(config.profileHosts).some(h=>h.toLowerCase()===site.hostname) &&
      permittedOrigin(origin,coerceAllowlist(config.allowlist))===origin;
  } catch { return false; }
}

async function access(db:Store,user:number,thread:unknown) {
  if (typeof thread!=='string' || !thread) throw invalid();
  const org=await activeOrganization(db,user);
  const {start,next,revision}=await browserSettings(db);
  if (!start?.isEnabled || !next?.isEnabled ||
      await threadRestriction(db,user,org,thread,true,start.config)) throw invalid();
  const config=settings(start.config);
  if (!config.profilesEnabled || !config.cloudEnabled) throw invalid();
  if (org!==null && !await db.selectFrom('organizations').select('id').where('id','=',org)
    .where('status','=','active').executeTakeFirst()) throw invalid();
  return {org,config,revision};
}

// Recheck even for existing streams. A profile binding survives revocation
// on the session row but no longer resolves to authority.
export async function liveProfile(db:Store,user:number,org:number|null,session:string) {
  const {rows:[row]}=await sql<Profile & {thread_id:string}>`
    SELECT p.id,p.origin,p.consent_at,p.expires_at,s.thread_id FROM browser_profiles p
    JOIN browser_sessions s ON s.profile_id=p.id AND s.user_id=p.user_id
      AND s.organization_id IS NOT DISTINCT FROM p.organization_id
    WHERE p.user_id=${user} AND p.organization_id IS NOT DISTINCT FROM ${org}
      AND s.id=${session} AND s.provider='cloud' AND s.state NOT IN ('expired','terminated','completed','error')
      AND least(p.expires_at,s.expires_at)>clock_timestamp()`.execute(db);
  if (!row) throw invalid();
  const current=await access(db,user,row.thread_id);
  if (org!==current.org || !siteAllowed(current.config,row.origin)) throw invalid();
  return row;
}

export async function profileList(db:Store,user:number,thread:unknown) {
  const org=await activeOrganization(db,user);
  const {rows}=await sql<Profile>`SELECT id,origin,expires_at,consent_at FROM browser_profiles
    WHERE user_id=${user} AND organization_id IS NOT DISTINCT FROM ${org}
      AND expires_at>clock_timestamp() ORDER BY origin`.execute(db);
  let config:Settings|undefined;
  try { config=(await access(db,user,thread)).config; }
  catch (e) { if (!(e instanceof BrowserPolicyError)) throw e; }
  const sites=config ? coerceAllowlist(config.profileHosts).map(host=>'https://'+host.toLowerCase())
    .filter(origin=>siteAllowed(config!,origin)) : [];
  return {sites,hours:config?.profileHours,profiles:rows.map(r=>({
    id:r.id,origin:r.origin,until:r.expires_at,saved:!!r.consent_at,
  }))};
}

async function record(db:Store,actor:number,org:number|null,action:string,id:string,origin:string) {
  await sql`INSERT INTO browser_audit(user_id,organization_id,provider,action,outcome,session_id,origin)
    VALUES (${actor},${org},'cloud',${action},'ok',${id},${origin})`.execute(db);
}

export async function openProfile(db:Store,user:number,input:Record<string,unknown>,worker:Worker=profileWorker) {
  const {threadId,origin,action,id}=input;
  if (input.consent!==true || typeof threadId!=='string' || typeof origin!=='string' ||
      !(action==='start' || (action==='open' && uuid(id)))) throw invalid();
  if (!await worker.ready()) throw new BrowserPolicyError('Cloud sign-in is unavailable. Check worker settings.');
  const sessionId=randomUUID();
  const {row,ttlMs}=await db.transaction().execute(async tx=>{
    await sql`SELECT pg_advisory_xact_lock(72823,1)`.execute(tx);
    const {org,config,revision}=await access(tx,user,threadId);
    if (!siteAllowed(config,origin)) throw invalid();
    const ttlMs=config.sessionTtlMinutes*60000;
    const owner=sql`user_id=${user} AND organization_id IS NOT DISTINCT FROM ${org} AND origin=${origin}`;
    await sql`DELETE FROM browser_profiles WHERE ${owner} AND expires_at<=now()`.execute(tx);
    let row:PrivateProfile;
    if (action==='start') {
      if (input.hours!==config.profileHours) throw invalid();
      const created=await sql<PrivateProfile>`INSERT INTO browser_profiles(id,user_id,organization_id,origin,expires_at)
        VALUES (${randomUUID()},${user},${org},${origin},date_trunc('milliseconds',now())+${config.profileHours}*interval '1 hour')
        ON CONFLICT DO NOTHING RETURNING *`.execute(tx);
      if (!created.rows.length) throw new BrowserPolicyError('Clear the existing sign-in for this site first.');
      row=created.rows[0];
    } else {
      const saved=await sql<PrivateProfile>`SELECT * FROM browser_profiles WHERE id=${id} AND ${owner}
        AND encrypted IS NOT NULL AND expires_at>clock_timestamp() FOR UPDATE`.execute(tx);
      if (!saved.rows.length) throw invalid();
      row=saved.rows[0];
    }
    await reserveStart(tx,user,org,'cloud',revision);
    await sql`INSERT INTO browser_sessions(id,user_id,organization_id,thread_id,provider,state,profile_id,
      allowlist_json,current_url,route_reason,expires_at)
      VALUES (${sessionId},${user},${org},${threadId},'cloud','created',${row.id},
        ${JSON.stringify(coerceAllowlist(config.allowlist))},${origin},'Private cloud sign-in',
        least(${row.expires_at}::timestamptz,now()+${ttlMs}*interval '1 millisecond'))`.execute(tx);
    return {row,ttlMs};
  });
  try {
    const binding={id:row.id,user,org:row.organization_id,origin,until:new Date(row.expires_at).getTime()};
    const result=await worker.open(sessionId,ttlMs,binding,row.encrypted);
    await db.transaction().execute(async tx=>{
      await liveProfile(tx,user,row.organization_id,sessionId);
      const updated=await sql`UPDATE browser_sessions SET worker_session_id=${result.workerSessionId},
        state='takeover',pending_checkpoint='takeover' WHERE id=${sessionId} AND state='created'
        AND expires_at>now() RETURNING id`.execute(tx);
      if (!updated.rows.length) throw invalid();
      await record(tx,user,row.organization_id,action==='start'?'profile_start':'profile_open',sessionId,origin);
    });
    return {sessionId};
  } catch {
    await worker.terminate(sessionId).catch(()=>{});
    await sql`UPDATE browser_sessions SET state='terminated',terminated_at=now() WHERE id=${sessionId}`.execute(db);
    if (action==='start') await sql`DELETE FROM browser_profiles WHERE id=${row.id} AND encrypted IS NULL`.execute(db);
    throw new BrowserPolicyError('Could not open this private site. Check worker settings or clear the saved sign-in and start again.');
  }
}

export async function remember(db:Store,user:number,input:Record<string,unknown>,worker:Worker=profileWorker) {
  const {sessionId,epoch}=input;
  if (!uuid(sessionId) || typeof epoch!=='number' || !Number.isSafeInteger(epoch) || input.consent!==true) throw invalid();
  const org=await activeOrganization(db,user);
  const p=await liveProfile(db,user,org,sessionId);
  if (p.consent_at || p.origin!==input.origin || new Date(p.expires_at).getTime()!==input.until) throw invalid();
  const {encrypted}=await worker.remember(sessionId,epoch).catch(()=>{
    throw new BrowserPolicyError('No eligible persistent sign-in found. Finish signing in during private takeover.');
  });
  if (typeof encrypted!=='string' || encrypted.length>180000 || !/^[a-zA-Z0-9+/]{40,}={0,2}$/.test(encrypted)) throw invalid();
  await db.transaction().execute(async tx=>{
    await liveProfile(tx,user,org,sessionId);
    const result=await sql`UPDATE browser_profiles SET encrypted=${encrypted},consent_at=now()
      WHERE id=${p.id} AND encrypted IS NULL AND expires_at>clock_timestamp() AND EXISTS
      (SELECT 1 FROM browser_sessions WHERE id=${sessionId} AND profile_id=${p.id} AND state='takeover' AND ${active})
      RETURNING id`.execute(tx);
    if (!result.rows.length) throw invalid();
    await record(tx,user,org,'profile_remember',sessionId,p.origin);
  });
}

export async function adminProfiles(db:Store,actor:number) {
  const scope=await adminScope(db,actor);
  return scope ? (await sql<Profile>`SELECT id,user_id,organization_id,origin,expires_at,consent_at
    FROM browser_profiles WHERE ${scope} AND expires_at>now() ORDER BY origin,user_id`.execute(db)).rows : [];
}

async function invalidate(tx:Store,ids:string[]) {
  if (!ids.length) return [];
  return (await sql<{id:string}>`UPDATE browser_sessions SET state='terminated',terminated_at=now(),
    updated_at=now(),current_url=NULL,page_title=NULL,pending_checkpoint=NULL,last_aria_json=NULL
    WHERE profile_id=ANY(${ids}::uuid[]) AND state NOT IN ('expired','terminated','completed','error')
    RETURNING id`.execute(tx)).rows.map(r=>r.id);
}

export async function closeProfiles(ids:string[],worker:Worker=profileWorker) {
  const results=await Promise.allSettled(ids.map(id=>worker.terminate(id)));
  return results.every(r=>r.status==='fulfilled');
}

export async function clearProfile(db:Store,user:number,id:unknown,admin=false,worker:Worker=profileWorker) {
  if (!uuid(id)) throw invalid();
  const sessions=await db.transaction().execute(async tx=>{
    const scope=admin ? await adminScope(tx,user) :
      sql`user_id=${user} AND organization_id IS NOT DISTINCT FROM ${await activeOrganization(tx,user)}`;
    if (!scope) throw invalid();
    const {rows:[p]}=await sql<Profile>`DELETE FROM browser_profiles WHERE id=${id} AND ${scope}
      RETURNING id,organization_id,origin`.execute(tx);
    if (!p) throw invalid();
    const ids=await invalidate(tx,[p.id]);
    await record(tx,user,p.organization_id,admin?'profile_admin_clear':'profile_clear',id,p.origin);
    return ids;
  });
  if (!await closeProfiles(sessions,worker)) throw new BrowserPolicyError('Sign-in cleared. Worker shutdown unconfirmed.');
}

// The generic tool editor can also turn off a browser tool or reset its hosts.
// Fence new session creation and delete affected profiles in that same write.
export async function editBrowserPolicy<T>(db:Store,write:(tx:Store)=>Promise<T>,worker:Worker=profileWorker) {
  const {result,ids}=await db.transaction().execute(async tx=>{
    await sql`SELECT pg_advisory_xact_lock(72823,1)`.execute(tx);
    const result=await write(tx);
    const {start,next}=await browserSettings(tx);
    const ids=await pruneProfiles(tx,settings(start?.config ?? {}),!!(start?.isEnabled && next?.isEnabled));
    return {result,ids};
  });
  if (!await closeProfiles(ids,worker)) throw new BrowserPolicyError('Policy saved and access revoked. Worker shutdown unconfirmed.');
  return result;
}

// Run inside the policy transaction. Close the actual contexts after commit.
export async function pruneProfiles(tx:Store,config:Settings,enabled:boolean) {
  const {rows}=await sql<Profile & {too_long:boolean}>`SELECT id,origin,
    expires_at>created_at+${config.profileHours}*interval '1 hour' AS too_long FROM browser_profiles FOR UPDATE`.execute(tx);
  const ids=rows.filter(p=>!enabled || p.too_long || !siteAllowed(config,p.origin)).map(p=>p.id);
  if (ids.length) await sql`DELETE FROM browser_profiles WHERE id=ANY(${ids}::uuid[])`.execute(tx);
  // Public Cloud contexts keep their original network policy until closed.
  const stale=await sql<{id:string}>`UPDATE browser_sessions SET state='terminated',terminated_at=now(),
    updated_at=now(),current_url=NULL,page_title=NULL,pending_checkpoint=NULL,last_aria_json=NULL
    WHERE provider='cloud' AND profile_id IS NULL AND allowlist_json LIKE '{%'
      AND state NOT IN ('expired','terminated','completed','error')
      AND (NOT ${enabled && config.cloudEnabled} OR allowlist_json IS DISTINCT FROM ${JSON.stringify(publicWebPolicy(config))})
    RETURNING id`.execute(tx);
  return [...stale.rows.map(r=>r.id), ...await invalidate(tx,ids)];
}
