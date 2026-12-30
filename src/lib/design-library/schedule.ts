// This module is also bundled into the CHAMP worker. Keep it SQL-only.
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db/db-types';
export async function dispatchDesign(db: Kysely<DB>, at?: Date) {
  await sql`WITH clock AS (SELECT coalesce(${at ?? null}::timestamptz,now()) AT TIME ZONE 'America/Nassau' AS t)
    INSERT INTO design_jobs(slot,state)
    SELECT to_char(t,'YYYY-MM-DD'),'queued' FROM design_control,clock
    WHERE approved_at IS NOT NULL AND NOT paused AND weekly AND budget>0 AND search_micros>0
      AND author<>reviewer AND reviewer<>''
      AND extract(isodow FROM t)=1 AND extract(hour FROM t)>=hour
    ON CONFLICT DO NOTHING`.execute(db);
}
export function remainingSlots(day: string) {
  const d = new Date(day + 'T12:00:00Z');
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  return 1 + Math.floor((last - d.getUTCDate()) / 7);
}
export type Database = Kysely<DB>;
