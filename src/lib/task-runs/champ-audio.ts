import { spawn } from 'node:child_process';
import { sql } from 'kysely';
import { getReport, type Report } from './champ-read';
import { finding } from './champ-report';
import type { Store } from './store';

export function script(report:Report) {
  const lines=['Your Champ briefing.',report.brief.objective,
    report.coverage==='partial'?'Some sources could not be read.':'All selected pages were checked.'];
  report.sources.forEach(({evidence:e},i)=>{
    lines.push('Source '+(i+1)+', '+new URL(e.url).hostname+'.',e.comparison || '',e.title || e.heading || '',finding(e));
  });
  lines.push('See your private written report for links and check times.');
  return lines.join(' ').replace(/[\x00-\x1f<>[\]]/g,' ').split(/\s+/).slice(0,700).join(' ');
}

// No shell, network requests or temporary files. Cap mono 22.05 kHz PCM at five minutes.
export function narrate(text:string):Promise<Buffer> {
  return new Promise((resolve,reject)=>{
    const child=spawn('espeak-ng',['--stdout','--stdin','-s','155'],{
      timeout:12000,stdio:['pipe','pipe','ignore'],env:{NODE_ENV:process.env.NODE_ENV,PATH:process.env.PATH,LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH,
        ESPEAK_DATA_PATH:process.env.ESPEAK_DATA_PATH},
    });
    const chunks:Buffer[]=[];
    let left=44+22050*2*300;
    child.on('error',reject);
    child.stdin.on('error',reject);
    child.stdout.on('data',(chunk:Buffer)=>{
      const part=chunk.subarray(0,left);
      chunks.push(part);
      left-=part.length;
      if (!left) child.kill();
    });
    child.on('close',code=>{
      const wav=Buffer.concat(chunks);
      if ((code!==0 && left) || wav.length<=44 || wav.toString('ascii',0,4)!=='RIFF' ||
          wav.toString('ascii',36,40)!=='data') return reject(Error('Speech unavailable'));
      wav.writeUInt32LE(wav.length-8,4);
      wav.writeUInt32LE(wav.length-44,40);
      resolve(wav);
    });
    child.stdin.end(text);
  });
}

export async function dispatchAudio(db:Store,speak=narrate) {
  const {rows:[item]}=await sql<{run_id:string;user_id:number;lease:string}>`WITH picked AS (
    SELECT c.run_id,r.user_id FROM champ_reports c JOIN task_runs r ON r.id=c.run_id
    WHERE c.audio_state='pending' AND c.expires_at>now() AND (c.lease_until IS NULL OR c.lease_until<=now())
    ORDER BY c.expires_at LIMIT 1 FOR UPDATE OF c SKIP LOCKED)
    UPDATE champ_reports c SET lease_until=now()+interval '60 seconds' FROM picked p WHERE c.run_id=p.run_id
    RETURNING c.run_id,p.user_id,c.lease_until::text lease`.execute(db);
  if (!item) return false;
  let audio:Buffer|null=null;
  try {
    const report=await getReport(db,item.user_id,item.run_id);
    const bytes=await speak(script(report));
    await getReport(db,item.user_id,item.run_id);
    audio=bytes;
  } catch { /* Keep the written report available. */ }
  await sql`UPDATE champ_reports SET audio=${audio},audio_state=${audio?'ready':'failed'},lease_until=NULL
    WHERE run_id=${item.run_id} AND lease_until=${item.lease}::timestamptz AND expires_at>now()`.execute(db);
  return true;
}
