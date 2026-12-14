import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';

export async function migrateSiteHosting(db: Kysely<DB>) {
  await sql`
    CREATE TABLE IF NOT EXISTS site_projects (
      id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      subdomain TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      stage TEXT NOT NULL DEFAULT 'plan' CHECK (stage IN ('plan','design','build','preview','deploy','maintain')),
      brief TEXT NOT NULL, plan TEXT NOT NULL DEFAULT '', design TEXT NOT NULL DEFAULT '',
      draft_revision TEXT, live_revision TEXT, approved_revision TEXT,
      paused BOOLEAN NOT NULL DEFAULT FALSE, version INTEGER NOT NULL DEFAULT 1,
      history_json TEXT NOT NULL DEFAULT '[]',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS site_projects_owner ON site_projects(owner_id);
  `.execute(db);
  // The tool cannot publish; the template can prepare drafts only.
  await sql`UPDATE agent SET tool_allowlist = tool_allowlist || '["site_project"]'::jsonb
    WHERE id = 'tpl-site-executor' AND NOT tool_allowlist @> '["site_project"]'::jsonb`.execute(db);
}

export async function migrateSiteReleaseCoordination(db: Kysely<DB>) {
  await sql`ALTER TABLE site_projects
    ADD COLUMN IF NOT EXISTS seed_epoch integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS deleting boolean NOT NULL DEFAULT false`.execute(db);
}
