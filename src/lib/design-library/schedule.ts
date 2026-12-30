// This module is also bundled into the CHAMP worker. Keep it SQL-only.
import { sql, type Kysely } from 'kysely';
import { researchStartMicros } from './limits';
import type { DB } from '../db/db-types';
// Standalone workers and restart policies can bypass Compose dependencies.
export async function designReady(db: Kysely<DB>) {
  const { rows } = await sql<{ready: boolean}>`SELECT
    to_regclass('design_control') IS NOT NULL AND to_regclass('design_jobs') IS NOT NULL
    AND to_regclass('design_catalogue') IS NOT NULL AND to_regclass('design_ledger') IS NOT NULL AND to_regclass('design_stories') IS NOT NULL AS ready`.execute(db);
  return rows[0]?.ready === true;
}

export async function dispatchDesign(db: Kysely<DB>, at?: Date) {
  if (!(await designReady(db))) return;
  await sql`WITH clock AS (SELECT coalesce(${at ?? null}::timestamptz,now()) AT TIME ZONE 'America/Nassau' AS t)
    INSERT INTO design_jobs(slot,state,request)
    SELECT to_char(t,'YYYY-MM-DD'),'queued',
      CASE WHEN catalogue_weekly THEN jsonb_build_object('mode','weekly') END FROM design_control,clock
    WHERE approved_at IS NOT NULL AND NOT paused AND weekly AND budget>0 AND search_micros>0
      AND (SELECT coalesce(sum(coalesce(actual,reserved)),0) FROM design_ledger
           WHERE month=to_char(clock.t,'YYYY-MM')) < least(budget::bigint*10000, ${researchStartMicros})
      AND CASE WHEN catalogue_weekly THEN catalogue_author<>catalogue_reviewer AND catalogue_reviewer<>''
        ELSE author<>reviewer AND reviewer<>'' END
      AND extract(isodow FROM t)=1 AND extract(hour FROM t)>=hour
    ON CONFLICT DO NOTHING`.execute(db);
}
export type Database = Kysely<DB>;
