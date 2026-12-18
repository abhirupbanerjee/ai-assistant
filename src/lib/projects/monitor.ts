import { sql } from 'kysely';
import { z } from 'zod';
import type { Store, Project } from './context';
import { active, bind } from './definitions';
import { stale } from './store';
import { monitorCheck } from './monitor-check';
import { SiteError } from '../site-hosting/policy';
export { monitorCheck } from './monitor-check';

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
