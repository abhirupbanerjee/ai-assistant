import { sql, type Kysely } from 'kysely';
import type { DB } from '../db/db-types';
import { SiteError } from '../site-hosting/policy';
import { settings } from './settings';
import { BrowserPolicyError } from './routing';
import { browserSettings } from './access';

// Lock the budget and insert the session in the same transaction. Users with
// no organization get individual buckets. No page or conversation data here.
export async function reserveStart(db: Kysely<DB>, userId: number, org: number | null,
  kind: 'cloud' | 'desktop' | 'review' | 'background', revision?: string) {
  const bucket = org === null ? -userId : org;
  await sql`SELECT pg_advisory_xact_lock(72822, ${bucket})`.execute(db);
  const current = await browserSettings(db);
  if (revision && current.revision !== revision) throw new BrowserPolicyError('Browser settings changed. Try again.');
  const config = settings(current.start?.config ?? {});
  if (kind === 'review') {
    if (!config.responsiveReview || !config.cloudEnabled || !config.screenshotEnabled || current.next?.config.screenshotEnabled === false) throw new SiteError('LAYOUT_REVIEW_DISABLED', 403);
  } else {
    const count = await db.selectFrom('browser_sessions')
      .where('state','in',['created','observing','needs_form_input','takeover','final_confirm'])
      .where(eb => eb.or([eb('expires_at','is',null), eb('expires_at','>',new Date().toISOString())]))
      .where(eb => org === null ? eb.and([eb('organization_id','is',null), eb('user_id','=',userId)]) : eb('organization_id','=',org))
      .select(({fn}) => fn.countAll().as('n')).executeTakeFirstOrThrow();
    const { rows: [jobs] } = await sql<{n:string}>`SELECT count(*) AS n FROM (
      SELECT organization_id,user_id FROM task_runs WHERE state='running' AND lease_until>clock_timestamp()
      UNION ALL SELECT organization_id,user_id FROM champ_url_tests WHERE lease_until>clock_timestamp()
    ) active WHERE
        (CASE WHEN organization_id IS NULL THEN -user_id ELSE organization_id END)=${bucket}`.execute(db);
    if (Number(count.n) + Number(jobs.n) >= config.concurrentSessions) throw new BrowserPolicyError('Browser concurrency limit reached.');
  }
  const cost = kind === 'desktop' ? 0 : config.cloudStartCents;
  const { rows } = await sql`INSERT INTO browser_daily_usage AS usage (bucket, day, starts, cents)
    VALUES (${bucket}, (now() AT TIME ZONE 'UTC')::date, 1, ${cost})
    ON CONFLICT (bucket, day) DO UPDATE SET starts = usage.starts + 1, cents = usage.cents + excluded.cents
    RETURNING starts, cents`.execute(db);
  const { starts, cents } = rows[0] as {starts:number; cents:string};
  if (starts > config.dailyStarts || (kind !== 'desktop' && config.dailyBudgetCents && Number(cents) > config.dailyBudgetCents)) {
    throw new BrowserPolicyError('Daily browser quota reached.');
  }
  return current.revision;
}
