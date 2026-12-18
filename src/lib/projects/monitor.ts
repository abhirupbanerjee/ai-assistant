import { sql } from 'kysely';
import { z } from 'zod';
import type { Store, Project } from './context';
import { active, bind, integrated } from './definitions';
import { stale } from './store';
import { BrowserPolicyError } from '../browser/routing';
import { SiteError } from '../site-hosting/policy';
import engine from '../../../public/solution-engine';
import type { Solution } from './model';

export async function schedules(db: Store, p: Project) {
  return (
    await sql<{
      id: string;
      revision: string;
      objective: string;
      state: string;
      last_success: string | null;
    }>`
 SELECT x.id,x.revision,x.definition->'champ'->>'objective' objective,x.state,x.last_success
 FROM task_schedules x JOIN project_chats c ON c.thread=x.thread_id JOIN threads t ON t.id=c.thread
 WHERE c.project=${p.id} AND x.user_id=${p.owner} AND x.organization_id IS NOT DISTINCT FROM ${p.org}::int
 AND t.user_id=x.user_id AND t.organization_id IS NOT DISTINCT FROM x.organization_id
 AND x.definition->>'surface'='champ' AND NOT EXISTS(SELECT 1 FROM thread_source_policies sp WHERE sp.thread_id=t.id
 AND sp.policy::jsonb->>'mode' IS DISTINCT FROM 'auto') ORDER BY x.id`.execute(db)
  ).rows;
}

export async function bindMonitor(db: Store, p: Project, args: Record<string, unknown>) {
  const term = await active(db, p, args);
  const s = (await schedules(db, p)).find((x) => x.id === args.schedule);
  if (
    !term.body.executable ||
    !s ||
    s.revision !== args.scheduleRevision ||
    s.state !== 'active' ||
    !s.last_success
  )
    throw new SiteError(
      'Choose an active CHAMP responsibility with a successful source check and an executable definition.',
      409,
    );
  const threshold = z.number().finite().parse(args.threshold);
  const operator = z.enum(['above', 'below']).parse(args.operator);
  const id = s.id;
  if (
    !(
      await sql`SELECT 1 FROM task_schedules WHERE id=${id} AND revision=${s.revision} AND last_success IS NOT NULL AND state='active' FOR UPDATE`.execute(
        db,
      )
    ).rows.length
  )
    throw stale();
  if (
    (
      await sql`SELECT 1 FROM task_runs WHERE schedule_id=${id} AND state NOT IN ('completed','failed','cancelled')`.execute(
        db,
      )
    ).rows.length
  )
    throw new SiteError('Wait for the current run to finish.', 409);
  await sql`DELETE FROM project_bindings WHERE kind='monitor' AND target=${id} AND project=${p.id}`.execute(
    db,
  );
  await bind(db, p, term, 'monitor', id, s.revision, {
    threshold,
    operator,
    design: term.body.executable.design,
  });
  await monitorCheck(db, id);
}

// Recheck the project and source at scheduling, claim and completion. Web page text is never a metric input.
export async function monitorCheck(db: Store, id: string) {
  if (!integrated()) return;
  const rows = (
    await sql<{
      model: Solution | null;
      metric: string;
      alias: string;
      unit: string;
      version: number;
      threshold: number;
      operator: string;
      valid: boolean;
    }>`
 SELECT d.model,t.body->'executable'->>'metric' metric,t.alias,t.body->>'unit' unit,b.version,
 (b.details->>'threshold')::float8 threshold,b.details->>'operator' operator,
 (s.revision=b.revision AND t.term IS NOT NULL AND c.project IS NOT NULL AND p.owner=s.user_id AND p.org IS NOT DISTINCT FROM s.organization_id
 AND u.user_id=p.owner AND u.organization_id IS NOT DISTINCT FROM p.org
 AND NOT EXISTS(SELECT 1 FROM thread_source_policies sp WHERE sp.thread_id=u.id AND sp.policy::jsonb->>'mode' IS DISTINCT FROM 'auto')) valid
 FROM project_bindings b JOIN private_projects p ON p.id=b.project JOIN task_schedules s ON s.id::text=b.target
 JOIN threads u ON u.id=s.thread_id
 LEFT JOIN project_chats c ON c.project=b.project AND c.thread=s.thread_id
 LEFT JOIN project_active_terms t ON t.term=b.term AND t.project=b.project AND t.version=b.version
 LEFT JOIN project_designs d ON d.project=b.project AND d.revision::text=b.details->>'design' AND d.approved IS NOT NULL
 AND d.workbook=t.source AND d.revision=(SELECT max(revision) FROM project_designs WHERE project=b.project)
 WHERE b.kind='monitor' AND b.target=${id}`.execute(db)
  ).rows;
  if (!rows.length) return;
  const item = rows[0];
  const invalid = () =>
    new BrowserPolicyError('Review the project definition and reapprove the CHAMP binding.');
  if (rows.length !== 1 || !item.valid || !item.model) throw invalid();
  const period = item.model.periods.at(-1)!;
  const value = engine(item.model).calculate(item.metric, 'Sector', period);
  if (value === null || !Number.isFinite(value)) throw invalid();
  const breach = item.operator === 'above' ? value > item.threshold : value < item.threshold;
  return {
    alias: item.alias,
    version: item.version,
    period,
    unit: item.unit,
    value,
    operator: item.operator,
    threshold: item.threshold,
    breach,
  };
}
