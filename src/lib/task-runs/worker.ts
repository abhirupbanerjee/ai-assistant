import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Kysely, PostgresDialect, sql } from 'kysely';
import { Pool } from 'pg';
import type { DB } from '../db/db-types';
import { expire, runOne, type ReadPage } from './engine';
import { dispatchAudio } from './champ-audio';
import { dispatchEvent, dispatchDue } from './scheduler';
import { parseOutcome } from './definition';

const read: ReadPage = async (url,term,signal,discover,checkFragments) => {
  const nonce = randomUUID();
  const response = await fetch(new URL('/public-read',process.env.BROWSER_WORKER_URL),{
    method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(25000)]),
    headers:{authorization:'Bearer '+process.env.BROWSER_WORKER_SHARED_SECRET,'content-type':'application/json'},
    body:JSON.stringify({url,term,nonce,discover,checkFragments}),
  });
  if (!response.ok) return {status:response.status >= 500 ? 'retry':'failed'};
  return parseOutcome(await response.json(),nonce);
};

// The application owns all migrations. This process needs no chat session,
// Redis access, signing secret, model credentials or filesystem persistence.
async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString || !process.env.BROWSER_WORKER_URL || (process.env.BROWSER_WORKER_SHARED_SECRET?.length ?? 0)<16) {
    throw Error('Missing worker configuration');
  }
  const db = new Kysely<DB>({dialect:new PostgresDialect({
    pool:new Pool({connectionString,max:3,connectionTimeoutMillis:5000,statement_timeout:10000}),
  })});
  const worker=randomUUID();
  const shutdown=new AbortController();
  process.once('SIGTERM',()=>shutdown.abort());
  process.once('SIGINT',()=>shutdown.abort());
  let lastPulse=0;
  try {
    while (!shutdown.signal.aborted) {
      let delay=1500;
      try {
        if (Date.now()-lastPulse>10000) {
          await sql`INSERT INTO task_worker_status(id,seen_at) VALUES (1,now())
            ON CONFLICT(id) DO UPDATE SET seen_at=now()`.execute(db);
          await expire(db);
          lastPulse=Date.now();
          try { await dispatchEvent(db); }
          catch { console.error('[Task worker] Connector check failed.'); }
          try { await dispatchAudio(db); }
          catch { console.error('[Task worker] Audio check failed.'); }
        }
        // Keep scheduled admission independent of the success of page reads.
        try {
          for (let n=0;n<10 && !shutdown.signal.aborted;n++) {
            if (!await dispatchDue(db)) break;
            delay=100;
          }
        } catch { console.error('[Task worker] Schedule check failed. Retrying.'); }
        if (await runOne(db,worker,read,shutdown.signal)) delay=100;
      } catch {
        console.error('[Task worker] Queue unavailable. Retrying.');
        delay=5000;
      }
      await sleep(delay,undefined,{signal:shutdown.signal}).catch(()=>{});
    }
  } finally { await db.destroy(); }
}

main().catch(()=>{console.error('[Task worker] Startup failed. Check configuration.'); process.exitCode=1; });
