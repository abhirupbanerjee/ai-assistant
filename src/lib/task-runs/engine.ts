import { monitorCheck } from '../projects/monitor-check';
import { sql } from 'kysely';
import {verificationAccess} from './handoff-worker';
import { admitPage, lockPageBudget } from './page-admission';
import { readerFor } from './champ-urls';
import type { ReadPage } from './read-page';
export type { ReadPage } from './read-page';
import { BrowserPolicyError } from '../browser/routing';
import { pages, authorize, event, type Run, type Store } from './store';
import { LEASE_SECONDS, MAX_ATTEMPTS, publicUrl, revision, type Outcome } from './definition';

// Each claim covers one page. Work outside PostgreSQL may be repeated for a
// safe read, but only the current lease can publish evidence or advance a step.
export async function expire(db: Store) {
  await sql`WITH expired AS (
    UPDATE task_runs r SET state='failed',reason='expired',generation=generation+1,
      lease_owner=NULL,lease_until=NULL,updated_at=now()
    WHERE state NOT IN ('failed','completed','cancelled') AND (deadline<=clock_timestamp()
      OR (state='waiting_for_user' AND EXISTS (SELECT 1 FROM task_run_decisions d
        WHERE d.run_id=r.id AND d.generation=r.generation AND d.expires_at<=clock_timestamp())))
    RETURNING id,generation,next_step,handoff_parent), linked AS (
    INSERT INTO task_run_events(run_id,generation,step,event)
    SELECT h.run_id,0,h.step,'handoff_unverified' FROM expired e JOIN champ_handoffs h
      ON e.handoff_parent=h.run_id ON CONFLICT DO NOTHING), logged AS (
    INSERT INTO task_run_events(run_id,generation,step,event)
    SELECT id,generation,next_step,'expired' FROM expired RETURNING run_id,generation)
    INSERT INTO task_alerts(delivery_key,run_id,kind)
    SELECT concat('run/',run_id,'/',logged.generation),run_id,'failed' FROM logged
    JOIN expired ON expired.id=logged.run_id WHERE expired.handoff_parent IS NULL ON CONFLICT DO NOTHING`.execute(db);
}

async function release(db: Store, run: Run, state: string, reason: string, delay = 0) {
  const {rows:[updated]} = await sql<Run>`UPDATE task_runs SET state=${state},reason=${reason},
    ready_at=clock_timestamp()+${delay} * interval '1 second',generation=generation+1,
    lease_owner=NULL,lease_until=NULL,updated_at=now() WHERE id=${run.id} RETURNING *`.execute(db);
  await event(db,updated,reason);
  return updated;
}

async function eligible(db: Store, run: Run) {
  if (revision(run.definition) !== run.revision || !pages(run)[run.next_step]) throw new BrowserPolicyError('Plan changed.');
  const plan=run.definition;
  if (run.champ_pages.length && (!plan.champ || pages(run).length>plan.champ.pages ||
      run.champ_pages.some(p=>p.depth>plan.champ!.depth || !plan.urls.some(root=>new URL(root).origin===new URL(publicUrl(p.url)).origin)))) {
    throw new BrowserPolicyError('Page outside the approved brief.');
  }
  if (run.handoff_parent) return verificationAccess(db,run);
  if(run.schedule_id&&plan.champ)await monitorCheck(db,run.schedule_id);
  return authorize(db,run,plan,!!run.schedule_id);
}

export async function claim(db: Store, worker: string): Promise<(Run & {checkFragments:boolean;threatFeed:boolean}) | undefined> {
  return db.transaction().execute(async tx => {
    const {rows:[run]} = await sql<Run>`SELECT * FROM task_runs WHERE deadline>clock_timestamp()
      AND ((state IN ('queued','recovering') AND ready_at<=clock_timestamp()) OR
        (state='running' AND lease_until<=clock_timestamp()))
      ORDER BY ready_at,created_at LIMIT 1 FOR UPDATE SKIP LOCKED`.execute(tx);
    if (!run) return;
    const {definition:plan} = run;
    if ((run.handoff_parent && run.attempts>0) || run.attempts >= MAX_ATTEMPTS || run.cents + plan.rate > plan.maxCents) {
      await release(tx,run,'failed','attempt_limit');
      return;
    }
    await lockPageBudget(tx,run);
    let checkFragments=false, threatFeed=false;
    await sql`SAVEPOINT admission`.execute(tx);
    try {
      const {config,revision:policyRevision} = await eligible(tx,run);
      threatFeed=config.champThreatFeed;
      checkFragments=plan.champ?.mode==='health' && config.handoffsEnabled && config.devEnabled;
      await admitPage(tx,run,config,policyRevision);
    } catch (e) {
      if (!(e instanceof BrowserPolicyError)) throw e;
      await sql`ROLLBACK TO SAVEPOINT admission`.execute(tx);
      if (e.message.includes('concurrency')) await release(tx,run,'queued','capacity',5);
      else await release(tx,run,run.handoff_parent?'cancelled':'paused',/quota|budget/i.test(e.message) ? 'budget' : 'policy');
      return;
    }
    const {rows:[leased]} = await sql<Run>`UPDATE task_runs SET state='running',lease_owner=${worker},
      lease_until=least(deadline,clock_timestamp()+${LEASE_SECONDS} * interval '1 second'),
      generation=generation+1,attempts=attempts+1,launches=launches+1,cents=cents+${plan.rate},
      updated_at=now(),reason=NULL WHERE id=${run.id} RETURNING *`.execute(tx);
    await event(tx,leased,run.state === 'running' ? 'reclaimed' : 'claimed');
    return {...leased,checkFragments,threatFeed};
  });
}

function live(run: Run) {
  return sql`id=${run.id} AND state='running' AND generation=${run.generation}
    AND lease_owner=${run.lease_owner} AND revision=${run.revision}
    AND lease_until>clock_timestamp() AND deadline>clock_timestamp()`;
}

export async function renew(db: Store, run: Run) {
  return db.transaction().execute(async tx => {
    const {rows:[row]} = await sql<Run>`SELECT * FROM task_runs WHERE ${live(run)} FOR UPDATE`.execute(tx);
    if (!row) return false;
    try { await eligible(tx,row); }
    catch (error) {
      if (!(error instanceof BrowserPolicyError)) throw error;
      await release(tx,row,row.handoff_parent?'cancelled':'paused','policy');
      return false;
    }
    return (await sql`UPDATE task_runs SET lease_until=least(deadline,clock_timestamp()+${LEASE_SECONDS} * interval '1 second')
      WHERE ${live(run)} RETURNING id`.execute(tx)).rows.length === 1;
  });
}

export async function checkpoint(db: Store, claim: Run, result: Outcome) {
  return db.transaction().execute(async tx => {
    const {rows:[run]} = await sql<Run>`SELECT * FROM task_runs WHERE ${live(claim)} FOR UPDATE`.execute(tx);
    if (!run) return false;
    let checkFragments=false;
    try {
      const {config}=await eligible(tx,run);
      checkFragments=run.definition.champ?.mode==='health' && config.handoffsEnabled && config.devEnabled;
    }
    catch (error) {
      if (!(error instanceof BrowserPolicyError)) throw error;
      await release(tx,run,run.handoff_parent?'cancelled':'paused','policy');
      return false;
    }
    const brief=run.definition.champ;
    if (brief?.mode==='research' && result.status==='ok' && result.needsScript)
      result={status:'failed',reason:'content'};
    if (run.handoff_parent || result.status === 'ok' || (brief && (result.status==='failed' || run.attempts>=MAX_ATTEMPTS ||
        (result.status==='waiting' && !brief.ask)))) {
      const queue=pages(run);
      const current=queue[run.next_step];
      if (brief && current.depth<brief.depth && result.status==='ok') {
        for (const candidate of result.links ?? []) {
          if (queue.length>=brief.pages) break;
          try {
            const url=publicUrl(candidate);
            if (new URL(url).origin===new URL(current.url).origin && !queue.some(p=>p.url===url))
              queue.push({url,depth:current.depth+1});
          } catch { /* skip unapproved links */ }
        }
      }
      const fragments=checkFragments && result.status==='ok' && result.missingFragments!==undefined
        ? {missingFragments:result.missingFragments}:{};
      const evidence=run.handoff_parent ? {status:result.status==='ok'?'ok':'missing',...fragments}
        : result.status==='ok' ? {status:'ok',title:result.title,heading:result.heading,excerpt:result.excerpt,...fragments,
          ...(brief && result.tenders?{tenders:result.tenders}:{}),
          ...(brief && result.opportunities?{opportunities:result.opportunities}:{}),
          ...(brief?.mode==='research' && result.textComparison?{textComparison:result.textComparison}:{})}
        : {status:'missing',reason:result.status==='waiting'?result.reason:result.status==='failed' && result.reason?result.reason:'unavailable'};
      const {rows:[updated]} = await sql<Run>`UPDATE task_runs SET
        state=CASE WHEN next_step+1=${queue.length} THEN 'completed' ELSE 'queued' END,
        next_step=next_step+1,attempts=0,generation=generation+1,lease_owner=NULL,lease_until=NULL,
        champ_pages=${JSON.stringify(queue.slice(run.definition.urls.length))}::jsonb,
        ready_at=clock_timestamp()+${brief ? 2 : 0}*interval '1 second',updated_at=now() WHERE ${live(claim)} RETURNING *`.execute(tx);
      if (!updated) return false;
      await sql`INSERT INTO task_run_results(run_id,step,evidence)
        VALUES (${run.id},${run.next_step},${JSON.stringify(brief ? {...evidence,...current} : evidence)}::jsonb)`.execute(tx);
      await event(tx,updated,updated.state === 'completed' ? 'completed' : 'verified');
    } else if (result.status === 'failed' || run.attempts >= MAX_ATTEMPTS) {
      const reason = result.status !== 'failed' ? 'attempt_limit' :
        result.reason === 'threat' || result.reason === 'feed' ? result.reason : 'unavailable';
      await release(tx,run,'failed',reason);
    } else if (result.status === 'waiting') {
      const pending = await release(tx,run,'waiting_for_user',result.reason);
      await sql`INSERT INTO task_run_decisions(run_id,generation,step,revision,actor,expires_at)
        VALUES (${run.id},${pending.generation},${run.next_step},${run.revision},${run.user_id},
          least(${run.deadline}::timestamptz,now()+interval '10 minutes'))`.execute(tx);
    } else {
      await release(tx,run,'recovering','retry',2 ** run.attempts);
    }
    return true;
  });
}

export async function runOne(db: Store, worker: string, read: ReadPage, stop: AbortSignal) {
  const run = await claim(db,worker);
  if (!run) return false;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  stop.addEventListener('abort',cancel,{once:true});
  let checking = false;
  const timer = setInterval(async () => {
    if (checking) return;
    checking = true;
    try { if (!await renew(db,run)) cancel(); }
    catch { cancel(); }
    finally { checking = false; }
  }, 3000);
  try {
    if (stop.aborted || !await renew(db,run) || controller.signal.aborted) return true;
    const page=pages(run)[run.next_step];
    const brief=run.definition.champ;
    const reader=!brief || run.definition.surface!=='champ' ? undefined : page.depth ? 'linked' :
      readerFor(page.url,brief.mode,brief.render,!!brief.bonfire);
    const result = await read(page.url,run.definition.term,controller.signal,!!brief?.depth,run.checkFragments,reader,run.threatFeed)
      .catch(():Outcome => ({status:'retry'}));
    if (!controller.signal.aborted) await checkpoint(db,run,result);
    return true;
  } finally {
    clearInterval(timer);
    stop.removeEventListener('abort',cancel);
  }
}
