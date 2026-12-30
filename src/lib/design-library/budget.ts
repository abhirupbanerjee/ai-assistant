import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { control } from './store';
import type { Database } from './schedule';
import { researchCap, researchStartMicros } from './limits';

export class Blocked extends Error {}
export type Lease = { slot: string; lease: string; request?: unknown };
export async function spending(db: Database) {
  const {
    rows: [row],
  } = await sql<{ month: string; spent: string; pending: string }>`
    WITH clock AS (SELECT to_char(now() AT TIME ZONE 'America/Nassau','YYYY-MM') m)
    SELECT m AS month, coalesce(sum(actual),0) AS spent,
      coalesce(sum(reserved) FILTER (WHERE actual IS NULL),0) AS pending
    FROM clock LEFT JOIN design_ledger ON month=m GROUP BY m`.execute(db);
  return { month: row.month, spent: Number(row.spent), pending: Number(row.pending) };
}
export async function guard(tx: Database, job: Lease) {
  const config = await control(tx, true);
  const row = (
    await sql<{
      allowance: string | null;
      manual: boolean;
    }>`SELECT allowance,request->>'mode'='manual' AS manual FROM design_jobs WHERE slot=${job.slot}
    AND lease=${job.lease}::uuid AND state='running' FOR UPDATE`.execute(tx)
  ).rows[0];
  if (!row) throw new Blocked('Lease expired');
  if (
    !job.slot.startsWith('pilot-') &&
    (config.paused || (!row.manual && !config.weekly) || !config.approved_at)
  )
    throw new Blocked('Paused');
  // Recheck under the control-row lock, including jobs queued before the
  // threshold was crossed. A started run may complete up to its hard cap.
  if (!job.slot.startsWith('pilot-') && row.allowance === null) {
    const { spent, pending } = await spending(tx);
    if (spent + pending >= Math.min(researchStartMicros, researchCap(config.budget)))
      throw new Blocked('Monthly research start threshold reached');
  }
  return { config, row };
}
// USD microdollars. Reserve before the request, including all output tokens.
// A timeout or missing usage keeps the full reservation charged to its month.
export async function reserve(db: Database, job: Lease, operation: string, max: number) {
  if (!Number.isSafeInteger(max) || max < 1) throw new Blocked('Missing price');
  return db.transaction().execute(async (tx) => {
    const { config, row } = await guard(tx, job);
    const { month, spent, pending } = await spending(tx);
    const pilot = job.slot.startsWith('pilot-');
    if (!pilot && !job.slot.startsWith(month)) throw new Blocked('Expired month');
    const available = researchCap(config.budget) - spent - pending;
    const allowance = Number(row.allowance ?? available);
    const used = (
      await sql<{ total: string }>`SELECT coalesce(sum(coalesce(actual,reserved)),0) total
      FROM design_ledger WHERE slot=${job.slot}`.execute(tx)
    ).rows[0];
    if (max > available || max + Number(used.total) > allowance) throw new Blocked('Budget exhausted');
    const receipt = randomUUID();
    await sql`UPDATE design_jobs SET allowance=${allowance} WHERE slot=${job.slot}`.execute(tx);
    await sql`INSERT INTO design_ledger(receipt,month,slot,operation,reserved)
      VALUES(${receipt},${month},${job.slot},${operation},${max})`.execute(tx);
    return receipt;
  });
}
export async function settle(db: Database, receipt: string, cost: number) {
  if (!Number.isSafeInteger(cost) || cost < 0) throw new Blocked('Missing usage');
  const paid = await sql`UPDATE design_ledger SET actual=${cost}
    WHERE receipt=${receipt} AND actual IS NULL AND reserved>=${cost} RETURNING receipt`.execute(db);
  if (!paid.rows.length) throw new Blocked('Invalid charge');
}
