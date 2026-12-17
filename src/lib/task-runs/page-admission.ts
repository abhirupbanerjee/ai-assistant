import { sql } from 'kysely';
import { reserveStart } from '../browser/admission';
import { BrowserPolicyError } from '../browser/routing';
import type { Settings } from '../browser/settings';
import { checkBudget, type Store, type Owner } from './store';

export async function lockPageBudget(tx: Store, scope: Owner) {
  await sql`SELECT pg_advisory_xact_lock(72825,${scope.user_id})`.execute(tx);
  await sql`SELECT pg_advisory_xact_lock(72822,${scope.organization_id ?? -scope.user_id})`.execute(tx);
}

// Caller holds the user and organisation locks. Preview leases participate in
// the same concurrency limits without creating a schedule, report or alert.
export async function admitPage(tx: Store, scope: Owner, config: Settings, policyRevision: string) {
  const { user_id: user, organization_id: org } = scope;
  const {
    rows: [busy],
  } = await sql<{ full: boolean }>`SELECT count(*) FILTER (WHERE user_id=${user})>=1 OR
      count(*) FILTER (WHERE coalesce(organization_id,-user_id)=${org ?? -user})>=${config.backgroundConcurrency}
      AS full FROM (
        SELECT user_id,organization_id FROM task_runs WHERE state='running' AND lease_until>clock_timestamp()
        UNION ALL SELECT user_id,organization_id FROM champ_url_tests WHERE lease_until>clock_timestamp()
      ) active`.execute(tx);
  if (busy.full) throw new BrowserPolicyError('Background concurrency limit reached. Try again shortly.');
  await checkBudget(tx, scope, config, 1);
  await reserveStart(tx, user, org, 'background', policyRevision);
  await sql`INSERT INTO task_user_usage(user_id,day,starts,cents)
    VALUES (${user},(now() AT TIME ZONE 'UTC')::date,1,${config.cloudStartCents})
    ON CONFLICT (user_id,day) DO UPDATE SET starts=task_user_usage.starts+1,cents=task_user_usage.cents+excluded.cents`.execute(
    tx,
  );
}
