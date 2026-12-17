import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { firstInstant } from './calendar';
import type { Brief,ReadDetails } from './definition';
import type { Run, Store } from './store';

export type Evidence = ReadDetails & {url:string;depth:number;missingFragments?:number;status:'ok'|'missing';comparison?:string;title?:string;heading?:string;excerpt?:string;reason?:string};
export type Source = {at:string; evidence:Evidence};
export function finding(e:Evidence) {
  if (e.status==='missing') return 'Missing coverage ('+e.reason+').';
  if (e.missingFragments) return e.missingFragments+' unresolved in-page links in static HTML. Check rendered navigation.';
  return e.excerpt || 'No matching phrase.';
}

export function quietUntil(brief: Pick<Brief,'zone'|'quietStart'|'quietEnd'>, now:number) {
  const {zone,quietStart:start,quietEnd:end}=brief;
  if (!start || !end) return;
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now);
  const p=Object.fromEntries(parts.map(({type,value})=>[type,value]));
  const local=p.hour+':'+p.minute;
  if (start<end ? local<start || local>=end : local<start && local>=end) return;
  const date=new Date(p.year+'-'+p.month+'-'+p.day+'T'+end+':00Z');
  if (local>=end) date.setUTCDate(date.getUTCDate()+1);
  // Advance across gaps in the local clock.
  for (let i=0;i<=180;i++,date.setUTCMinutes(date.getUTCMinutes()+1)) {
    try { return firstInstant(date.toISOString().slice(0,16),zone); } catch { /* spring gap */ }
  }
}

// Called while finalizing the last checkpoint. No timestamps in the digest.
// A failed check may trigger a notice but never replaces a successful baseline.
export async function completeReport(db:Store,run:Run) {
  const brief=run.definition.champ!;
  const {rows}=await sql<{evidence:Evidence}>`SELECT evidence FROM task_run_results WHERE run_id=${run.id} ORDER BY step`.execute(db);
  const partial=rows.some(r=>r.evidence.status==='missing');
  const data=rows.map(({evidence:e})=>brief.mode==='health'?[e.url,e.status,e.reason,...(e.missingFragments?[e.missingFragments]:[])]:[e.url,e.status,e.reason,e.title,e.heading,e.excerpt,
    ...(e.opportunities?[e.opportunities.map(o=>[o.id,o.reference,o.name,o.closes])]:[]),
    ...(e.renderedDigest?[e.renderedDigest]:[])]);
  const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  // Hash URLs too. A baseline contains neither page text nor discovered links.
  const snapshot=Object.fromEntries(data.map(entry=>[hash(entry[0]),hash(entry)]));
  const digest=hash(Object.entries(snapshot).sort(([a],[b])=>a.localeCompare(b)));
  const {rows:[last]}=await sql<{last_digest:string|null;last_attempt_digest:string|null;champ_snapshot:Record<string,string>}>`SELECT last_digest,last_attempt_digest,champ_snapshot
    FROM task_schedules WHERE id=${run.schedule_id} FOR UPDATE`.execute(db);
  for (const [step,{evidence}] of rows.entries()) {
    const key=hash(evidence.url);
    const previous=last.champ_snapshot[key];
    const comparison=evidence.status==='missing'?'missing':!last.last_digest?'baseline':
      !previous?'new':previous===snapshot[key]?'unchanged':'changed';
    await sql`UPDATE task_run_results SET evidence=evidence||jsonb_build_object('comparison',${comparison}::text)
      WHERE run_id=${run.id} AND step=${step}`.execute(db);
  }
  const repeat=last.last_attempt_digest===digest;
  const change=partial?'incomplete':!last.last_digest?'baseline':digest===last.last_digest?'unchanged':'changed';
  await sql`INSERT INTO champ_reports(run_id,coverage,change,expires_at,audio_state)
    SELECT ${run.id},${partial?'partial':'complete'},${change},min(observed_at)+interval '24 hours',
      ${brief.output==='podcast'?'pending':null} FROM task_run_results WHERE run_id=${run.id}`.execute(db);
  await sql`UPDATE task_schedules SET last_attempt_digest=${digest},
    champ_snapshot=CASE WHEN ${partial} THEN champ_snapshot ELSE ${JSON.stringify(snapshot)}::jsonb END,
    next_at=CASE WHEN ${partial} THEN next_at ELSE next_at+${brief.flex}*interval '1 minute' END,
    last_digest=CASE WHEN ${partial} THEN last_digest ELSE ${digest} END,
    last_success=CASE WHEN ${partial} THEN last_success ELSE now() END WHERE id=${run.schedule_id}`.execute(db);
  return repeat ? undefined : partial ? 'incomplete' : last.last_attempt_digest ? 'champ_changed' : 'completed';
}
