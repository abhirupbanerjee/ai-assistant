import { seeds } from './story-guidance';
import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { Blocked, guard, type Lease } from './budget';

import { packs, density } from './catalog';
import { referenceLayouts } from './examples';
import { audit } from './store';
import type { Database } from './schedule';

export async function claim(db: Database) {
  return db.transaction().execute(async (tx) => {
    const lock = await sql<{ ok: boolean }>`SELECT pg_try_advisory_xact_lock(16422,642) ok`.execute(tx);
    if (!lock.rows[0].ok) return;
    await sql`UPDATE design_jobs SET state='failed',ended=now(),detail='Lease expired',request=request - 'brief'
      WHERE state='running' AND started<now()-interval '45 minutes'`.execute(tx);
    await sql`UPDATE design_jobs SET state='skipped',ended=now(),detail='Expired slot',request=request - 'brief'
      WHERE state='queued' AND queued<now()-interval '24 hours'`.execute(tx);
    return (
      await sql<Lease>`UPDATE design_jobs SET started=now(),state='running',lease=${randomUUID()}::uuid
      WHERE slot=(SELECT slot FROM design_jobs WHERE state='queued' ORDER BY queued LIMIT 1 FOR UPDATE SKIP LOCKED)
      AND NOT EXISTS(SELECT 1 FROM design_jobs WHERE state='running') RETURNING slot,lease,request`.execute(tx)
    ).rows[0];
  });
}
export async function runOne(
  db: Database,
  signal: AbortSignal,
  convert?: (b: Buffer) => Promise<Buffer>,
  provider?: import('./research').Provider,
) {
  const job = await claim(db);
  if (!job) return;
  let state = 'completed',
    detail = '';
  try {
    await db.transaction().execute((tx) => guard(tx, job));
    await sql`DELETE FROM design_signals WHERE at<now()-interval '28 days' OR EXISTS(SELECT 1 FROM project_chats WHERE thread=design_signals.thread_id)`.execute(
      db,
    );
    if (job.slot.startsWith('pilot-')) {
      const { buildPilot } = await import('./certify');
      const galleryOnly = job.slot.startsWith('pilot-gallery-');
      const { files, answers, digests } = await buildPilot({ signal, convert }, galleryOnly);
      await db.transaction().execute(async (tx) => {
        const { config } = await guard(tx, job);
        if (galleryOnly && !config.approved_at) throw new Blocked('Pilot approval required');
        if (!galleryOnly && config.approved_at) throw new Blocked('Pilot already approved');
        for (const f of files)
          await sql`INSERT INTO design_samples(key,file,mime)
          VALUES(${f.key},${f.file},${f.mime}) ON CONFLICT(key) DO UPDATE SET file=excluded.file,mime=excluded.mime`.execute(
            tx,
          );
        if (galleryOnly) {
          await audit(tx, 'System', 'gallery refreshed', { slot: job.slot, digests });
          return;
        }
        await sql`UPDATE design_control SET pilot=${JSON.stringify({ slot: job.slot, digests })}::jsonb,
          answers=${JSON.stringify(answers)}::jsonb`.execute(tx);
        await audit(tx, 'System', 'pilot rendered', { slot: job.slot, digests });
      });
      const count = packs.reduce((n, p) => n + referenceLayouts(p.layouts).length, 0);
      detail = galleryOnly
        ? `${count} previews and ${seeds.length} storytelling examples refreshed`
        : `${count * density.length} technical checks and ${count} controls plus ${seeds.length} story examples rendered`;
    } else detail = await (await import('./research')).research(db, job, signal, provider, convert);
  } catch (error) {
    state = error instanceof Blocked ? 'skipped' : 'failed';
    detail = error instanceof Blocked ? error.message : 'Render, provider or schema check failed';
  }
  await sql`UPDATE design_jobs SET state=${state},detail=${detail},ended=now(),request=request - 'brief'
    WHERE slot=${job.slot} AND lease=${job.lease} AND state='running'`.execute(db);
  return { state, detail };
}
export function startDesignWorker(db: Database) {
  const stop = new AbortController();
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const waiting = (
        await sql`SELECT 1 FROM design_jobs WHERE state='queued' OR
        (state='running' AND started<now()-interval '45 minutes') LIMIT 1`.execute(db)
      ).rows.length;
      if (waiting) await runOne(db, AbortSignal.any([stop.signal, AbortSignal.timeout(2400000)]));
    } catch {
      console.error('[Design library] Work queue unavailable');
    } finally {
      busy = false;
    }
  }, 30000);
  timer.unref();
  return () => {
    clearInterval(timer);
    stop.abort();
  };
}
