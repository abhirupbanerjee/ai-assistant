import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';

// A foreground plan can supply provenance, never execution authority. Background
// steps live separately so legacy timeout/skip recovery cannot mutate them.
export async function migrateTaskRuns(db: Kysely<DB>) {
  await sql`
    CREATE TABLE IF NOT EXISTS task_worker_status (
      id integer PRIMARY KEY CHECK (id=1), seen_at timestamptz NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_runs (
      id uuid PRIMARY KEY,
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      organization_id integer REFERENCES organizations(id) ON DELETE CASCADE,
      thread_id text NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      source_plan_id text REFERENCES task_plans(id) ON DELETE SET NULL,
      request_id uuid NOT NULL,
      definition jsonb NOT NULL,
      revision text NOT NULL,
      state text NOT NULL DEFAULT 'queued' CHECK (state IN
        ('queued','running','recovering','waiting_for_user','paused','completed','failed','cancelled')),
      next_step integer NOT NULL DEFAULT 0,
      attempts integer NOT NULL DEFAULT 0,
      launches integer NOT NULL DEFAULT 0,
      cents integer NOT NULL DEFAULT 0,
      generation integer NOT NULL DEFAULT 0,
      lease_owner uuid,
      lease_until timestamptz,
      reason text,
      ready_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deadline timestamptz NOT NULL DEFAULT now() + interval '30 minutes',
      UNIQUE(user_id,request_id),
      CHECK ((state='running') = (lease_owner IS NOT NULL AND lease_until IS NOT NULL))
    );
    CREATE TABLE IF NOT EXISTS task_schedules (
      id uuid PRIMARY KEY, request_id uuid NOT NULL,
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      organization_id integer REFERENCES organizations(id) ON DELETE CASCADE,
      thread_id text NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      definition jsonb NOT NULL, revision text NOT NULL,
      cadence text NOT NULL CHECK (cadence IN ('once','daily','weekly','weekdays','event')),
      local_start text NOT NULL, zone text NOT NULL, catch_up boolean NOT NULL,
      state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','disabled','finished','blocked')),
      generation integer NOT NULL DEFAULT 0, next_at timestamptz,
      last_success timestamptz, last_digest text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(user_id, request_id)
    );
    CREATE INDEX IF NOT EXISTS task_schedules_owner ON task_schedules(user_id,organization_id,state);
    CREATE INDEX IF NOT EXISTS task_schedules_due ON task_schedules(next_at) WHERE state='active';
    ALTER TABLE task_runs ADD COLUMN IF NOT EXISTS schedule_id uuid REFERENCES task_schedules(id) ON DELETE SET NULL;
    ALTER TABLE task_runs ADD COLUMN IF NOT EXISTS occurrence timestamptz;
    CREATE UNIQUE INDEX IF NOT EXISTS task_occurrence ON task_runs(schedule_id, occurrence) WHERE schedule_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS task_no_overlap ON task_runs(schedule_id)
      WHERE schedule_id IS NOT NULL AND state NOT IN ('completed','cancelled','failed');
    CREATE TABLE IF NOT EXISTS task_alerts (
      id bigserial PRIMARY KEY, delivery_key text UNIQUE NOT NULL,
      run_id uuid REFERENCES task_runs(id) ON DELETE CASCADE,
      schedule_id uuid REFERENCES task_schedules(id) ON DELETE CASCADE,
      kind text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), read_at timestamptz,
      CHECK (num_nonnulls(run_id,schedule_id)=1)
    );
    DO $$ BEGIN
      IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='task_schedules'::regclass
        AND conname='task_schedules_cadence_check' AND pg_get_constraintdef(oid) NOT LIKE '%weekdays%') THEN
        ALTER TABLE task_schedules DROP CONSTRAINT task_schedules_cadence_check;
        ALTER TABLE task_schedules ADD CHECK (cadence IN ('once','daily','weekly','weekdays','event'));
      END IF;
    END $$;
    ALTER TABLE task_runs ADD COLUMN IF NOT EXISTS champ_pages jsonb NOT NULL DEFAULT '[]';
    ALTER TABLE task_schedules ADD COLUMN IF NOT EXISTS last_attempt_digest text;
    ALTER TABLE task_schedules ADD COLUMN IF NOT EXISTS champ_snapshot jsonb NOT NULL DEFAULT '{}';
    ALTER TABLE task_schedules ADD COLUMN IF NOT EXISTS consent_at timestamptz NOT NULL DEFAULT now();
    ALTER TABLE task_alerts ADD COLUMN IF NOT EXISTS available_at timestamptz NOT NULL DEFAULT now();
    CREATE TABLE IF NOT EXISTS champ_events (
      schedule_id uuid REFERENCES task_schedules(id) ON DELETE CASCADE,
      event_id text NOT NULL, PRIMARY KEY(schedule_id,event_id)
    );
    CREATE TABLE IF NOT EXISTS champ_reports (
      run_id uuid PRIMARY KEY REFERENCES task_runs(id) ON DELETE CASCADE,
      coverage text NOT NULL, change text NOT NULL, expires_at timestamptz NOT NULL,
      audio_state text, audio bytea, lease_until timestamptz
    );
    -- The report owns the handoff. Its expiry also removes any verification lease.
    CREATE TABLE IF NOT EXISTS champ_handoffs (
      run_id uuid PRIMARY KEY REFERENCES champ_reports(run_id) ON DELETE CASCADE,
      site_id text NOT NULL, site_version integer NOT NULL, revision text NOT NULL,
      step integer NOT NULL CHECK(step>=0), policy text NOT NULL, draft text,
      state text NOT NULL CHECK(state IN ('assigned','inspected','draft','published','verifying','cancelled','declined','stale')),
      findings integer, approval text, valid_until timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS champ_handoff_site ON champ_handoffs(site_id);
    ALTER TABLE task_runs ADD COLUMN IF NOT EXISTS handoff_parent uuid REFERENCES champ_handoffs(run_id) ON DELETE CASCADE;
    CREATE UNIQUE INDEX IF NOT EXISTS champ_one_verification ON task_runs(handoff_parent) WHERE handoff_parent IS NOT NULL;
    CREATE INDEX IF NOT EXISTS task_alerts_run ON task_alerts(run_id);
    CREATE INDEX IF NOT EXISTS task_alerts_schedule ON task_alerts(schedule_id);
    CREATE TABLE IF NOT EXISTS task_preferences (
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      bucket integer NOT NULL, muted boolean NOT NULL, PRIMARY KEY(user_id,bucket)
    );
    CREATE TABLE IF NOT EXISTS dev_desktop_sessions (
      id uuid PRIMARY KEY, user_id integer UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      organization_id integer REFERENCES organizations(id) ON DELETE CASCADE,
      context text NOT NULL, credential text UNIQUE NOT NULL, confirmation text,
      state text NOT NULL CHECK (state IN ('pairing','confirming','ready','queued','running')),
      expires_at timestamptz NOT NULL, seen_at timestamptz, job uuid, deadline timestamptz, result text
    );
    CREATE TABLE IF NOT EXISTS load_test_approvals (
      id uuid PRIMARY KEY, actor integer NOT NULL, fingerprint text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), authorized_at timestamptz,
      reserved_until timestamptz
    );
    CREATE INDEX IF NOT EXISTS load_test_approval_age ON load_test_approvals(created_at);
    CREATE TABLE IF NOT EXISTS dev_change_steps (
      id uuid PRIMARY KEY, user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      fingerprint text NOT NULL, step text NOT NULL, receipt jsonb NOT NULL,
      expires_at timestamptz NOT NULL
    );
    CREATE INDEX IF NOT EXISTS dev_change_expiry ON dev_change_steps(expires_at);
    CREATE TABLE IF NOT EXISTS dev_cloud_leases (
      user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      id uuid UNIQUE NOT NULL, expires_at timestamptz NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_operations (
      id bigserial PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(),
      actor integer NOT NULL, organization_id integer, operation text NOT NULL,
      target uuid, outcome text NOT NULL
    );
    CREATE INDEX IF NOT EXISTS task_operations_scope ON task_operations(organization_id,created_at DESC);
    CREATE INDEX IF NOT EXISTS task_runs_ready ON task_runs(state,ready_at,lease_until);
    CREATE INDEX IF NOT EXISTS task_runs_owner ON task_runs(user_id,thread_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS task_run_results (
      run_id uuid NOT NULL REFERENCES task_runs(id) ON DELETE CASCADE,
      step integer NOT NULL,
      observed_at timestamptz NOT NULL DEFAULT now(),
      evidence jsonb NOT NULL,
      PRIMARY KEY(run_id,step)
    );
    CREATE TABLE IF NOT EXISTS task_run_events (
      run_id uuid NOT NULL REFERENCES task_runs(id) ON DELETE CASCADE,
      generation integer NOT NULL,
      step integer NOT NULL,
      event text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(run_id,generation,event)
    );
    CREATE TABLE IF NOT EXISTS task_run_decisions (
      run_id uuid NOT NULL REFERENCES task_runs(id) ON DELETE CASCADE,
      generation integer NOT NULL,
      step integer NOT NULL,
      revision text NOT NULL,
      actor integer NOT NULL,
      expires_at timestamptz NOT NULL,
      decision text CHECK (decision IN ('retry','cancel')),
      decided_at timestamptz,
      PRIMARY KEY(run_id,generation)
    );
    CREATE TABLE IF NOT EXISTS champ_url_tests (
      user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      organization_id integer REFERENCES organizations(id) ON DELETE CASCADE,
      id uuid NOT NULL, lease_until timestamptz NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_user_usage (
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day date NOT NULL, starts integer NOT NULL, cents bigint NOT NULL,
      PRIMARY KEY(user_id,day)
    );
  `.execute(db);
}

export async function purgeTaskRuns(db: Kysely<DB>, days: number) {
  await sql`DELETE FROM dev_desktop_sessions WHERE expires_at<=now()`.execute(db);
  await sql`DELETE FROM dev_change_steps WHERE expires_at<=now()`.execute(db);
  await sql`DELETE FROM dev_cloud_leases WHERE expires_at<=now()`.execute(db);
  await sql`DELETE FROM champ_reports WHERE expires_at<=now()`.execute(db);
  await sql`DELETE FROM task_run_results WHERE observed_at < now() - interval '24 hours'`.execute(db);
  await sql`DELETE FROM task_runs WHERE deadline < now() - ${days} * interval '1 day'`.execute(db);
  await sql`DELETE FROM task_schedules WHERE state IN ('finished','disabled','blocked')
    AND (definition->>'surface' <> 'champ' OR state='finished')
    AND greatest(updated_at,last_success) < now() - ${days} * interval '1 day'
    AND NOT EXISTS (SELECT 1 FROM task_runs WHERE schedule_id=task_schedules.id)`.execute(db);
  await sql`DELETE FROM task_alerts WHERE created_at < now() - ${days} * interval '1 day'`.execute(db);
  await sql`DELETE FROM task_operations WHERE created_at < now() - ${days} * interval '1 day'`.execute(db);
  await sql`DELETE FROM champ_url_tests WHERE lease_until<=now()`.execute(db);
  await sql`DELETE FROM task_user_usage WHERE day < (now() AT TIME ZONE 'UTC')::date`.execute(db);
}
