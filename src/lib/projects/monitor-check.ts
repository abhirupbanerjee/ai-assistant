// The queue worker has no application configuration or Next.js runtime.
import { sql } from 'kysely';
import type { Store } from './context';
import { integrated } from './flags';
import { BrowserPolicyError } from '../browser/routing';
import engine from '../../../public/solution-engine';
import { orderedPeriods, type Solution } from './model';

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
  const period = orderedPeriods(item.model.periods).at(-1)!;
  const batch = item.model.batches?.find((b) => b.period === period);
  if (batch && (!batch.complete || Date.parse(batch.observed) > Date.now())) throw invalid();
  const expected = item.model.tests.find(
    (t) => t.metric === item.metric && t.entity === 'Sector' && t.period === period,
  );
  if (!expected || expected.expected !== engine(item.model).calculate(item.metric, 'Sector', period))
    throw invalid();
  const value = engine(item.model).calculate(item.metric, 'Sector', period);
  if (value === null || !Number.isFinite(value)) throw invalid();
  const precise = engine(item.model).calculate(item.metric, 'Sector', period, 0, true);
  if (precise == null || !Number.isFinite(precise)) throw invalid();
  const breach = item.operator === 'above' ? precise > item.threshold : precise < item.threshold;
  return {
    observed: item.model.batches?.find((b) => b.period === period)?.observed,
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
