import { createHash } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { DB } from './db/db-types';
import { activeOrganization } from './active-membership';
import { defaults, needsGrace, validPolicy, type Policy, type SavedPolicy, type Impact,
  type Workspace, type Audit, type Expiring, type PersonalView } from './retention-policy';

type Store = Kysely<DB>;
export class RetentionError extends Error {
  constructor(message:string, readonly status=400) { super(message); }
}

// Scope 0 is a separate platform-only policy for historical chats without an
// organization. Never attach those chats to a user's current organization.
export async function migrateChatRetention(db: Store) {
  // Leave any previous per-user opt-ins dormant. They cannot activate a policy.
  await sql`CREATE TABLE IF NOT EXISTS chat_retention_policies (
    scope integer PRIMARY KEY, organization_id integer REFERENCES organizations(id) ON DELETE CASCADE,
    CHECK ((scope=0 AND organization_id IS NULL) OR
      (scope>0 AND organization_id IS NOT NULL AND scope=organization_id)),
    rules jsonb NOT NULL, revision integer NOT NULL DEFAULT 1,
    grace_until timestamptz, next_check timestamptz
  );
  CREATE TABLE IF NOT EXISTS chat_retention_audit (
    id bigserial PRIMARY KEY, scope integer NOT NULL, created timestamptz NOT NULL DEFAULT now(),
    event text NOT NULL, actor text, deleted integer NOT NULL DEFAULT 0, details text NOT NULL
  );
  CREATE INDEX IF NOT EXISTS chat_retention_history ON chat_retention_audit(scope,id DESC);
  CREATE INDEX IF NOT EXISTS chat_retention_threads ON threads(organization_id,updated_at);
  `.execute(db);
}

export async function record(db:Store, scope:number, event:string, details:string, deleted=0, actor:string|null=null) {
  await sql`INSERT INTO chat_retention_audit(scope,event,actor,deleted,details)
    VALUES(${scope},${event},${actor},${deleted},${details})`.execute(db);
}

export async function policyFor(db:Store, scope:number):Promise<SavedPolicy> {
  const result = await sql<{rules:Policy;revision:number;graceUntil:string|null}>`
    SELECT rules,revision,grace_until AS "graceUntil" FROM chat_retention_policies WHERE scope=${scope}`.execute(db);
  const row=result.rows[0];
  if (!row) return {...defaults,revision:0,graceUntil:null};
  if (!validPolicy(row.rules)) throw new RetentionError('Invalid saved retention policy.',500);
  return {...row.rules,revision:row.revision,graceUntil:row.graceUntil};
}

// One projection powers preview, in-app notices and the final locked recheck.
// A chat with several category links is counted only once. Activity can arrive
// without a title change or update to threads.updated_at.
export function candidates(scope:number, p:Policy, user?:number, ids?:string[]) {
  return sql`SELECT t.id,t.user_id,u.email,t.title,k.categorized,t.is_pinned IS DISTINCT FROM 0 AS pinned,
    greatest(t.created_at,t.updated_at,
      (SELECT max(m.created_at) FROM messages m WHERE m.thread_id=t.id),
      (SELECT max(f.uploaded_at) FROM thread_uploads f WHERE f.thread_id=t.id),
      (SELECT max(o.created_at) FROM thread_outputs o WHERE o.thread_id=t.id),
      (SELECT max(r.updated_at) FROM task_runs r WHERE r.thread_id=t.id),
      (SELECT max(b.updated_at) FROM browser_sessions b WHERE b.thread_id=t.id),
      (SELECT max(a.updated_at) FROM task_plans a WHERE a.thread_id=t.id),
      (SELECT max(s.updated_at) FROM task_schedules s WHERE s.thread_id=t.id)
    ) + interval '24 hours' * (CASE WHEN k.categorized THEN ${p.categorizedDays}::int
        ELSE ${p.uncategorizedDays}::int END) AS expires,
    (t.thread_kind<>'owned' OR ((NOT k.categorized OR ${p.protectPinned}) AND t.is_pinned IS DISTINCT FROM 0)
      OR t.created_at IS NULL OR t.updated_at IS NULL
      OR EXISTS (SELECT 1 FROM thread_categories tc JOIN categories c ON c.id=tc.category_id
        WHERE tc.thread_id=t.id AND c.organization_id IS DISTINCT FROM t.organization_id)
      OR EXISTS (SELECT 1 FROM thread_shares s WHERE s.thread_id=t.id AND s.revoked_at IS NULL
        AND (s.expires_at IS NULL OR s.expires_at>now()))
      OR EXISTS (SELECT 1 FROM thread_user_shares d WHERE d.source_thread_id=t.id)
      OR EXISTS (SELECT 1 FROM task_plans a WHERE a.thread_id=t.id AND a.status IN ('active','paused'))
      OR EXISTS (SELECT 1 FROM task_schedules s WHERE s.thread_id=t.id AND s.state IN ('active','blocked'))
      OR EXISTS (SELECT 1 FROM task_runs r WHERE r.thread_id=t.id AND r.state NOT IN ('cancelled','completed','failed'))
      OR EXISTS (SELECT 1 FROM browser_sessions b WHERE b.thread_id=t.id
        AND b.terminated_at IS NULL AND (b.expires_at IS NULL OR b.expires_at>now())
        AND b.state NOT IN ('completed','terminated','expired','error'))) AS protected
    FROM threads t JOIN users u ON t.user_id=u.id
    CROSS JOIN LATERAL (SELECT EXISTS (
      SELECT 1 FROM thread_categories tc WHERE tc.thread_id=t.id) AS categorized) k
    WHERE ${scope===0 ? sql`t.organization_id IS NULL` : sql`t.organization_id=${scope}
      AND EXISTS (SELECT 1 FROM organizations o WHERE o.id=t.organization_id AND o.status='active')
      AND (u.role='super_admin' OR EXISTS (SELECT 1 FROM organization_memberships m
        WHERE m.organization_id=t.organization_id AND m.user_id=u.id AND m.status='active'))`}
    ${user===undefined ? sql`` : sql`AND t.user_id=${user}`}
    ${ids ? sql`AND t.id IN (${sql.join(ids)})` : sql``}`;
}

export async function adminScopes(db:Store,user:number) {
  const result=await sql<Workspace>`SELECT o.id,o.name FROM organizations o JOIN users u ON u.id=${user}
    WHERE o.status='active' AND (u.role='super_admin' OR EXISTS (
      SELECT 1 FROM organization_memberships m WHERE m.user_id=u.id AND m.organization_id=o.id
        AND m.role='org_admin' AND m.status='active'))
    UNION ALL SELECT 0,'Unassigned chats (platform)' FROM users WHERE id=${user} AND role='super_admin'
    ORDER BY id DESC`.execute(db);
  return result.rows;
}

export async function adminView(db:Store,user:number,requested?:number) {
  const workspaces=await adminScopes(db,user);
  const active=await activeOrganization(db,user);
  const scope=requested ?? workspaces.find(w=>w.id===active)?.id ?? workspaces[0]?.id;
  if (!workspaces.some(w=>w.id===scope)) throw new RetentionError('Organization administrator access required.',403);
  const policy=await policyFor(db,scope);
  const audit=await sql<Audit>`SELECT event,actor,created,deleted,details FROM chat_retention_audit
    WHERE scope=${scope} ORDER BY id DESC LIMIT 30`.execute(db);
  return {workspaces,scope,policy,audit:audit.rows,
    cleanupEnabled:scope>0 && process.env.CHAT_RETENTION_CLEANUP_ENABLED==='true'};
}

export async function reviewPolicy(db:Store,user:number,body:Record<string,unknown>) {
  const {scope,policy,revision,action}=body;
  if (typeof scope!=='number' || !Number.isSafeInteger(scope) || !validPolicy(policy) ||
      (action!=='preview' && action!=='save')) throw new RetentionError('Check the policy fields and enter whole days from 1 to 365.');
  return db.transaction().execute(async tx=>{
    if (!(await adminScopes(tx,user)).some(w=>w.id===scope)) throw new RetentionError('Access denied.',403);
    // Serialize first-time activation as well as subsequent edits.
    await sql`SELECT pg_advisory_xact_lock(178034,${scope}::int)`.execute(tx);
    await sql`SELECT scope FROM chat_retention_policies WHERE scope=${scope} FOR UPDATE`.execute(tx);
    const old=await policyFor(tx,scope);
    if (old.revision!==revision) throw new RetentionError('Policy changed. Reload and preview again.',409);
    const counts=(await sql<Impact>`SELECT
      count(*) FILTER (WHERE NOT protected AND expires<now() AND NOT categorized)::int AS uncategorized,
      count(*) FILTER (WHERE NOT protected AND expires<=now() AND categorized)::int AS categorized,
      count(*) FILTER (WHERE protected)::int AS protected
      FROM (${candidates(scope,policy)}) c`.execute(tx)).rows[0];
    const grace=needsGrace(old,policy);
    const token=createHash('sha256').update(JSON.stringify([user,scope,revision,policy,counts])).digest('hex');
    if (action==='preview') return {counts,grace,token};
    if (token!==body.token) throw new RetentionError('The preview changed. Preview the policy again.',409);
    const until=!policy.enabled ? sql`NULL::timestamptz` : grace ?
      sql`now() + interval '168 hours'` : sql`${old.graceUntil}::timestamptz`;
    await sql`INSERT INTO chat_retention_policies(scope,organization_id,rules,grace_until,next_check)
      VALUES(${scope},${scope||null},${JSON.stringify(policy)}::jsonb,${until},
        ${policy.enabled ? sql`greatest(now(),${until})` : sql`NULL`})
      ON CONFLICT(scope) DO UPDATE SET rules=excluded.rules,grace_until=excluded.grace_until,
        next_check=excluded.next_check,revision=chat_retention_policies.revision+1`.execute(tx);
    const actor=await tx.selectFrom('users').select('email').where('id','=',user).executeTakeFirstOrThrow();
    await record(tx,scope,policy.enabled?'Policy enabled or updated':'Policy disabled',
      `Manual after ${policy.uncategorizedDays} days · categorized after ${policy.categorizedDays} days · pins ${policy.protectPinned?'protected':'included'} · warnings ${policy.notify?policy.warningDays+' days':'off'}${grace?' · 7-day grace period':''}`,0,actor.email);
    return {saved:true};
  });
}

export async function personalView(db:Store,user:number,unassigned:boolean,offset:number,automatic=false):Promise<PersonalView> {
  const active=await activeOrganization(db,user);
  const scope=unassigned ? 0 : active ?? 0;
  const policy=await policyFor(db,scope);
  const name=scope===0?'Unassigned chats':(await db.selectFrom('organizations').select('name')
    .where('id','=',scope).executeTakeFirst())?.name || 'Workspace';
  const rows=automatic && !policy.enabled ? [] : (await sql<Expiring>`SELECT id,title,categorized,
    CASE WHEN categorized THEN greatest(expires,${policy.graceUntil}::timestamptz) ELSE expires END AS due
    FROM (${candidates(scope,policy,user)}) c
    WHERE NOT protected AND ${automatic ? sql`categorized` : sql`NOT categorized AND expires<now()`}
    ORDER BY due,id LIMIT 51 OFFSET ${offset}`.execute(db)).rows;
  const canManage=(await adminScopes(db,user)).some(w=>w.id===scope);
  return {scope,policy,name,canManage,
    earlyCleanup:scope>0 && process.env.CHAT_RETENTION_CLEANUP_ENABLED==='true' &&
      process.env.CHAT_RETENTION_EARLY_CLEANUP_ENABLED==='true',
    chats:rows.slice(0,50),hasMore:rows.length>50,canViewUnassigned:active!==null};
}

export async function retentionWarnings(db:Store,user:number) {
  const active=await activeOrganization(db,user);
  let count=0;
  let unassigned=false;
  for (const scope of active===null?[0]:[active,0]) {
    const p=await policyFor(db,scope);
    if (!p.enabled || !p.notify) continue;
    const result=await sql<{n:number}>`SELECT count(*)::int AS n FROM (${candidates(scope,p,user)}) c
      WHERE categorized AND NOT protected AND greatest(expires,${p.graceUntil}::timestamptz)
        <=now()+interval '24 hours' * ${p.warningDays}::int`.execute(db);
    if (scope===0 && active!==null && !count && result.rows[0].n>0) unassigned=true;
    count+=result.rows[0].n;
  }
  return {count,unassigned};
}

type Deleted = {id:string; email:string};
type Cleanup = (email:string,ids:string[])=>Promise<void>;

// Only the explicit selection is eligible. A stale selection rolls back as a
// unit, so a refresh can never silently substitute other chats for reviewed IDs.
export async function deleteReviewedChats(db:Store,user:number,scope:number,ids:unknown,cleanup:Cleanup) {
  if (!Array.isArray(ids) || !ids.length || ids.length>50 || new Set(ids).size!==ids.length ||
      ids.some(id=>typeof id!=='string' || !id || id.length>128)) {
    throw new RetentionError('Select up to 50 distinct chats.');
  }
  const removed=await db.transaction().execute(async tx=>{
    if (scope!==0 && await activeOrganization(tx,user)!==scope) throw new RetentionError('Workspace changed.',409);
    await sql`SELECT pg_advisory_xact_lock_shared(178034,${scope}::int)`.execute(tx);
    const policy=await policyFor(tx,scope);
    await sql`SELECT id FROM threads WHERE user_id=${user} AND id IN (${sql.join(ids)})
      AND organization_id IS NOT DISTINCT FROM ${scope||null}::int ORDER BY id FOR UPDATE`.execute(tx);
    const result=await sql<Deleted>`DELETE FROM threads t USING (${candidates(scope,policy,user,ids)}) c
      WHERE t.id=c.id AND NOT c.categorized AND NOT c.protected AND c.expires<now()
      RETURNING t.id,c.email`.execute(tx);
    if (result.rows.length!==ids.length) throw new RetentionError('Selection changed. Refresh and review again.',409);
    await record(tx,scope,'Manual cleanup','Uncategorized chats removed',ids.length,result.rows[0].email);
    return result.rows;
  });
  try { await cleanup(removed[0].email,removed.map(row=>row.id)); }
  catch { await record(db,scope,'Cleanup failed','File cleanup failed for manual deletion'); }
  return {deleted:removed.length};
}

async function deleteBatch(tx:Store,scope:number,p:Policy) {
  const ids=(await sql<{id:string}>`SELECT t.id FROM threads t JOIN (${candidates(scope,p)}) c ON t.id=c.id
    WHERE c.categorized AND NOT c.protected AND c.expires<=now()
    ORDER BY c.expires,t.id LIMIT 50 FOR UPDATE OF t SKIP LOCKED`.execute(tx)).rows.map(r=>r.id);
  if (!ids.length) return [];
  // Re-read activity, ownership, pins and category links after acquiring locks.
  return (await sql<Deleted>`DELETE FROM threads t USING (${candidates(scope,p,undefined,ids)}) c
    WHERE t.id=c.id AND c.categorized AND NOT c.protected AND c.expires<=now() RETURNING t.id,c.email`.execute(tx)).rows;
}

export async function runRetention(db:Store, cleanup:Cleanup) {
  for (let i=0;i<100;i++) {
    let scope:number|undefined;
    try {
      const batch=await db.transaction().execute(async tx=>{
        const job=(await sql<{scope:number;rules:Policy}>`SELECT scope,rules FROM chat_retention_policies
          WHERE next_check<=now() AND (grace_until IS NULL OR grace_until<=now())
          ORDER BY next_check LIMIT 1 FOR UPDATE SKIP LOCKED`.execute(tx)).rows[0];
        if (!job) return;
        scope=job.scope;
        if (!validPolicy(job.rules) || !job.rules.enabled) throw new Error('Inactive or invalid retention policy');
        const deleted=await deleteBatch(tx,job.scope,job.rules);
        await sql`UPDATE chat_retention_policies SET next_check=now()+
          ${deleted.length===50?sql`interval '1 hour'`:sql`interval '24 hours'`}
          WHERE scope=${job.scope}`.execute(tx);
        await record(tx,job.scope,'Automatic cleanup','Categorized chats removed',deleted.length);
        return {scope:job.scope,deleted};
      });
      if (!batch) break;
      const owners=new Map<string,string[]>();
      for (const row of batch.deleted) {
        if (!owners.has(row.email)) owners.set(row.email,[]);
        owners.get(row.email)!.push(row.id);
      }
      for (const [email,ids] of owners) {
        try { await cleanup(email,ids); }
        catch { await record(db,batch.scope,'Cleanup failed','File cleanup failed for '+ids.length+' chats'); }
      }
    } catch (error) {
      if (scope===undefined) throw error;
      await db.transaction().execute(async tx=>{
        await sql`UPDATE chat_retention_policies SET next_check=now()+interval '1 hour'
          WHERE scope=${scope} AND next_check<=now()`.execute(tx);
        await record(tx,scope!,'Cleanup failed','Database batch failed. Retry in one hour.');
      });
      console.error('[Chat] Cleanup batch failed',error);
    }
  }
}

// Pinning from a warning must be idempotent even if a second tab already pinned it.
export async function protectChat(db:Store,user:number,scope:number,id:string) {
  return db.transaction().execute(async tx=>{
    if (scope!==0 && await activeOrganization(tx,user)!==scope) throw new RetentionError('Workspace changed.',409);
    const locked=await sql<{rules:Policy}>`SELECT rules FROM chat_retention_policies WHERE scope=${scope} FOR SHARE`.execute(tx);
    const policy=locked.rows[0]?.rules;
    if (!policy?.enabled || !policy.protectPinned) throw new RetentionError('Pin protection is unavailable.',409);
    const result=await sql`UPDATE threads SET is_pinned=1 WHERE id=${id} AND user_id=${user}
      AND organization_id IS NOT DISTINCT FROM ${scope||null}::int RETURNING id`.execute(tx);
    if (!result.rows.length) throw new RetentionError('Chat unavailable.',404);
    return {pinned:true};
  });
}
