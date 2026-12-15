import { purgeTaskRuns } from './task-run-migration';
import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';

export async function migrateBrowserSessions(database: Kysely<DB>) {
  // Preserve explicit choices and backfill pilot defaults on older installations.
  await sql`UPDATE tool_configs
    SET config_json = ('{"readOnly":true,"autoEnabled":true}'::jsonb || config_json::jsonb)::text
    WHERE tool_name = 'browser_task_start'
      AND NOT (config_json::jsonb ?& ARRAY['readOnly','autoEnabled'])`.execute(database);

  // Browser sessions (remote browser sidecar). Records persist the checkpoint
  // state machine; the live Playwright context lives only in the worker.
  await sql`
    CREATE TABLE IF NOT EXISTS browser_sessions (
      id                 TEXT PRIMARY KEY,
      user_id            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      thread_id          TEXT,
      task               TEXT,
      worker_session_id  TEXT,
      state              TEXT NOT NULL DEFAULT 'created',
      current_url        TEXT,
      page_title         TEXT,
      pending_checkpoint TEXT,
      last_aria_json     TEXT,
      allowlist_json     TEXT,
      created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at         TIMESTAMPTZ,
      terminated_at      TIMESTAMPTZ
    )
  `.execute(database);
  await sql`CREATE INDEX IF NOT EXISTS browser_sessions_user_id_idx ON browser_sessions (user_id)`.execute(database);
  await sql`CREATE INDEX IF NOT EXISTS browser_sessions_thread_id_idx ON browser_sessions (thread_id)`.execute(database);
  await sql`CREATE INDEX IF NOT EXISTS browser_sessions_expires_at_idx ON browser_sessions (expires_at)`.execute(database);
  // Backfill for databases where the table pre-existed before the `task` column.
  await sql`ALTER TABLE browser_sessions ADD COLUMN IF NOT EXISTS task TEXT`.execute(database);
  await sql`ALTER TABLE browser_sessions
    ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'cloud',
    ADD COLUMN IF NOT EXISTS organization_id INTEGER,
    ADD COLUMN IF NOT EXISTS profile_id UUID,
    ADD COLUMN IF NOT EXISTS grant_id TEXT,
    ADD COLUMN IF NOT EXISTS route_reason TEXT`.execute(database);
  // Preserve the binding after deletion. A cleared profile must never turn a
  // stale session into an unrestricted, ordinary cloud session.
  await sql`
    CREATE TABLE IF NOT EXISTS browser_profiles (
      id UUID PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      organization_id INTEGER REFERENCES organizations(id) ON DELETE CASCADE,
      origin TEXT NOT NULL, encrypted TEXT, consent_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL,
      CHECK ((encrypted IS NULL) = (consent_at IS NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS browser_profiles_site ON browser_profiles(user_id,coalesce(organization_id,0),origin);
    CREATE INDEX IF NOT EXISTS browser_profiles_expiry ON browser_profiles(expires_at);
    CREATE INDEX IF NOT EXISTS browser_sessions_profile ON browser_sessions(profile_id) WHERE profile_id IS NOT NULL;
  `.execute(database);
  await sql`CREATE TABLE IF NOT EXISTS browser_audit (
    id BIGSERIAL PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    user_id INTEGER NOT NULL, organization_id INTEGER, provider TEXT NOT NULL,
    session_id TEXT, action TEXT NOT NULL, outcome TEXT NOT NULL, origin TEXT,
    elapsed_ms INTEGER NOT NULL DEFAULT 0
  )`.execute(database);
  await sql`CREATE TABLE IF NOT EXISTS browser_daily_usage (
    bucket INTEGER NOT NULL, day DATE NOT NULL, starts INTEGER NOT NULL, cents BIGINT NOT NULL,
    PRIMARY KEY (bucket, day)
  )`.execute(database);
  await sql`CREATE INDEX IF NOT EXISTS browser_sessions_org_state ON browser_sessions(organization_id, state)`.execute(database);
  await sql`CREATE INDEX IF NOT EXISTS browser_audit_time ON browser_audit(created_at)`.execute(database);
}

export async function purgeBrowserHistory(db: Kysely<DB>, days: number) {
  await purgeTaskRuns(db, days);
  await sql`DELETE FROM browser_profiles p WHERE expires_at<=now() OR
    (encrypted IS NULL AND created_at<now()-interval '1 minute' AND NOT EXISTS (
      SELECT 1 FROM browser_sessions s WHERE s.profile_id=p.id AND s.expires_at>now()
        AND s.state NOT IN ('terminated','expired','completed','error')))`.execute(db);
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  await sql`DELETE FROM browser_audit WHERE created_at < ${cutoff}`.execute(db);
  await sql`DELETE FROM browser_sessions WHERE
    (state IN ('expired','terminated','completed','error') AND updated_at < ${cutoff})
    OR expires_at < ${cutoff}`.execute(db);
  await sql`DELETE FROM browser_daily_usage WHERE day < (now() AT TIME ZONE 'UTC')::date`.execute(db);
}

/** Run per application process, including during periods without dashboard visits. */
export async function purgeExpiredBrowserData(db: Kysely<DB>) {
  const row = await db.selectFrom('tool_configs').select('config_json')
    .where('tool_name','=','browser_task_start').executeTakeFirst();
  const days = row && JSON.parse(row.config_json).retentionDays;
  await purgeBrowserHistory(db, Number.isSafeInteger(days) && days >= 1 && days <= 365 ? days : 30);
}
