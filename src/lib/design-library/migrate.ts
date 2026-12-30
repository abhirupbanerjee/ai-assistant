import { sql, type Kysely } from 'kysely';
import type { DB } from '../db/db-types';
export async function migrateDesignLibrary(db: Kysely<DB>) {
  await sql`
  CREATE TABLE IF NOT EXISTS design_control (
    id int PRIMARY KEY CHECK(id=1), approved_at timestamptz, paused boolean NOT NULL DEFAULT true,
    stage int NOT NULL DEFAULT 1 CHECK(stage BETWEEN 1 AND 4),
    budget int NOT NULL DEFAULT 1000 CHECK(budget BETWEEN 0 AND 1000000),
    weekly boolean NOT NULL DEFAULT true, hour int NOT NULL DEFAULT 3 CHECK(hour BETWEEN 0 AND 23),
    search_micros int NOT NULL DEFAULT 0, author text NOT NULL DEFAULT 'gpt-6.3-astra',
    reviewer text NOT NULL DEFAULT 'gpt-6.2-sol', pilot jsonb, answers jsonb,
    changed_at timestamptz NOT NULL DEFAULT now());
  INSERT INTO design_control(id) VALUES(1) ON CONFLICT DO NOTHING;
  ALTER TABLE design_control ADD COLUMN IF NOT EXISTS story_weekly boolean NOT NULL DEFAULT true;
  ALTER TABLE design_control ADD COLUMN IF NOT EXISTS catalogue_weekly boolean NOT NULL DEFAULT true;
  ALTER TABLE design_control ADD COLUMN IF NOT EXISTS catalogue_author text NOT NULL DEFAULT 'gpt-6.3-astra';
  ALTER TABLE design_control ADD COLUMN IF NOT EXISTS catalogue_reviewer text NOT NULL DEFAULT 'claude-sonnet-4-6';
  CREATE TABLE IF NOT EXISTS design_history(
    entry bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(),
    actor text NOT NULL, action text NOT NULL, detail jsonb NOT NULL);
  CREATE TABLE IF NOT EXISTS design_versions (
    layout text NOT NULL, version int NOT NULL, definition jsonb NOT NULL, evidence jsonb,
    status text NOT NULL CHECK(status IN ('published','retired','disabled','quarantined')),
    created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(layout,version));
  CREATE UNIQUE INDEX IF NOT EXISTS design_active ON design_versions(layout) WHERE status='published';
  CREATE TABLE IF NOT EXISTS design_consent (
    org int PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE, since timestamptz NOT NULL DEFAULT now());
  CREATE TABLE IF NOT EXISTS design_signals (
    org int REFERENCES design_consent(org) ON DELETE CASCADE,
    thread_id text REFERENCES threads(id) ON DELETE CASCADE, deck text NOT NULL,
    output_id int REFERENCES thread_outputs(id) ON DELETE CASCADE, layout text NOT NULL,
    density text NOT NULL, reason text NOT NULL, at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(org,thread_id,deck,layout,reason));
  CREATE INDEX IF NOT EXISTS design_recent ON design_signals(at);
  CREATE INDEX IF NOT EXISTS design_by_thread ON design_signals(thread_id);
  CREATE TABLE IF NOT EXISTS design_jobs (
    slot text PRIMARY KEY, state text NOT NULL, queued timestamptz NOT NULL DEFAULT now(),
    started timestamptz, ended timestamptz, detail text, lease uuid, allowance bigint);
  ALTER TABLE design_jobs ADD COLUMN IF NOT EXISTS request jsonb;
  CREATE TABLE IF NOT EXISTS design_catalogue (
    id text NOT NULL, version int NOT NULL CHECK(version>0), definition jsonb NOT NULL,
    status text NOT NULL CHECK(status IN ('pending','published','retired','disabled','rejected')),
    slot text NOT NULL UNIQUE REFERENCES design_jobs(slot), evidence jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(id,version));
  CREATE UNIQUE INDEX IF NOT EXISTS design_catalogue_live ON design_catalogue(id) WHERE status='published';
  CREATE UNIQUE INDEX IF NOT EXISTS design_catalogue_pending ON design_catalogue(id) WHERE status='pending';
  CREATE UNIQUE INDEX IF NOT EXISTS design_single_run ON design_jobs((true)) WHERE state='running';
  CREATE TABLE IF NOT EXISTS design_stories(
    id text PRIMARY KEY, topic text NOT NULL, structure jsonb NOT NULL,
    example jsonb NOT NULL, evidence jsonb NOT NULL,
    status text NOT NULL CHECK(status IN ('published','disabled','quarantined')),
    slot text NOT NULL UNIQUE REFERENCES design_jobs(slot), created_at timestamptz NOT NULL DEFAULT now());
  CREATE INDEX IF NOT EXISTS design_story_latest ON design_stories(topic,created_at DESC);
  CREATE TABLE IF NOT EXISTS design_ledger (
    receipt uuid PRIMARY KEY, month text NOT NULL, slot text REFERENCES design_jobs(slot),
    operation text NOT NULL, reserved bigint NOT NULL CHECK(reserved>0),
    actual bigint CHECK(actual>=0), created_at timestamptz NOT NULL DEFAULT now());
  CREATE INDEX IF NOT EXISTS design_month ON design_ledger(month);
  CREATE TABLE IF NOT EXISTS design_samples(
    key text PRIMARY KEY, file bytea NOT NULL, mime text NOT NULL);
  `.execute(db);
}
