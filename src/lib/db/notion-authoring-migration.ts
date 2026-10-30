import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';
export const NOTION_AUTHORING_MIGRATION_ID = '2026-10-25-notion-authoring-v3';
export const NOTION_AUTHORING_DDL = `
CREATE TABLE IF NOT EXISTS notion_write_grants (
  binding_id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  binding_revision INTEGER NOT NULL CHECK (binding_revision > 0), revision INTEGER NOT NULL CHECK (revision > 0),
  enabled BOOLEAN NOT NULL, root_ids TEXT NOT NULL, scope_digest TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (binding_id, owner_id, organization_id) REFERENCES knowledge_bindings(id, owner_id, organization_id)
);
CREATE TABLE IF NOT EXISTS notion_draft_tasks (
  id TEXT NOT NULL, owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  binding_id TEXT NOT NULL, connection_id TEXT NOT NULL, request_digest TEXT NOT NULL,
  envelope_ciphertext TEXT NOT NULL, manifest_ciphertext TEXT, manifest_digest TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('prepared','dispatched','queued','accepted_unverified','succeeded','failed_no_side_effect','partial','canceled_before_dispatch','uncertain')),
  receipt TEXT, expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (id, owner_id, organization_id),
  FOREIGN KEY (binding_id, owner_id, organization_id) REFERENCES knowledge_bindings(id, owner_id, organization_id),
  FOREIGN KEY (connection_id, owner_id, organization_id) REFERENCES mcp_connections(id, owner_id, organization_id)
);
CREATE TABLE IF NOT EXISTS notion_draft_locks (
  connection_id TEXT NOT NULL, target_id TEXT NOT NULL, task_id TEXT NOT NULL,
  owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  PRIMARY KEY (connection_id, target_id),
  FOREIGN KEY (task_id, owner_id, organization_id) REFERENCES notion_draft_tasks(id, owner_id, organization_id),
  FOREIGN KEY (connection_id, owner_id, organization_id) REFERENCES mcp_connections(id, owner_id, organization_id)
);
CREATE TABLE IF NOT EXISTS notion_app_drafts (
  connection_id TEXT NOT NULL, page_id TEXT NOT NULL, binding_id TEXT NOT NULL,
  owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  generation INTEGER NOT NULL, binding_revision INTEGER NOT NULL, grant_revision INTEGER NOT NULL,
  record_ciphertext TEXT NOT NULL, PRIMARY KEY (connection_id, page_id),
  FOREIGN KEY (binding_id, owner_id, organization_id) REFERENCES knowledge_bindings(id, owner_id, organization_id),
  FOREIGN KEY (connection_id, owner_id, organization_id) REFERENCES mcp_connections(id, owner_id, organization_id)
);`;
export async function migrateNotionAuthoring(db: Kysely<DB>) {
  await db.transaction().execute(async trx => {
    await sql`SELECT pg_advisory_xact_lock(1729042512)`.execute(trx);
    const applied = await sql<{ id: string }>`SELECT id FROM _migrations WHERE id = ${NOTION_AUTHORING_MIGRATION_ID}`.execute(trx);
    if (applied.rows.length) return;
    await sql.raw(NOTION_AUTHORING_DDL).execute(trx);
    await sql`INSERT INTO _migrations(id) VALUES (${NOTION_AUTHORING_MIGRATION_ID})`.execute(trx);
  });
}
