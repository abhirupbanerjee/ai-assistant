import { sql } from 'kysely';
import { getReport, type Report } from '../task-runs/champ';
import { finding } from '../task-runs/champ-report';
import { deny, enabled, type Store } from './directory';
import { executeSelection } from './execute';

function observations(report: Report) {
  return report.sources.map(({ at, evidence: e }) => ({
    at,
    url: e.url,
    comparison: e.comparison,
    excerpt: finding(e).slice(0, 1000),
  }));
}
// Runs in the app process. The public-page worker never receives model credentials.
export async function analyzeNext(db: Store, execute = executeSelection) {
  if (!enabled('champ')) return;
  await sql`UPDATE agent_champ_analysis SET state='expired' WHERE state='running' AND started_at<now()-interval '30 minutes'`.execute(
    db,
  );
  const {
    rows: [run],
  } = await sql<{ id: string; user_id: number; thread_id: string }>`WITH picked AS (
 SELECT run_id FROM agent_champ_analysis WHERE state='pending' ORDER BY run_id LIMIT 1 FOR UPDATE SKIP LOCKED)
 UPDATE agent_champ_analysis a SET state='running',started_at=now()
 FROM picked p JOIN task_runs r ON r.id=p.run_id WHERE a.run_id=p.run_id RETURNING r.id,r.user_id,r.thread_id`.execute(
    db,
  );
  if (!run) return;
  const user = run.user_id;
  const read = async () => {
    const report = await getReport(db, user, run.id);
    const eligible = await sql`SELECT 1 FROM task_runs r JOIN task_schedules s ON s.id=r.schedule_id
   JOIN agent_champ_analysis a ON a.run_id=r.id
   WHERE r.id=${run.id} AND s.user_id=${user} AND s.thread_id=r.thread_id AND s.revision=r.revision
   AND s.state='active' AND a.state='running'`.execute(db);
    if (
      !eligible.rows.length ||
      report.change !== 'changed' ||
      report.coverage !== 'complete' ||
      !report.brief.specialist
    )
      throw deny();
    return report;
  };
  try {
    const current = await read();
    const check = async () => {
      await read();
    };
    const evidence = async () => {
      const {
        rows: [old],
      } = await sql<{
        id: string;
      }>`SELECT b.id FROM task_runs r JOIN task_runs b ON b.schedule_id=r.schedule_id AND b.created_at<r.created_at
     JOIN champ_reports c ON c.run_id=b.id WHERE r.id=${run.id} AND b.revision=r.revision AND b.state='completed'
     AND c.expires_at>now() AND c.coverage='complete' ORDER BY b.created_at DESC LIMIT 1`.execute(db);
      return JSON.stringify({
        after: observations(await read()),
        before: old ? observations(await getReport(db, user, old.id)) : null,
      });
    };
    const { cards } = await execute(db, {
      requestId: run.id,
      scope: { user, surface: 'champ', thread: run.thread_id },
      selection: current.brief.specialist!,
      task:
        'Analyze confirmed changes against this objective. Cite URLs and observation times. Identify missing baseline evidence and avoid inferring unseen changes. ' +
        current.brief.objective,
      check,
      evidence,
    });
    await check();
    const result = cards
      .map((c) => c.agentName + '\n' + c.artifact.content)
      .join('\n\n')
      .slice(0, 24000);
    await sql`UPDATE agent_champ_analysis SET state='completed',result=${result} WHERE run_id=${run.id} AND state='running'`.execute(
      db,
    );
  } catch {
    await sql`UPDATE agent_champ_analysis SET state='unavailable' WHERE run_id=${run.id} AND state='running'`.execute(
      db,
    );
  }
}
export function startAnalysis(db: Store) {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void analyzeNext(db)
      .catch(() => console.warn('Champ analysis queue unavailable'))
      .finally(() => {
        running = false;
      });
  }, 15000);
  timer.unref();
  return () => clearInterval(timer);
}
