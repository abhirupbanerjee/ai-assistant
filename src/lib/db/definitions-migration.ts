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
  CREATE TABLE IF NOT EXISTS project_term_inputs(
    project uuid NOT NULL,term uuid NOT NULL,version integer NOT NULL,
    dependency uuid NOT NULL,dependency_version integer NOT NULL,
    PRIMARY KEY(project,term,version,dependency),
    FOREIGN KEY(project,term,version) REFERENCES project_term_versions ON DELETE CASCADE,
    FOREIGN KEY(project,dependency,dependency_version) REFERENCES project_term_versions ON DELETE CASCADE
  );
  CREATE OR REPLACE VIEW project_current_terms AS
   WITH versions AS (
     SELECT v.*, max(version) FILTER (WHERE state='approved') OVER w AS latest,
       bool_or(state='conflict') OVER w AS disputed
     FROM project_term_versions v WINDOW w AS (PARTITION BY project,term))
   SELECT v.*,t.alias,t.kind, f.name AS filename,
    (v.source IS NULL OR f.id IS NULL OR f.digest<>v.digest OR
     (v.body ? 'business' AND NOT EXISTS(
       SELECT 1 FROM project_term_versions b JOIN current_project_files bf ON bf.id=b.source AND bf.project=b.project AND bf.digest=b.digest
       WHERE b.project=v.project AND b.term=v.term AND b.version::text=v.body->'business'->>'version'
         AND b.state='approved' AND b.digest=v.body->'business'->>'digest')) OR
     (v.body ? 'executable' AND NOT (v.body ? 'business') AND EXISTS(
       SELECT 1 FROM project_term_versions b WHERE b.project=v.project AND b.term=v.term AND b.version<v.version
       AND b.state='approved' AND NOT (b.body ? 'executable'))) OR
     (v.body ? 'executable' AND NOT EXISTS(
       SELECT 1 FROM project_designs d WHERE d.project=v.project AND d.workbook=v.source
       AND d.revision::text=v.body->'executable'->>'design' AND d.approved IS NOT NULL
       AND d.revision=(SELECT max(revision) FROM project_designs WHERE project=d.project)))) AS stale
   FROM versions v JOIN project_terms t ON t.project=v.project AND t.id=v.term
   LEFT JOIN current_project_files f ON f.project=v.project AND f.id=v.source
   WHERE v.state IN ('draft','conflict') OR v.version=v.latest;
  CREATE OR REPLACE VIEW project_active_terms AS
   WITH RECURSIVE edges AS (
     SELECT v.project,v.alias,v.decided,upper(input.id) AS dependency
     FROM project_current_terms v
     CROSS JOIN LATERAL jsonb_array_elements_text(v.body->'inputs') input(id)
     WHERE v.state='approved' AND NOT (upper(input.id)=ANY(regexp_split_to_array(
        upper(concat_ws(' ',v.body->'columns'->>'Proposed KPI',v.body->'columns'->>'KPI IDs')), '[^A-Z0-9]+')))
   ), invalid AS (
     SELECT project,alias FROM project_current_terms WHERE disputed OR stale OR state='draft'
     UNION
     SELECT v.project,v.alias FROM project_current_terms v JOIN project_term_inputs i
       ON v.project=i.project AND v.term=i.term AND v.version=i.version
       WHERE NOT EXISTS(SELECT 1 FROM project_current_terms u WHERE u.project=i.project AND u.term=i.dependency
         AND u.version=i.dependency_version AND u.state='approved')
     UNION
     SELECT e.project,e.alias FROM edges e JOIN project_current_terms u
       ON u.project=e.project AND u.alias=e.dependency AND u.state='approved' AND u.decided>e.decided
       WHERE EXISTS(SELECT 1 FROM project_term_versions prior WHERE prior.project=u.project AND prior.term=u.term
         AND prior.state='approved' AND prior.version<u.version)
   ), blocked AS (
     SELECT project,alias FROM invalid
     UNION
     SELECT e.project,e.alias FROM edges e JOIN blocked b ON b.project=e.project AND b.alias=e.dependency
   )
   SELECT v.* FROM project_current_terms v WHERE state='approved'
   AND NOT EXISTS(SELECT 1 FROM blocked b WHERE b.project=v.project AND b.alias=v.alias);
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
    IF EXISTS(SELECT 1 FROM project_sites x JOIN project_designs d ON d.project=x.project AND d.revision=x.revision
       CROSS JOIN LATERAL jsonb_array_elements(d.model->'metrics') AS m
       JOIN project_terms k ON k.project=x.project AND k.alias=upper(m->>'id') AND k.kind='metric'
       WHERE x.site=NEW.id AND x.required AND NOT EXISTS(SELECT 1 FROM project_active_terms t
        WHERE t.project=x.project AND t.term=k.id AND t.source=d.workbook AND t.body->'executable'->>'design'=d.revision::text))
    THEN RAISE EXCEPTION 'PROJECT_VERIFICATION_REQUIRED'; END IF;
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
