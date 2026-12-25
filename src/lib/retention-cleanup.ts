import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { DB } from './db/db-types';
import { adminScopes, candidates, policyFor, record, RetentionError } from './chat-retention';
import type { CleanupCounts, CleanupMode, CleanupPreview, CleanupStatus, SavedPolicy } from './retention-policy';

type Store = Kysely<DB>;
type Run = {
  id:string; scope:number; workspace:string; actor_id:number; actor:string; mode:CleanupMode;
  revision:number; days:number; grace_until:string|null; counts:CleanupCounts;
  state:'preview'|CleanupStatus['state']; expired:boolean; deleted:number; skipped:number;
  failed:number; retries:number;
};
const stale = () => new RetentionError('The review changed or expired. Preview the cleanup again.',409);
const denied = () => new RetentionError('Cleanup is unavailable for this workspace.',403);
const earlyEnabled = () => process.env.CHAT_RETENTION_EARLY_CLEANUP_ENABLED==='true';
const phraseFor = (mode:CleanupMode,total:number,name:string) =>
  'DELETE '+(mode==='early'?'EARLY ':'')+total+' FROM '+name;

function validateScope(scope:unknown): asserts scope is number {
  if (typeof scope!=='number' || !Number.isSafeInteger(scope) || scope<1 || scope>2147483647)
    throw new RetentionError('Select an active workspace.');
}
function validateId(id:unknown): asserts id is string {
  if (typeof id!=='string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))
    throw new RetentionError('Invalid cleanup run.');
}

async function authorize(db:Store,user:number,scope:number) {
  validateScope(scope);
  const workspace=(await adminScopes(db,user)).find(w=>w.id===scope);
  if (!workspace) throw denied();
  const actor=await db.selectFrom('users').select(['email','role']).where('id','=',user).executeTakeFirst();
  if (!actor) throw denied();
  return {name:workspace.name,email:actor.email,superAdmin:actor.role==='super_admin'};
}

// Match the save path's lock order. The policy row also serializes us with
// automatic sweeps and pinning. Never write the policy or its schedule here.
async function lockScope(tx:Store,scope:number) {
  await sql`SET LOCAL lock_timeout='2s'`.execute(tx);
  await sql`SELECT pg_advisory_xact_lock(178034,${scope}::int)`.execute(tx);
  await sql`SELECT scope FROM chat_retention_policies WHERE scope=${scope} FOR UPDATE`.execute(tx);
}

async function context(tx:Store,user:number,scope:number,mode:CleanupMode,run?:Run) {
  // Keep admin assignment and workspace status stable through the transaction.
  await sql`SELECT id FROM organizations WHERE id=${scope} FOR SHARE`.execute(tx);
  await sql`SELECT id FROM users WHERE id=${user} FOR SHARE`.execute(tx);
  await sql`SELECT user_id FROM organization_memberships
    WHERE user_id=${user} AND organization_id=${scope} FOR SHARE`.execute(tx);
  const actor=await authorize(tx,user,scope);
  if (process.env.CHAT_RETENTION_CLEANUP_ENABLED!=='true' ||
      (mode==='early' && (!actor.superAdmin || !earlyEnabled()))) throw denied();
  const policy=await policyFor(tx,scope);
  if (!policy.enabled) throw new RetentionError('Automatic deletion must be enabled.',409);
  const timing=(await sql<{grace:boolean;changed:boolean}>`SELECT
      coalesce(grace_until>clock_timestamp(),false) AS grace,
      grace_until IS DISTINCT FROM (SELECT grace_until FROM retention_runs WHERE id=${run?.id??null}) AS changed
    FROM chat_retention_policies WHERE scope=${scope}`.execute(tx)).rows[0];
  if (!timing || (mode==='early' && !timing.grace) ||
      (run && (timing.changed || policy.revision!==run.revision || run.workspace!==actor.name ||
        timing.grace!==(mode==='early')))) throw stale();
  return {actor,policy,grace:timing.grace};
}

// Bind membership to owner, latest activity, pin state, and all category links.
// A JSON epoch avoids dependence on connection timezone and JS millisecond rounding.
function assessed(scope:number,policy:SavedPolicy,mode:CleanupMode,ids?:string[]) {
  return sql`SELECT c.*, c.categorized AND NOT c.protected AND c.expires<=now() AS past,
    EXISTS(SELECT 1 FROM project_chats pc WHERE pc.thread=c.id) AS project,
    (${mode==='early'} AND c.pinned) AS exclude_pin,
    jsonb_build_array(extract(epoch FROM c.expires),c.pinned,
      ARRAY(SELECT category_id FROM thread_categories WHERE thread_id=c.id ORDER BY category_id)) AS snapshot
    FROM (${candidates(scope,policy,undefined,ids)}) c`;
}
const eligible = sql`past AND NOT project AND NOT exclude_pin`;

async function ensureIdle(tx:Store,scope:number) {
  const result=await sql`SELECT 1 FROM retention_runs WHERE scope=${scope} AND state IN ('queued','running')`.execute(tx);
  if (result.rows.length) throw new RetentionError('A cleanup is already running. Refresh its status.',409);
}

async function preview(tx:Store,user:number,scope:number,mode:CleanupMode):Promise<CleanupPreview> {
  const {actor,policy,grace}=await context(tx,user,scope,mode);
  await ensureIdle(tx,scope);
  const id=randomUUID();
  const blocked=grace && mode==='normal';
  const dates=(await sql<{expires:string;cutoff:string}>`
    INSERT INTO retention_runs(id,scope,workspace,actor_id,actor,mode,revision,days,grace_until)
    SELECT ${id},scope,${actor.name},${user},${actor.email},${mode},revision,${policy.categorizedDays},grace_until
    FROM chat_retention_policies WHERE scope=${scope}
    RETURNING expires,created-days*interval '24 hours' AS cutoff`.execute(tx)).rows[0];
  const counts=(await sql<CleanupCounts>`
    WITH reviewed AS MATERIALIZED (${assessed(scope,policy,mode)}),
    items AS (
      INSERT INTO retention_items(run_id,thread,owner_id,snapshot)
      SELECT ${id},id,user_id,snapshot FROM reviewed WHERE ${eligible} AND NOT ${blocked}
      RETURNING owner_id
    )
    SELECT count(*) FILTER(WHERE past)::int AS "pastLimit",
      count(*) FILTER(WHERE ${eligible} AND ${blocked})::int AS blocked,
      (SELECT count(*)::int FROM items) AS eligible,
      (SELECT count(DISTINCT owner_id)::int FROM items) AS owners,
      count(*) FILTER(WHERE ${eligible} AND NOT ${blocked} AND pinned)::int AS pinned,
      count(*) FILTER(WHERE protected)::int AS protected,
      count(*) FILTER(WHERE NOT categorized AND NOT protected AND expires<now())::int AS uncategorized,
      count(*) FILTER(WHERE past AND project)::int AS projects,
      count(*) FILTER(WHERE past AND NOT project AND exclude_pin)::int AS "excludedPins"
    FROM reviewed`.execute(tx)).rows[0];
  await sql`UPDATE retention_runs SET counts=${JSON.stringify(counts)}::jsonb WHERE id=${id}`.execute(tx);
  await record(tx,scope,'Cleanup preview','Run '+id+' · '+mode+' · '+counts.eligible+' eligible · '+counts.blocked+' waiting for grace',0,actor.email);
  return {id,scope,workspace:actor.name,mode,...counts,days:policy.categorizedDays,
    expires:new Date(dates.expires).toISOString(),cutoff:new Date(dates.cutoff).toISOString(),
    graceUntil:policy.graceUntil?new Date(policy.graceUntil).toISOString():null,protectPinned:policy.protectPinned,
    phrase:phraseFor(mode,counts.eligible,actor.name),allowEarly:blocked && actor.superAdmin && earlyEnabled()};
}

async function lockedRun(tx:Store,scope:number,id:string) {
  return (await sql<Run>`SELECT *,expires<=clock_timestamp() AS expired FROM retention_runs
    WHERE id=${id} AND scope=${scope} FOR UPDATE`.execute(tx)).rows[0];
}

export async function cleanupStatus(db:Store,user:number,scope:number,id?:string) {
  await authorize(db,user,scope);
  if (id!==undefined) validateId(id);
  const status=(await sql<CleanupStatus>`SELECT id,mode,state,(counts->>'eligible')::int AS total,
    deleted,skipped,failed,(counts->>'eligible')::int-deleted-skipped-failed AS remaining,message,
    (SELECT count(*)::int FROM retention_items WHERE run_id=r.id AND email IS NOT NULL) AS "pendingFiles",
    (SELECT count(*)::int FROM retention_items WHERE run_id=r.id AND email IS NOT NULL AND attempts>0) AS "fileErrors"
    FROM retention_runs r WHERE scope=${scope} AND confirmed IS NOT NULL
      ${id===undefined?sql``:sql`AND id=${id}`}
    ORDER BY confirmed DESC LIMIT 1`.execute(db)).rows[0];
  if (id!==undefined && !status) throw new RetentionError('Cleanup run unavailable.',404);
  return status??null;
}

async function confirm(tx:Store,user:number,scope:number,id:string,body:Record<string,unknown>) {
  const run=await lockedRun(tx,scope,id);
  if (!run || run.actor_id!==user) throw denied();
  if (run.state!=='preview') return cleanupStatus(tx,user,scope,id);
  if (run.expired || !run.counts.eligible) throw stale();
  const {policy}=await context(tx,user,scope,run.mode,run);
  await ensureIdle(tx,scope);
  const reason=typeof body.reason==='string'?body.reason.trim().replace(/\s+/g,' '):'';
  if (!reason || reason.length>240 || /[\p{Cc}\p{Cf}]/u.test(reason) ||
      body.phrase!==phraseFor(run.mode,run.counts.eligible,run.workspace) ||
      (run.mode==='early' && body.ackEarly!==true) || (run.counts.pinned>0 && body.ackPins!==true))
    throw new RetentionError('Check the confirmation phrase, reason and acknowledgments.');

  // Compare actual sets, including additions and equal-count substitutions.
  const diff=await sql`WITH current_set AS (
      SELECT id,user_id,snapshot FROM (${assessed(scope,policy,run.mode)}) c WHERE ${eligible}
    ), original AS (SELECT thread,owner_id,snapshot FROM retention_items WHERE run_id=${id})
    SELECT 1 FROM current_set c FULL JOIN original o ON c.id=o.thread
    WHERE c.user_id IS DISTINCT FROM o.owner_id OR c.snapshot IS DISTINCT FROM o.snapshot LIMIT 1`.execute(tx);
  if (diff.rows.length) throw stale();
  const accepted=await sql`UPDATE retention_runs SET state='queued',reason=${reason},confirmed=clock_timestamp()
    WHERE id=${id} AND expires>clock_timestamp()
      AND (${run.mode==='normal'} OR grace_until>clock_timestamp()) RETURNING id`.execute(tx);
  if (!accepted.rows.length) throw stale();
  await record(tx,scope,run.mode==='early'?'Early cleanup confirmed':'Cleanup confirmed',
    'Run '+id+' · '+run.counts.eligible+' reviewed · revision '+run.revision+' · '+run.days+' days · grace '+(run.grace_until||'none')+' · '+reason,0,run.actor);
  return cleanupStatus(tx,user,scope,id);
}

export async function requestCleanup(db:Store,user:number,body:Record<string,unknown>) {
  const {scope,action,mode,id}=body;
  validateScope(scope);
  const actor=await authorize(db,user,scope);
  try {
    return await db.transaction().execute(async tx=>{
      const allowed=action==='preview'?['action','scope','mode']:['action','scope','id','reason','phrase','ackEarly','ackPins'];
      if (Object.keys(body).some(key=>!allowed.includes(key))) throw new RetentionError('Unexpected cleanup field.');
      await lockScope(tx,scope);
      if (action==='preview' && (mode==='normal'||mode==='early')) return preview(tx,user,scope,mode);
      if (action==='confirm') {
        validateId(id);
        return confirm(tx,user,scope,id,body);
      }
      throw new RetentionError('Invalid cleanup request.');
    });
  } catch (error) {
    // The transaction has rolled back. Do not include untrusted input in activity.
    const message=error instanceof RetentionError?error.message:'Database request failed.';
    const ref=typeof id==='string' && /^[a-f0-9-]{36}$/.test(id)?'Run '+id+' · ':'';
    await record(db,scope,'Cleanup rejected',ref+message,0,actor.email);
    throw error;
  }
}

async function stopRun(tx:Store,run:Run,message:string) {
  const failed=run.counts.eligible-run.deleted-run.skipped;
  await sql`DELETE FROM retention_items WHERE run_id=${run.id} AND email IS NULL`.execute(tx);
  await sql`UPDATE retention_runs SET state='stopped',failed=${failed},updated=now(),message=${message}
    WHERE id=${run.id}`.execute(tx);
  await record(tx,run.scope,'Cleanup stopped','Run '+run.id+' · '+message+' · '+failed+' unprocessed',run.deleted,run.actor);
}

// The transaction itself owns the database batch. A process crash releases
// the locks and rolls back the delete, progress and audit together.
async function processBatch(tx:Store,run:Run) {
  const {id,scope,mode}=run;
  let policy:SavedPolicy;
  try {
    ({policy}=await context(tx,run.actor_id,scope,mode,run));
  } catch (error) {
    if (!(error instanceof RetentionError)) throw error;
    return stopRun(tx,run,error.message);
  }
  const ids=(await sql<{thread:string}>`SELECT thread FROM retention_items
    WHERE run_id=${id} AND email IS NULL ORDER BY thread LIMIT 50`.execute(tx)).rows.map(row=>row.thread);
  if (!ids.length) return stopRun(tx,run,'Reviewed items are missing.');
  // Wait briefly for concurrent writers. A timeout rolls back the entire
  // batch and counts towards the bounded retry limit.
  await sql`SELECT id FROM threads WHERE id IN (${sql.join(ids)}) ORDER BY id FOR UPDATE`.execute(tx);
  const result=await sql<{id:string}>`WITH removed AS (
      DELETE FROM threads t USING (${assessed(scope,policy,mode,ids)}) c,retention_items i
      WHERE t.id=c.id AND i.run_id=${id} AND i.thread=t.id AND i.email IS NULL
        AND i.owner_id=c.user_id AND i.snapshot=c.snapshot AND ${eligible}
      RETURNING t.id,c.email
    )
    UPDATE retention_items i SET email=d.email,snapshot='{}'::jsonb
      FROM removed d WHERE i.run_id=${id} AND i.thread=d.id RETURNING d.id`.execute(tx);
  const deleted=result.rows.length;
  const skipped=ids.length-deleted;
  await sql`DELETE FROM retention_items WHERE run_id=${id} AND thread IN (${sql.join(ids)}) AND email IS NULL`.execute(tx);
  const done=run.deleted+run.skipped+ids.length===run.counts.eligible;
  await sql`UPDATE retention_runs SET deleted=deleted+${deleted},skipped=skipped+${skipped},updated=clock_timestamp(),
      retries=0,state=${done?'completed':'running'} WHERE id=${id}`.execute(tx);
  await record(tx,scope,'Cleanup batch','Run '+id+' · skipped '+skipped,deleted,run.actor);
  if (done) await record(tx,scope,'Cleanup completed','Run '+id+' · skipped '+(run.skipped+skipped),run.deleted+deleted,run.actor);
}

export async function runCleanupBatch(db:Store):Promise<boolean> {
  const next=(await sql<{id:string;scope:number;updated:string}>`
    SELECT id,scope,updated::text FROM retention_runs WHERE state IN ('queued','running')
    ORDER BY updated,id LIMIT 1`.execute(db)).rows[0];
  if (!next) return false;
  try {
    await db.transaction().execute(async tx=>{
      await lockScope(tx,next.scope);
      const run=await lockedRun(tx,next.scope,next.id);
      if (run && (run.state==='queued'||run.state==='running')) await processBatch(tx,run);
    });
    return true;
  } catch {
    // Never retry a committed batch on the basis of an ambiguous connection error.
    await db.transaction().execute(async tx=>{
      const run=await lockedRun(tx,next.scope,next.id);
      if (!run || (run.state!=='queued' && run.state!=='running')) return;
      const failed=await sql`UPDATE retention_runs SET retries=retries+1,updated=clock_timestamp()
        WHERE id=${next.id} AND updated=${next.updated}::timestamptz RETURNING id`.execute(tx);
      if (!failed.rows.length) return;
      if (run.retries>=2) return stopRun(tx,run,'Batch failed three times. Review the remaining chats again.');
      await record(tx,run.scope,'Cleanup retry','Run '+run.id+' · database batch rolled back',0,run.actor);
    });
    return false;
  }
}

type FileCleanup = (email:string,ids:string[])=>Promise<void>;

// Claim a small owner-specific batch without holding a database connection
// during storage I/O. A lease makes interrupted work reclaimable after restart.
export async function cleanRunFiles(db:Store,cleanup:FileCleanup) {
  const lease=randomUUID();
  const items=(await sql<{run_id:string;thread:string;email:string}>`
    WITH first_item AS (
      SELECT run_id,email FROM retention_items WHERE email IS NOT NULL AND retry_at<=now()
      ORDER BY retry_at,thread LIMIT 1 FOR UPDATE SKIP LOCKED
    ), claimed AS (
      SELECT i.run_id,i.thread FROM retention_items i JOIN first_item f USING(run_id,email)
      WHERE retry_at<=now() ORDER BY thread LIMIT 10 FOR UPDATE OF i SKIP LOCKED
    )
    UPDATE retention_items i SET retry_at=now()+interval '5 minutes',lease=${lease}
    FROM claimed c WHERE i.run_id=c.run_id AND i.thread=c.thread RETURNING i.run_id,i.thread,i.email`.execute(db)).rows;
  if (!items.length) return false;
  const {run_id:id,email}=items[0];
  let failed=false;
  try { await cleanup(email,items.map(row=>row.thread)); }
  catch { failed=true; }
  await db.transaction().execute(async tx=>{
    if (failed) {
      const pending=await sql`UPDATE retention_items SET attempts=attempts+1,lease=NULL,
          retry_at=now()+interval '1 minute'*least(60,power(2,least(attempts,6)))
        WHERE run_id=${id} AND lease=${lease} RETURNING thread`.execute(tx);
      if (pending.rows.length) await sql`INSERT INTO chat_retention_audit(scope,event,actor,details)
        SELECT scope,'Storage cleanup retry',actor,${'Run '+id+' · retrying '+pending.rows.length+' chats'}
        FROM retention_runs WHERE id=${id}`.execute(tx);
    } else {
      await sql`DELETE FROM retention_items WHERE run_id=${id} AND lease=${lease}`.execute(tx);
    }
  });
  return true;
}

export function startCleanupWorker(db:Store,cleanup:FileCleanup) {
  let busy=false,stopped=false;
  async function tick() {
    if (busy || stopped) return;
    busy=true;
    try {
      await sql`DELETE FROM retention_runs WHERE state='preview' AND expires<=now()`.execute(db);
      await import('./db/compat/presentation-revisions').then(({pruneExpired})=>pruneExpired(db))
        .catch(()=>console.warn('[Retention] Could not prune expired presentation metadata.'));
      for (let n=0;n<10 && !stopped;n++) {
        const processed=await runCleanupBatch(db);
        const cleaned=await cleanRunFiles(db,cleanup);
        if (!processed && !cleaned) break;
      }
    } catch (error) {
      console.error('[Retention] Cleanup worker could not finish a pass',error instanceof Error?error.name:'error');
    } finally { busy=false; }
  }
  void tick();
  const timer=setInterval(tick,process.env.CHAT_RETENTION_CLEANUP_ENABLED==='true'?5000:60000);
  timer.unref();
  return ()=>{stopped=true;clearInterval(timer);};
}
