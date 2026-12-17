import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';

export async function migrateProjects(db: Kysely<DB>) {
  await sql`
 CREATE TABLE IF NOT EXISTS private_projects(
 id uuid PRIMARY KEY, owner integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 org integer REFERENCES organizations(id) ON DELETE CASCADE, name text NOT NULL,
 instructions text NOT NULL DEFAULT '', version integer NOT NULL DEFAULT 1,
 updated timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS project_scope ON private_projects(owner,org,updated DESC);
 CREATE TABLE IF NOT EXISTS project_chats(
 thread text PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
 project uuid NOT NULL REFERENCES private_projects(id) ON DELETE CASCADE);
 CREATE INDEX IF NOT EXISTS project_threads ON project_chats(project);
 CREATE TABLE IF NOT EXISTS project_files(
 id uuid PRIMARY KEY, project uuid NOT NULL REFERENCES private_projects(id) ON DELETE CASCADE,
 name text NOT NULL, digest text NOT NULL, origin text NOT NULL, data bytea NOT NULL, design_revision integer,
 created timestamptz NOT NULL DEFAULT now(), revision integer NOT NULL,
 UNIQUE(project,name,revision));
 CREATE TABLE IF NOT EXISTS project_passages(
 file uuid REFERENCES project_files(id) ON DELETE CASCADE, page integer NOT NULL,
 position integer NOT NULL, body text NOT NULL, extraction integer NOT NULL,
 PRIMARY KEY(file,page,position));
 CREATE INDEX IF NOT EXISTS project_passage_search ON project_passages USING gin(to_tsvector('simple',body));
 CREATE TABLE IF NOT EXISTS project_designs(
 project uuid NOT NULL REFERENCES private_projects(id) ON DELETE CASCADE, revision integer NOT NULL,
 model jsonb NOT NULL, digest text NOT NULL, workbook uuid REFERENCES project_files(id), approved timestamptz, created timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project,revision));
 CREATE OR REPLACE VIEW current_project_files AS
 WITH latest AS (SELECT DISTINCT ON(project,name) project,name,id,revision,digest,origin,created,design_revision,octet_length(data) AS size FROM project_files ORDER BY project,name,revision DESC)
 SELECT f.* FROM latest f WHERE f.design_revision IS NULL OR EXISTS(
 SELECT 1 FROM project_designs d JOIN latest source ON source.id=d.workbook AND source.project=d.project
 WHERE d.project=f.project AND d.revision=f.design_revision AND d.revision=(SELECT max(revision) FROM project_designs WHERE project=f.project));
 CREATE TABLE IF NOT EXISTS project_sites(
 site text PRIMARY KEY REFERENCES site_projects(id) ON DELETE CASCADE, project uuid NOT NULL REFERENCES private_projects(id) ON DELETE CASCADE,
 revision integer, head text, report jsonb, required boolean NOT NULL DEFAULT false);
 CREATE TABLE IF NOT EXISTS project_reviews(
 project uuid NOT NULL REFERENCES private_projects(id) ON DELETE CASCADE,
 review uuid NOT NULL REFERENCES dev_review_projects(id) ON DELETE CASCADE,
 PRIMARY KEY(project,review));
 CREATE OR REPLACE FUNCTION check_solution_release() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
 IF EXISTS(SELECT 1 FROM project_sites x WHERE x.site=NEW.id AND x.required AND
 (x.head IS DISTINCT FROM NEW.draft_revision OR x.report->>'passed' IS DISTINCT FROM 'true'
 OR NOT EXISTS(SELECT 1 FROM project_designs d JOIN current_project_files f ON f.id=d.workbook WHERE d.project=x.project AND d.revision=x.revision)
 OR x.revision IS DISTINCT FROM (SELECT max(d.revision) FROM project_designs d WHERE d.project=x.project)))
 THEN RAISE EXCEPTION 'PROJECT_VERIFICATION_REQUIRED'; END IF;
 RETURN NEW;
 END $$;
 DROP TRIGGER IF EXISTS project_release_guard ON site_projects;
 CREATE TRIGGER project_release_guard BEFORE UPDATE ON site_projects FOR EACH ROW WHEN (
 (NEW.approved_revision IS NOT NULL AND NEW.approved_revision IS DISTINCT FROM OLD.approved_revision)
 OR (NEW.live_revision IS DISTINCT FROM OLD.live_revision AND NEW.live_revision=NEW.draft_revision))
 EXECUTE FUNCTION check_solution_release();
 CREATE TABLE IF NOT EXISTS project_activity(
 project uuid NOT NULL REFERENCES private_projects(id) ON DELETE CASCADE, revision integer NOT NULL,
 action text NOT NULL, created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(project,revision));
 `.execute(db);
}
