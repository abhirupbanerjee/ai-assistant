import {sql} from 'kysely';
import {BrowserPolicyError} from '../browser/routing';
import {authorize,type Run,type Store} from './store';
import {revision} from './definition';

// The worker gets a single public URL. Resolve the original grant again on
// every claim, heartbeat and checkpoint. No access to website storage needed.
export async function verificationAccess(db:Store,child:Run) {
  const denied=()=>new BrowserPolicyError('Website handoff closed or changed.');
  const {rows:[parent]}=await sql<Run & {policy:string;url:string}>`SELECT p.*,h.policy,e.evidence->>'url' AS url
    FROM task_runs p JOIN champ_handoffs h ON h.run_id=p.id
    JOIN champ_reports c ON c.run_id=p.id AND c.expires_at>clock_timestamp()
    JOIN task_schedules s ON s.id=p.schedule_id AND s.state IN ('active','finished')
      AND s.revision=p.revision AND s.consent_at<=p.created_at AND s.user_id=p.user_id
      AND s.organization_id IS NOT DISTINCT FROM p.organization_id AND s.thread_id=p.thread_id
    JOIN task_run_results e ON e.run_id=p.id AND e.step=h.step
    JOIN site_projects w ON w.id=h.site_id AND w.owner_id=p.user_id AND NOT w.paused AND NOT w.deleting
      AND w.live_revision=h.draft AND w.version=h.site_version AND w.stage='maintain'
    JOIN tool_configs t ON t.tool_name='site_project' AND t.is_enabled=1
    JOIN users u ON u.id=p.user_id
    WHERE p.id=${child.handoff_parent} AND p.user_id=${child.user_id} AND p.thread_id=${child.thread_id}
      AND p.organization_id IS NOT DISTINCT FROM ${child.organization_id}::integer
      AND (p.organization_id IS NULL OR u.role='super_admin' OR EXISTS (SELECT 1 FROM organization_memberships m
        WHERE m.organization_id=p.organization_id AND m.user_id=u.id AND m.status='active'))
      AND h.state='verifying' AND p.handoff_parent IS NULL AND p.state='completed'`.execute(db);
  const plan=child.definition;
  if (!parent || revision(parent.definition)!==parent.revision || parent.definition.champ?.mode!=='health' ||
      !parent.definition.urls.includes(parent.url) || plan.urls.length!==1 || plan.urls[0]!==parent.url ||
      plan.rate!==parent.definition.rate || plan.maxCents!==plan.rate || parent.cents+plan.rate>parent.definition.maxCents ||
      plan.champ?.mode!=='health' || plan.champ.depth!==0 || plan.champ.pages!==1 || plan.term || child.champ_pages.length)
    throw denied();
  const access=await authorize(db,parent,parent.definition,true);
  if (!access.config.handoffsEnabled || !access.config.devEnabled || parent.policy!==access.revision) throw denied();
  return access;
}

export async function cancelHandoffs(db:Store,scope:{schedule:string}|{parent:string},decline=false) {
  const state=decline?'declined':'cancelled';
  await sql`WITH closed AS (
    UPDATE champ_handoffs h SET state=${state} FROM task_runs p
    WHERE p.id=h.run_id AND ${'schedule' in scope?sql`p.schedule_id=${scope.schedule}`:sql`p.id=${scope.parent}`}
      AND h.state NOT IN ('cancelled','declined','stale')
      AND NOT EXISTS (SELECT 1 FROM task_runs v WHERE v.handoff_parent=h.run_id AND v.state IN ('completed','failed','cancelled'))
    RETURNING h.run_id,h.step
  ), stopped AS (
    UPDATE task_runs SET state='cancelled',generation=generation+1,lease_owner=NULL,lease_until=NULL,updated_at=now()
    WHERE handoff_parent IN (SELECT run_id FROM closed) AND state NOT IN ('completed','failed','cancelled')
  ) INSERT INTO task_run_events(run_id,generation,step,event)
    SELECT run_id,0,step,${'handoff_'+state} FROM closed ON CONFLICT DO NOTHING`.execute(db);
}
