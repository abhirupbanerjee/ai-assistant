import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { z } from 'zod';
import { Blocked, spending } from './budget';
import { researchCap, researchStartMicros } from './limits';
import { bind, libraryId, starterId, type Entry } from './definitions';
import { transfer, validateTransfer } from './exchange';
import { builtins, type Settings } from './store';
import type { Database } from './schedule';

export const manual = z
  .object({
    mode: z.literal('manual'),
    brief: z.string().trim().min(8).max(1200),
    baseId: starterId,
    proposal: transfer.optional(),
    revise: z.string().regex(libraryId).optional(),
    storyboardOnly: z.boolean().default(false),
  })
  .strict();
export const requestSchema = z.union([
  manual.extend({ author: z.string(), reviewer: z.string() }),
  z.object({ mode: z.literal('weekly') }).strict(),
]);
export const reviewCommand = z
  .object({
    action: z.literal('catalogue'),
    id: z.string().regex(libraryId),
    version: z.number().int().positive(),
    decision: z.enum(['publish', 'reject', 'restore', 'disable']),
  })
  .strict();

// Called with design_control locked by the super-admin route.
export async function queueManual(tx: Database, c: Settings, request: z.infer<typeof manual>) {
  if (
    !c.approved_at ||
    c.paused ||
    (!request.proposal && !c.search_micros) ||
    !c.catalogue_author ||
    !c.catalogue_reviewer ||
    c.catalogue_author === c.catalogue_reviewer
  )
    throw new Blocked('Check pilot approval, pause, model choices and search price');
  const { month, spent, pending } = await spending(tx);
  if (spent + pending >= Math.min(researchStartMicros, researchCap(c.budget)))
    throw new Blocked('Monthly research start threshold reached');
  if ((await sql`SELECT 1 FROM design_jobs WHERE state IN ('queued','running')`.execute(tx)).rows.length)
    throw new Blocked('A run is already scheduled');
  if (!(await builtins(tx)).some((d) => d.id === request.baseId))
    throw new Blocked('Base template unavailable');
  if (
    request.revise &&
    !(
      await sql`SELECT 1 FROM design_catalogue WHERE id=${request.revise} AND status='published'
   AND definition->>'baseId'=${request.baseId} AND NOT EXISTS (SELECT 1 FROM design_catalogue WHERE id=${request.revise} AND status='pending')`.execute(
        tx,
      )
    ).rows.length
  )
    throw new Blocked('Choose a published version without a pending draft');
  if (request.proposal) {
    const live = request.revise
      ? (
          await sql<Entry>`SELECT id,version,definition FROM design_catalogue WHERE id=${request.revise} AND status='published'`.execute(
            tx,
          )
        ).rows[0]
      : undefined;
    try {
      validateTransfer(request.proposal, request.baseId, request.revise, await builtins(tx), live);
    } catch {
      throw new Blocked('Unsupported design or stale version. Export the current template again.');
    }
  }
  const slot = month + '-manual-' + randomUUID();
  await sql`INSERT INTO design_jobs(slot,state,request) VALUES(${slot},'queued',${JSON.stringify({ ...request, author: c.catalogue_author, reviewer: c.catalogue_reviewer })}::jsonb)`.execute(
    tx,
  );
  return slot;
}
export async function decide(tx: Database, { id, version, decision }: z.infer<typeof reviewCommand>) {
  const row = (
    await sql<
      Entry & { status: string }
    >`SELECT * FROM design_catalogue WHERE id=${id} AND version=${version} FOR UPDATE`.execute(tx)
  ).rows[0];
  const allowed = {
    publish: ['pending'],
    reject: ['pending'],
    restore: ['retired', 'disabled'],
    disable: ['published'],
  };
  if (!row || !allowed[decision].includes(row.status))
    throw new Blocked('Version or status changed. Refresh and retry.');
  const status = decision === 'reject' ? 'rejected' : decision === 'disable' ? 'disabled' : 'published';
  if (status === 'published') {
    try {
      bind(row, await builtins(tx));
    } catch {
      throw new Blocked('Unsupported definition or template dependency changed');
    }
    await sql`UPDATE design_catalogue SET status='retired' WHERE id=${id} AND status='published'`.execute(tx);
  }
  await sql`UPDATE design_catalogue SET status=${status} WHERE id=${id} AND version=${version}`.execute(tx);
}
