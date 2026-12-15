import {sql,type Kysely} from 'kysely';
import type {DB} from '../db/db-types';
import {siteOrigin,SiteError} from '../site-hosting/policy';
import {getCachedQuery,hashQuery} from '../redis';

export type Measurement={label:string;unit:string;current:number;at:string;baseline?:number;previousAt?:string};
export type PerformanceReport={origin:string;live:string;measurements:Measurement[];unavailable:string[]};
type Source={site:string;org:number|null;pageSpeed?:boolean;k6?:boolean;
  grafana?:{uid:string;expression:string;label:string;unit:string}};
type RecordRow={created_at:string;metrics_json:string;users:number;duration:number};
const day=86400000;
const positive=(v:unknown):v is number=>typeof v==='number' && Number.isFinite(v) && v>0;

export function sourceFor(site:string,org:number|null) {
  try {
    const entries:Source[]=JSON.parse(process.env.DEV_METRIC_SOURCES || '[]');
    const matches=entries.filter(s=>s.site===site && s.org===org);
    return matches.length===1?matches[0]:undefined;
  } catch {return undefined;}
}

export function loadComparison(rows:RecordRow[]):Measurement|undefined {
  const latest=rows[0];
  if (!latest || !Number.isFinite(new Date(latest.created_at).getTime()) || !positive(latest.duration) || !positive(latest.users)) return;
  function p95(row:RecordRow) {
    try {
      const value=JSON.parse(row.metrics_json).http_req_duration.p95;
      return positive(value)?value:undefined;
    } catch {return;}
  }
  const current=p95(latest);
  if (!current) return;
  const before=rows.slice(1).find(row=>row.users===latest.users && row.duration===latest.duration &&
    new Date(row.created_at).getTime()<new Date(latest.created_at).getTime() && p95(row)!==undefined);
  return {label:'k6 p95 · '+latest.users+' users · '+latest.duration+' s',unit:'ms',current,
    at:latest.created_at,...(before?{baseline:p95(before),previousAt:before.created_at}:{})};
}

export function cachedScores(raw:string,origin:string,since:number) {
  const data=JSON.parse(raw)?.data?.pagespeed;
  if (!data || data.strategy!=='mobile' || new URL(data.url).href!==origin+'/' ||
      !(Date.parse(data.fetchTime)>=since && Date.parse(data.fetchTime)<=Date.now())) return [];
  return ['performance','accessibility','seo'].flatMap(key=>{
    const current=data.scores?.[key];
    // Earlier cache writers used 0 for absent categories.
    return positive(current) && current<=100?[{label:'PageSpeed mobile · '+key,unit:'/100',current,at:data.fetchTime}]:[];
  });
}

async function sample(source:NonNullable<Source['grafana']>,at:number,since:number) {
  const origin=new URL(process.env.DEV_GRAFANA_URL || '');
  const token=process.env.DEV_GRAFANA_TOKEN;
  if (!token || origin.protocol!=='https:' || origin.href!==origin.origin+'/' ||
      !/^[a-zA-Z0-9_-]{1,80}$/.test(source.uid) || typeof source.expression!=='string' ||
      !source.expression.trim() || source.expression.length>2000) throw Error();
  const response=await fetch(origin.origin+'/api/ds/query',{method:'POST',redirect:'error',cache:'no-store',
    signal:AbortSignal.timeout(7000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({from:String(at-300000),to:String(at),queries:[{refId:'A',datasource:{type:'prometheus',uid:source.uid},
      expr:source.expression,instant:true,range:false,format:'time_series',maxDataPoints:1,intervalMs:60000}]})});
  if (!response.ok || !response.body) throw Error();
  const reader=response.body.getReader();
  const chunks:Uint8Array[]=[];
  let size=0;
  for (;;) {
    const chunk=await reader.read();
    if (chunk.done) break;
    if ((size+=chunk.value.length)>65536) {await reader.cancel();throw Error();}
    chunks.push(chunk.value);
  }
  const result=JSON.parse(Buffer.concat(chunks).toString())?.results?.A;
  if (!result || result.error || result.frames?.length!==1) throw Error();
  const frame=result.frames[0];
  const columns=frame.data?.values;
  if (frame.schema?.fields?.length!==2 || frame.schema.fields[0].type!=='time' || frame.schema.fields[1].type!=='number' ||
      columns?.length!==2 || columns[0].length!==1 || columns[1].length!==1) throw Error();
  const time=columns[0][0],value=columns[1][0];
  if (!Number.isFinite(time) || time>at || time<Math.max(since,at-300000) || !Number.isFinite(value)) throw Error();
  return {value,at:new Date(time).toISOString()};
}

export async function grafanaComparison(source:NonNullable<Source['grafana']>,since:number,now=Date.now()):Promise<Measurement> {
  if (typeof source.label!=='string' || typeof source.unit!=='string') throw Error();
  const current=await sample(source,now,since);
  const before=since<=now-day?await sample(source,now-day,since).catch(()=>undefined):undefined;
  return {label:'Grafana · '+source.label.slice(0,80),unit:source.unit.slice(0,18),at:current.at,current:current.value,
    ...(before?{baseline:before.value,previousAt:before.at}:{})};
}

export async function performanceReport(db:Kysely<DB>,user:number,org:number|null,id:string):Promise<PerformanceReport> {
  const source=sourceFor(id,org);
  const project=await db.selectFrom('site_projects').select(['subdomain','live_revision','created_at','paused'])
    .where('owner_id','=',user).where('id','=',id).where('deleting','=',false).executeTakeFirst();
  if (!source || !project?.live_revision || project.paused) throw new SiteError('No authorized live metric source for this project.',403);
  const origin=siteOrigin(project.subdomain);
  const since=new Date(project.created_at).getTime();
  const measurements:Measurement[]=[],unavailable:string[]=[];
  const {rows}=await sql<{tool_name:string}>`SELECT tool_name FROM tool_configs
    WHERE is_enabled=1 AND tool_name IN ('website_analysis','load_testing')`.execute(db);
  if (source.k6===true && rows.some(r=>r.tool_name==='load_testing')) {
    const recent=await db.selectFrom('load_test_results').select(['duration','users','metrics_json','created_at'])
      .where('url','in',[origin,origin+'/']).where('created_at','>=',project.created_at)
      .orderBy('created_at','desc').limit(50).execute();
    const k6=loadComparison(recent);
    if (k6) measurements.push(k6);
    else unavailable.push('No usable k6 p95 for the latest run.');
  } else unavailable.push('k6 history is disabled or unassigned.');
  if (source.pageSpeed===true && rows.some(r=>r.tool_name==='website_analysis')) {
    // cacheQuery prefixes all writes with query:. Keep an offline Redis connection from blocking the report.
    const scores=await Promise.all([origin,origin+'/'].flatMap(url=>['a11y','noa11y'].map(async mode=>{
      let timeout:ReturnType<typeof setTimeout>|undefined;
      try {
        const raw=await Promise.race([getCachedQuery('query:website_analysis:'+hashQuery(url)+':mobile:'+mode),
          new Promise<null>(done=>{timeout=setTimeout(()=>done(null),2000);})]);
        return raw?cachedScores(raw,origin,since):[];
      } catch {return [];}
      finally {clearTimeout(timeout);}
    })));
    const best=scores.filter(s=>s.length).sort((a,b)=>Date.parse(b[0].at)-Date.parse(a[0].at))[0];
    if (best) measurements.push(...best);
    if (!best || best.length<3) unavailable.push('One or more cached mobile PageSpeed scores are unavailable.');
  } else unavailable.push('PageSpeed results are disabled or unassigned.');
  if (source.grafana) {
    try {measurements.push(await grafanaComparison(source.grafana,since));}
    catch {unavailable.push('No valid single-series Grafana reading.');}
  } else unavailable.push('No Grafana metric assigned.');
  const fresh=await db.selectFrom('site_projects').select(['live_revision','paused','subdomain'])
    .where('owner_id','=',user).where('id','=',id).where('deleting','=',false).executeTakeFirst();
  if (!fresh || fresh.paused || fresh.live_revision!==project.live_revision || fresh.subdomain!==project.subdomain)
    throw new SiteError('Live project changed. Reopen Dev.',409);
  return {origin,live:project.live_revision,measurements,unavailable};
}
