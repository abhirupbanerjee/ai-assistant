import { monitorCheck } from '../projects/monitor-check';
import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { firstInstant } from './calendar';
import { textCoverage } from './champ-urls';
import type { Brief,ReadDetails,Tender } from './definition';
import type { Run, Store } from './store';

export type Evidence = ReadDetails & {metric?:Awaited<ReturnType<typeof monitorCheck>>;url:string;depth:number;missingFragments?:number;status:'ok'|'missing';comparison?:string;title?:string;heading?:string;excerpt?:string;reason?:string};
export type Source = {at:string; evidence:Evidence};
export function finding(e:Evidence):string {
  if(e.metric){
    const m=e.metric;
    return [m.alias+' v'+m.version,m.period,m.observed?'Snapshot '+m.observed:'Snapshot date unavailable','Sector',m.value+' '+m.unit,m.breach?'Threshold breached':'Within threshold',m.operator+' '+m.threshold,finding({...e,metric:undefined})].join(' · ');
  }
  if (e.status==='missing') return 'Missing coverage ('+e.reason+').';
  if (e.missingFragments) return e.missingFragments+' unresolved in-page links in static HTML. Check rendered navigation.';
  if (e.textComparison) return textCoverage(e.textComparison)+(e.excerpt?' · Preview — '+e.excerpt:'');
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

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pageDigest=(snapshot:Record<string,string>)=>hash(Object.entries(snapshot).sort(([a],[b])=>a.localeCompare(b)));
const tenderScope=(url:string)=>hash(['tci-v1',url]);

// Save only hashes beyond report expiry. The version marker distinguishes an
// empty set of matches from a legacy excerpt with no comparable item history.
function compareTenders(e:Evidence, tenders:Tender[], last:Record<string,string>, snapshot:Record<string,string>) {
  const scope=tenderScope(e.url);
  const prefix=scope+'.';
  snapshot[scope]=snapshot[hash(e.url)];
  const baseline=!last[scope];
  let absent=Object.keys(last).filter(k=>k.startsWith(prefix)).length;
  const added:string[]=[], changed:string[]=[];
  for (const item of tenders) {
    const key=prefix+hash(item.reference);
    const value=hash([item.notice,item.url]);
    snapshot[key]=value;
    if (last[key]) absent--;
    item.comparison=baseline?'baseline':!last[key]?'new':last[key]===value?'unchanged':'changed';
    if (item.comparison==='new') added.push(item.reference);
    if (item.comparison==='changed') changed.push(item.reference);
  }
  const counts=baseline?'Baseline':added.length+' new, '+changed.length+' changed, '+absent+' no longer listed or matching';
  const details=[...added.map(ref=>'New '+ref),...changed.map(ref=>'Changed '+ref)];
  return {tenders,excerpt:[counts,e.heading,...details].join(' · ').slice(0,400)};
}

// Comparison inputs must be independent of display text and page counters.
// In phrase mode even the preview can include unrelated neighbouring lines.
function comparisonData(e:Evidence, mode:Brief['mode']) {
  if (mode==='health') return [e.url,e.status,e.reason,...(e.missingFragments?[e.missingFragments]:[])];
  if (e.tenders) return [e.url,'tci-v1',e.tenders.map(t=>[t.reference,t.notice,t.url]).sort(([a],[b])=>a.localeCompare(b))];
  if (e.textComparison) {
    const {version,reader,matches,digest}=e.textComparison;
    return [e.url,'text',version,reader,matches,digest];
  }
  return [e.url,e.status,e.reason,e.title,e.heading,e.excerpt,
    ...(e.opportunities?[e.opportunities.map(o=>[o.id,o.reference,o.name,o.closes])]:[])];
}

// Called while finalizing the last checkpoint. No timestamps in the digest.
// A failed check may trigger a notice but never replaces a successful baseline.
export async function completeReport(db:Store,run:Run) {
  const brief=run.definition.champ!;
  const {rows}=await sql<{evidence:Evidence}>`SELECT evidence FROM task_run_results WHERE run_id=${run.id} ORDER BY step`.execute(db);
  const partial=rows.some(r=>r.evidence.status==='missing');
  const data=rows.map(({evidence})=>comparisonData(evidence,brief.mode));
  // Hash URLs too. A baseline contains neither page text nor discovered links.
  const snapshot=Object.fromEntries(data.map(entry=>[hash(entry[0]),hash(entry)]));
  const metric=run.schedule_id?await monitorCheck(db,run.schedule_id):undefined;
  if(metric)snapshot[hash(['approved-metric'])]=hash(metric);
  const digest=pageDigest(snapshot);
  const {rows:[last]}=await sql<{last_digest:string|null;last_attempt_digest:string|null;champ_snapshot:Record<string,string>}>`SELECT last_digest,last_attempt_digest,champ_snapshot
    FROM task_schedules WHERE id=${run.schedule_id} FOR UPDATE`.execute(db);
  // Compare other sources normally when a reader first replaces excerpt-only evidence.
  const comparable={...snapshot};
  let upgraded=false, textUpgrade=false;
  for (const [step,{evidence}] of rows.entries()) {
    const key=hash(evidence.url);
    const previous=last.champ_snapshot[key];
    const firstList=evidence.tenders && !last.champ_snapshot[tenderScope(evidence.url)];
    const text=evidence.textComparison;
    const marker=text && hash(['text',text.version,text.reader,text.matches===null,evidence.url]);
    if (marker) snapshot[marker]=snapshot[key];
    const firstText=marker && previous && !last.champ_snapshot[marker];
    if ((firstList || firstText) && previous) {
      comparable[key]=previous;
      upgraded=true;
      if (firstText) textUpgrade=true;
    }
    const comparison=evidence.status==='missing'?'missing':!last.last_digest || firstList || firstText?'baseline':
      !previous?'new':previous===snapshot[key]?'unchanged':'changed';
    const detail=evidence.tenders?compareTenders(evidence,evidence.tenders,last.champ_snapshot,snapshot):{};
    await sql`UPDATE task_run_results SET evidence=evidence||${JSON.stringify({comparison,...detail,...(step===0&&metric?{metric}:{})})}::jsonb
      WHERE run_id=${run.id} AND step=${step}`.execute(db);
  }
  const repeat=last.last_attempt_digest===digest;
  const baseline=!last.last_digest || (upgraded && pageDigest(comparable)===last.last_digest);
  const change=partial?'incomplete':baseline?'baseline':digest===last.last_digest?'unchanged':'changed';
  await sql`INSERT INTO champ_reports(run_id,coverage,change,expires_at,audio_state)
    SELECT ${run.id},${partial?'partial':'complete'},${change},min(observed_at)+interval '24 hours',
      ${brief.output==='podcast'?'pending':null} FROM task_run_results WHERE run_id=${run.id}`.execute(db);
  await sql`UPDATE task_schedules SET last_attempt_digest=${digest},
    champ_snapshot=CASE WHEN ${partial} THEN champ_snapshot ELSE ${JSON.stringify(snapshot)}::jsonb END,
    next_at=CASE WHEN ${partial} THEN next_at ELSE next_at+${brief.flex}*interval '1 minute' END,
    last_digest=CASE WHEN ${partial} THEN last_digest ELSE ${digest} END,
    last_success=CASE WHEN ${partial} THEN last_success ELSE now() END WHERE id=${run.schedule_id}`.execute(db);
  if (repeat) return;
  if(change==='changed'&&brief.specialist)
    await sql`INSERT INTO agent_champ_analysis(run_id,state) VALUES(${run.id},'pending') ON CONFLICT DO NOTHING`.execute(db);
  if (partial) return 'incomplete';
  if (metric?.breach) return 'champ_changed';
  // A comparison upgrade alone shouldn't notify every existing monitor.
  if (textUpgrade && baseline && last.last_attempt_digest===last.last_digest) return;
  if (upgraded && baseline) return 'completed';
  return last.last_attempt_digest ? 'champ_changed' : 'completed';
}
