import { unwrapMarkdown } from '@/lib/task-runs/champ-urls';
import { slots } from '@/lib/task-runs/calendar';

export function nextLocal(zone:string,time:string,weekdays:boolean) {
  const now=Date.now();
  const local=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'});
  const day=(date:number)=>{
    const p=Object.fromEntries(local.formatToParts(date).map(({type,value})=>[type,value]));
    return p.year+'-'+p.month+'-'+p.day;
  };
  const next=slots(day(now)+'T'+time,zone,weekdays?'weekdays':'daily',now).next;
  return next ? day(next)+'T'+time : '';
}

// Suggestions only. Import no tool settings, saved sign-ins or connector grants.
export function draft(text:string,defaultZone:string) {
  text=unwrapMarkdown(text);
  const urls=Array.from(new Set((text.match(/https:\/\/[^\s<>"'”]+/gi) ?? []).map(url=>url.replace(/[.,;)]+$/,''))));
  const cadence=/weekdays?/i.test(text)?'weekdays':/weekly|every week\b/i.test(text)?'weekly':
    /daily|every day/i.test(text)?'daily':'once';
  const request=text.replace(/https:\/\/\S+/gi,'');
  const output=/\bmermaid\b/i.test(request)?'mermaid':/\binfo[- ]?graphics?\b/i.test(request)?'infographic':
    /podcast|audio/i.test(request)?'podcast':/spreadsheet|xlsx/i.test(request)?'xlsx':/slides|presentation|powerpoint|\bpptx?\b/i.test(request)?'slides':'report';
  const mode=/health|availability|uptime/i.test(text)?'health':'research';
  const term=text.replace(/https:\/\/[^\s<>"'”]+/gi,'').match(/["“]([^"”\n]{1,80})["”]/)?.[1] ?? '';
  const clock=text.match(/\b(?:at\s+)?([01]?\d|2[0-3])(?::([0-5]\d))?\s*([ap])\.?m\.?\b/i) ??
    text.match(/\bat\s+([01]?\d|2[0-3]):([0-5]\d)\b/i);
  const hour=clock?.[3] ? Number(clock[1])%12+(/p/i.test(clock[3])?12:0) : Number(clock?.[1] ?? 7);
  const time=String(hour).padStart(2,'0')+':'+(clock?.[2] || '00');
  let zone=defaultZone;
  const candidate=text.match(/\b(?:America|Europe|Asia|Pacific|Atlantic|Australia|Africa|Indian)\/[A-Za-z_]+/)?.[0];
  if (candidate) {
    try { zone=new Intl.DateTimeFormat('en',{timeZone:candidate}).resolvedOptions().timeZone; } catch { /* confirm in editor */ }
  }
  return {objective:text.replace(/https:\/\/\S+/gi,'').replace(/\s+/g,' ').trim().slice(0,300),term,mode,
    pages:Math.max(1,urls.length),depth:0,urls:urls.join('\n'),cadence,zone,start:nextLocal(zone,time,cadence==='weekdays'),output};
}
