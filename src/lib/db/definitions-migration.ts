import { sql } from 'kysely';
import type { Store } from '../projects/context';

export async function migrateDefinitions(db: Store) {
  await sql`
  ALTER TABLE private_projects ADD COLUMN IF NOT EXISTS chat_defaults jsonb;
  CREATE TABLE IF NOT EXISTS project_terms (
    project uuid REFERENCES private_projects ON DELETE CASCADE,
    id uuid NOT NULL, alias text NOT NULL, kind text NOT NULL,
    PRIMARY KEY(project,id), UNIQUE(project,alias)
  );
  CREATE TABLE IF NOT EXISTS project_term_versions (
    project uuid NOT NULL, term uuid NOT NULL, version integer NOT NULL,
    body jsonb NOT NULL, source uuid REFERENCES project_files(id) ON DELETE SET NULL,
    digest text NOT NULL, location text NOT NULL, source_revision integer NOT NULL,
    state text NOT NULL CHECK(state IN ('draft','conflict','approved','dismissed')),
    decision text, actor integer, decided timestamptz, created timestamptz DEFAULT now(),
    PRIMARY KEY(project,term,version),
    FOREIGN KEY(project,term) REFERENCES project_terms ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS project_term_source ON project_term_versions(source);
  CREATE TABLE IF NOT EXISTS project_bindings (
    project uuid NOT NULL, term uuid NOT NULL, version integer NOT NULL,
    kind text NOT NULL, target text NOT NULL, revision text NOT NULL, details jsonb NOT NULL,
    PRIMARY KEY(project,kind,target,term),
    FOREIGN KEY(project,term,version) REFERENCES project_term_versions ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS project_consumer ON project_bindings(kind,target);
  CREATE OR REPLACE VIEW project_current_terms AS
   WITH versions AS (
     SELECT v.*, max(version) FILTER (WHERE state='approved') OVER w AS latest,
       bool_or(state='conflict') OVER w AS disputed
     FROM project_term_versions v WINDOW w AS (PARTITION BY project,term))
   SELECT v.*,t.alias,t.kind, f.name AS filename,
    (v.source IS NULL OR f.id IS NULL OR f.digest<>v.digest OR
     (v.body ? 'executable' AND NOT EXISTS(
       SELECT 1 FROM project_designs d WHERE d.project=v.project AND d.workbook=v.source
       AND d.revision::text=v.body->'executable'->>'design' AND d.approved IS NOT NULL
       AND d.revision=(SELECT max(revision) FROM project_designs WHERE project=d.project)))) AS stale
   FROM versions v JOIN project_terms t ON t.project=v.project AND t.id=v.term
   LEFT JOIN current_project_files f ON f.project=v.project AND f.id=v.source
   WHERE v.state IN ('draft','conflict') OR v.version=v.latest;
  CREATE OR REPLACE VIEW project_active_terms AS
   SELECT * FROM project_current_terms WHERE state='approved' AND NOT stale AND NOT disputed
   AND NOT EXISTS(SELECT 1 FROM project_term_versions incoming WHERE incoming.project=project_current_terms.project
     AND incoming.term=project_current_terms.term AND incoming.state='draft' AND incoming.version>project_current_terms.version);
  CREATE OR REPLACE FUNCTION preserve_definition() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
   IF (OLD.project,OLD.term,OLD.version,OLD.body,OLD.digest,OLD.source_revision,OLD.location)
    IS DISTINCT FROM (NEW.project,NEW.term,NEW.version,NEW.body,NEW.digest,NEW.source_revision,NEW.location)
    OR (NEW.source IS NOT NULL AND NEW.source IS DISTINCT FROM OLD.source)
    OR (OLD.state IN ('approved','dismissed') AND (OLD.state,OLD.decision,OLD.actor,OLD.decided) IS DISTINCT FROM (NEW.state,NEW.decision,NEW.actor,NEW.decided))
    THEN RAISE EXCEPTION 'IMMUTABLE_DEFINITION'; END IF;
    RETURN NEW;
  END $$;
  DROP TRIGGER IF EXISTS preserve_definition_body ON project_term_versions;
  CREATE TRIGGER preserve_definition_body BEFORE UPDATE ON project_term_versions FOR EACH ROW EXECUTE FUNCTION preserve_definition();
  CREATE OR REPLACE FUNCTION check_connected_release() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF EXISTS(SELECT 1 FROM project_bindings b
      LEFT JOIN project_active_terms t ON t.project=b.project AND t.term=b.term AND t.version=b.version
      WHERE b.kind='site' AND b.target=NEW.id AND (t.term IS NULL OR b.revision IS DISTINCT FROM NEW.draft_revision
        OR b.details->>'verified' IS DISTINCT FROM 'true'
        OR b.details->>'design' IS DISTINCT FROM (SELECT max(d.revision)::text FROM project_designs d WHERE d.project=b.project)))
    THEN RAISE EXCEPTION 'PROJECT_VERIFICATION_REQUIRED'; END IF;
    RETURN NEW;
  END $$;
  DROP TRIGGER IF EXISTS connected_release_guard ON site_projects;
  CREATE TRIGGER connected_release_guard BEFORE UPDATE ON site_projects FOR EACH ROW WHEN (
    (NEW.approved_revision IS NOT NULL AND NEW.approved_revision IS DISTINCT FROM OLD.approved_revision)
    OR (NEW.live_revision IS DISTINCT FROM OLD.live_revision AND NEW.live_revision=NEW.draft_revision))
    EXECUTE FUNCTION check_connected_release();
  `.execute(db);
}
