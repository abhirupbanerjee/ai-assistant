// Shared by the app and the standalone audio worker. Keep agent selection in champ.ts.
import { sql } from 'kysely';
import { activeOrganization } from '../active-membership';
import { BrowserPolicyError } from '../browser/routing';
import { revision, uuid } from './definition';
import { authorize, type Store, type Run } from './store';
import type { Source } from './champ-report';

const invalid=()=>new BrowserPolicyError('Responsibility unavailable or changed. Refresh My Day.');

export async function getReport(db:Store,user:number,id:string,audio=false) {
  if (!uuid.test(id)) throw invalid();
  const org=await activeOrganization(db,user);
  const {rows:[row]}=await sql<Run & {change:string;coverage:string;audio:Buffer|null;audio_state:string|null;expires_at:string}>`
    SELECT r.*,c.change,c.coverage,c.expires_at,c.audio_state,${audio?sql`c.audio`:sql`NULL`} AS audio
    FROM task_runs r JOIN champ_reports c ON c.run_id=r.id WHERE r.id=${id} AND r.user_id=${user}
      AND r.organization_id IS NOT DISTINCT FROM ${org}::integer AND c.expires_at>now() AND r.state='completed'`.execute(db);
  if (!row?.definition.champ || row.revision!==revision(row.definition)) throw invalid();
  await authorize(db,row,row.definition,true);
  const {rows:sources}=await sql<Source>`SELECT observed_at AS at,evidence FROM task_run_results
    WHERE run_id=${id} AND observed_at>now()-interval '24 hours' ORDER BY step`.execute(db);
  if (!sources.length || sources.length!==row.next_step) throw invalid();
  const analysis=row.definition.champ.specialist?(await sql<{state:string;result:string|null}>
    `SELECT state,result FROM agent_champ_analysis WHERE run_id=${id}`.execute(db)).rows[0]:undefined;
  return {analysis,id,brief:row.definition.champ,term:row.definition.term,created:row.created_at,expires:row.expires_at,
    change:row.change,coverage:row.coverage,audioState:row.audio_state,audio:row.audio,sources};
}
export type Report=Awaited<ReturnType<typeof getReport>>;
