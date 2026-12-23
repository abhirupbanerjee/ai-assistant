import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';

export async function migrateRetentionCleanup(db: Kysely<DB>) {
  // Runs are historical records. Deleting a user or thread must not erase a
  // confirmed operation or cascade away its pending storage work.
  await sql`
    CREATE TABLE IF NOT EXISTS retention_runs (
      id uuid PRIMARY KEY, scope integer NOT NULL CHECK(scope>0), workspace text NOT NULL,
      actor_id integer NOT NULL, actor text NOT NULL, mode text NOT NULL CHECK(mode IN ('early','normal')),
      revision integer NOT NULL, days integer NOT NULL, grace_until timestamptz,
      created timestamptz NOT NULL DEFAULT now(), expires timestamptz NOT NULL DEFAULT now()+interval '5 minutes',
      confirmed timestamptz, updated timestamptz NOT NULL DEFAULT now(), reason text, counts jsonb NOT NULL DEFAULT '{}',
      state text NOT NULL DEFAULT 'preview' CHECK(state IN ('preview','queued','running','completed','stopped')),
      deleted integer NOT NULL DEFAULT 0, skipped integer NOT NULL DEFAULT 0, failed integer NOT NULL DEFAULT 0,
      message text NOT NULL DEFAULT '', retries integer NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS retention_active_scope ON retention_runs(scope)
      WHERE state IN ('queued','running');
    CREATE INDEX IF NOT EXISTS retention_recent_run ON retention_runs(scope,confirmed DESC) WHERE confirmed IS NOT NULL;
    CREATE INDEX IF NOT EXISTS retention_expiry ON retention_runs(expires) WHERE state='preview';
    CREATE TABLE IF NOT EXISTS retention_items (
      run_id uuid NOT NULL REFERENCES retention_runs(id) ON DELETE CASCADE,
      thread text NOT NULL, owner_id integer NOT NULL, snapshot jsonb NOT NULL,
      -- Email is set only after deletion. These rows are the durable file cleanup queue.
      email text, attempts integer NOT NULL DEFAULT 0, retry_at timestamptz NOT NULL DEFAULT now(),
      lease uuid, PRIMARY KEY(run_id,thread)
    );
    CREATE INDEX IF NOT EXISTS retention_pending_items ON retention_items(run_id,thread) WHERE email IS NULL;
    CREATE INDEX IF NOT EXISTS retention_files_due ON retention_items(retry_at) WHERE email IS NOT NULL;
  `.execute(db);
}
