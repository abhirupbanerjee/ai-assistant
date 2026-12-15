import { BrowserPolicyError } from '../browser/routing';

export type Cadence = 'once'|'daily'|'weekly'|'weekdays';
const DAY = 86_400_000;

// A civil timestamp is represented as UTC milliseconds for calendar arithmetic
// only. Sampling offsets on both sides of a transition exposes both fold times.
function calendar(zone:string) {
  if (!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(zone) || zone.length>80) throw Error();
  const format = new Intl.DateTimeFormat('en-CA',{
    timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23',
  });
  function local(instant:number) {
    const fields = Object.fromEntries(format.formatToParts(instant).map(p=>[p.type,Number(p.value)]));
    return Date.UTC(fields.year,fields.month-1,fields.day,fields.hour,fields.minute);
  }
  function resolve(wall:number) {
    const candidates = [-DAY,0,DAY].map(delta=>wall+delta-(local(wall+delta)-wall));
    return candidates.filter(t=>local(t)===wall).sort((a,b)=>a-b)[0];
  }
  return {local,resolve};
}

export function firstInstant(start:unknown, zone:unknown) {
  try {
    if (typeof zone!=='string' || typeof start!=='string' || !/^20\d\d-\d\d-\d\dT\d\d:\d\d$/.test(start)) throw Error();
    const wall = Date.parse(start+':00Z');
    if (new Date(wall).toISOString().slice(0,16)!==start) throw Error();
    const instant = calendar(zone).resolve(wall);
    if (!Number.isFinite(instant)) throw Error();
    return instant;
  } catch { throw new BrowserPolicyError('Choose a valid local time and IANA time zone. Check daylight-saving gaps.'); }
}

// Select the latest due slot and the next future slot in constant time,
// even after a long outage. Skip spring gaps and use the earlier fall instant.
export function slots(start:string, zone:string, cadence:Cadence, now:number) {
  const cal=calendar(zone);
  const base=Date.parse(start+':00Z');
  const period=(cadence==='weekly'?7:1)*DAY;
  const offset=cadence==='once'?0:Math.floor((cal.local(now)-base)/period);
  let due:number|undefined, next:number|undefined;
  for (let i=Math.max(0,offset-3);i<=(cadence==='once'?0:Math.max(0,offset)+3);i++) {
    if (cadence==='weekdays' && [0,6].includes(new Date(base+i*period).getUTCDay())) continue;
    const instant=cal.resolve(base+i*period);
    if (instant===undefined) continue;
    if (instant<=now) due=instant;
    else { next=instant; break; }
  }
  return {due,next};
}
