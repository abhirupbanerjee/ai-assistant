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

/** A UUID means a build was committed; an empty tree is not a valid backup
 * until cleanup commits. Never infer an unbuilt project from truncated history. */
export async function migrateSiteStorageCheckpoint(db: Kysely<DB>) {
  await sql`ALTER TABLE site_projects ADD COLUMN IF NOT EXISTS storage_checkpoint text`.execute(db);
  await sql`WITH inventory AS (
    SELECT id, history_json::jsonb AS history,
      (SELECT e FROM jsonb_array_elements(history_json::jsonb) WITH ORDINALITY AS h(e, n)
       WHERE e->>'action' = 'build' ORDER BY n DESC LIMIT 1) AS build,
      (SELECT e FROM jsonb_array_elements(history_json::jsonb) WITH ORDINALITY AS h(e, n)
       WHERE e->>'action' IN ('build','cleanup') ORDER BY n DESC LIMIT 1) AS last_storage
    FROM site_projects WHERE storage_checkpoint IS NULL
  ) UPDATE site_projects p SET storage_checkpoint = CASE
    WHEN history->0->>'action' = 'created' AND build IS NULL THEN 'unbuilt'
    WHEN history->0->>'action' = 'created' AND build IS NOT NULL
      AND last_storage->>'action' = 'cleanup' AND last_storage->'revision' = 'null'::jsonb
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(history) e WHERE e->>'action' IN ('deployed','rolled_back')) THEN 'cleaned'
    ELSE build->>'revision' END FROM inventory WHERE inventory.id = p.id`.execute(db);
}

/** Retained build UUID -> ever published. The bounded event log is used only
 * for upgrading old rows. Unknown older directories are never cleanup targets. */
export async function migrateSiteRevisionInventory(db: Kysely<DB>) {
  await sql`ALTER TABLE site_projects ADD COLUMN IF NOT EXISTS revision_inventory text`.execute(db);
  const rows = await db.selectFrom('site_projects').select(['id', 'history_json', 'storage_checkpoint',
    'draft_revision', 'approved_revision', 'live_revision']).where('revision_inventory', 'is', null).execute();
  for (const row of rows) {
    const retained = new Map<string, boolean>();
    const history: { action: string; revision: string | null }[] = JSON.parse(row.history_json);
    const checkpoint = row.storage_checkpoint;
    if (checkpoint && !['cleaned', 'unbuilt'].includes(checkpoint)) retained.set(checkpoint, false);
    for (const { action, revision } of history) {
      if (revision && action === 'build') retained.set(revision, false);
      if (revision && ['deployed', 'rolled_back'].includes(action)) retained.set(revision, true);
      if (action === 'cleanup') {
        for (const [id, published] of retained) if (!published && id !== revision) retained.delete(id);
      }
    }
    for (const id of [row.draft_revision, row.approved_revision]) if (id && !retained.has(id)) retained.set(id, false);
    if (row.live_revision) retained.set(row.live_revision, true);
    await db.updateTable('site_projects').set({ revision_inventory: JSON.stringify(Object.fromEntries(retained)) })
      .where('id', '=', row.id).where('revision_inventory', 'is', null).execute();
  }
  await sql`ALTER TABLE site_projects ALTER COLUMN revision_inventory SET DEFAULT '{}',
    ALTER COLUMN revision_inventory SET NOT NULL`.execute(db);
}
