import {sql,type Kysely} from 'kysely';
import type {DB} from './db-types';

export async function migrateDevReviews(db:Kysely<DB>) {
  await sql.raw(`
-- A review project has one versioned aggregate. Compare-and-swap on version
-- serializes decisions, including decisions about more than one discipline.
CREATE TABLE IF NOT EXISTS dev_review_projects (
  id UUID PRIMARY KEY,
  org INTEGER REFERENCES organizations(id) ON DELETE CASCADE,
  owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reviewer INTEGER REFERENCES users(id) ON DELETE SET NULL,
  risk INTEGER REFERENCES users(id) ON DELETE SET NULL,
  version INTEGER NOT NULL DEFAULT 1,
  body JSONB NOT NULL,
  updated TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (owner <> reviewer AND owner <> risk AND reviewer <> risk),
  CHECK (org IS NOT NULL OR (reviewer IS NULL AND risk IS NULL))
);
CREATE INDEX IF NOT EXISTS dev_review_owner ON dev_review_projects(org,owner,updated DESC);
CREATE INDEX IF NOT EXISTS dev_review_assignment ON dev_review_projects(org,reviewer,updated DESC);
CREATE INDEX IF NOT EXISTS dev_review_risk ON dev_review_projects(org,risk,updated DESC);
CREATE TABLE IF NOT EXISTS dev_review_events (
  project UUID NOT NULL REFERENCES dev_review_projects(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  request UUID NOT NULL,
  actor INTEGER NOT NULL,
  action TEXT NOT NULL,
  reason TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  snapshot JSONB NOT NULL,
  PRIMARY KEY (project,version),
  UNIQUE (project,request)
);
`).execute(db);
}
