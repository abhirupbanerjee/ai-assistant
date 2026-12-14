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
    ADD COLUMN IF NOT EXISTS grant_id TEXT,
    ADD COLUMN IF NOT EXISTS route_reason TEXT`.execute(database);
  await sql`CREATE TABLE IF NOT EXISTS browser_audit (
    id BIGSERIAL PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    user_id INTEGER NOT NULL, organization_id INTEGER, provider TEXT NOT NULL,
    session_id TEXT, action TEXT NOT NULL, outcome TEXT NOT NULL, origin TEXT,
    elapsed_ms INTEGER NOT NULL DEFAULT 0
  )`.execute(database);
  await sql`CREATE INDEX IF NOT EXISTS browser_audit_time ON browser_audit(created_at)`.execute(database);
}
