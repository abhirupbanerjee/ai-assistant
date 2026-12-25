import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';
export async function migratePresentationRevisions(db: Kysely<DB>) {
  await sql`
 CREATE TABLE IF NOT EXISTS presentation_series(
  id uuid PRIMARY KEY,thread_id text NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  owner integer NOT NULL REFERENCES users(id) ON DELETE CASCADE, org integer,
  ordinal integer NOT NULL DEFAULT 0, latest uuid, verified uuid);
 CREATE INDEX IF NOT EXISTS presentation_scope ON presentation_series(thread_id,owner,org);
 CREATE TABLE IF NOT EXISTS presentation_revisions(
  id uuid PRIMARY KEY,series uuid NOT NULL REFERENCES presentation_series(id) ON DELETE CASCADE,
  ordinal integer NOT NULL, parent uuid, output_id integer NOT NULL UNIQUE REFERENCES thread_outputs(id) ON DELETE CASCADE,
  operation text NOT NULL UNIQUE,digest text NOT NULL, dependencies text NOT NULL,
  disposition text NOT NULL, version integer NOT NULL DEFAULT 1, payload text, checksum text,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(series,ordinal), UNIQUE(series,id),
  FOREIGN KEY(series,parent) REFERENCES presentation_revisions(series,id) ON DELETE SET NULL (parent));
 CREATE INDEX IF NOT EXISTS presentation_parent ON presentation_revisions(series,parent);
 CREATE OR REPLACE FUNCTION prune_presentation_revision() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
  UPDATE presentation_series SET latest=CASE WHEN latest=OLD.id THEN
    (SELECT id FROM presentation_revisions WHERE series=OLD.series ORDER BY ordinal DESC LIMIT 1) ELSE latest END,
    verified=CASE WHEN verified=OLD.id THEN NULL ELSE verified END WHERE id=OLD.series;
  DELETE FROM presentation_series WHERE id=OLD.series AND NOT EXISTS(SELECT 1 FROM presentation_revisions WHERE series=OLD.series);
  RETURN OLD;
 END $$;
 DROP TRIGGER IF EXISTS presentation_prune ON presentation_revisions;
 CREATE TRIGGER presentation_prune AFTER DELETE ON presentation_revisions FOR EACH ROW EXECUTE FUNCTION prune_presentation_revision();
 CREATE OR REPLACE FUNCTION invalidate_presentation_scope() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
  DELETE FROM presentation_series WHERE thread_id=OLD.id;
  RETURN NEW;
 END $$;
 DROP TRIGGER IF EXISTS presentation_owner ON threads;
 CREATE TRIGGER presentation_owner AFTER UPDATE OF user_id,organization_id ON threads FOR EACH ROW
 WHEN (OLD.user_id IS DISTINCT FROM NEW.user_id OR OLD.organization_id IS DISTINCT FROM NEW.organization_id)
 EXECUTE FUNCTION invalidate_presentation_scope();
 `.execute(db);
}
