import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';

// A job belongs to its source, never to a requester. A replacement discards
// the entire old job and its passages, fencing even a busy parser by job ID.
export async function migrateProjectSearch(db: Kysely<DB>) {
  await sql`
 CREATE TABLE IF NOT EXISTS project_index_jobs (
 id bigserial PRIMARY KEY,
 output_id integer UNIQUE REFERENCES thread_outputs(id) ON DELETE CASCADE,
 upload_id integer UNIQUE REFERENCES thread_uploads(id) ON DELETE CASCADE,
 file_id uuid UNIQUE REFERENCES project_files(id) ON DELETE CASCADE,
 CHECK (num_nonnulls(output_id,upload_id,file_id)=1),
 state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','ready','partial','failed')),
 attempts integer NOT NULL DEFAULT 0, available timestamptz NOT NULL DEFAULT now(),
 lease uuid, digest text, model text, extraction integer NOT NULL DEFAULT 2,
 pages integer, updated timestamptz NOT NULL DEFAULT now()
 );
 CREATE INDEX IF NOT EXISTS project_index_due ON project_index_jobs(available,id) WHERE state IN ('queued','running');
 CREATE TABLE IF NOT EXISTS project_index_sections (
 job bigint NOT NULL REFERENCES project_index_jobs(id) ON DELETE CASCADE, page integer NOT NULL, pos integer NOT NULL,
 body text NOT NULL, embedding real[], PRIMARY KEY(job,page,pos)
 );
 CREATE INDEX IF NOT EXISTS project_index_terms ON project_index_sections USING gin(to_tsvector('simple',body));
 CREATE OR REPLACE FUNCTION enqueue_project_index() RETURNS trigger LANGUAGE plpgsql AS $$
 DECLARE n text;
 BEGIN
 IF TG_TABLE_NAME='project_files' THEN
   n=NEW.name;
   IF n ~* '[.](xlsx|pptx|docx|txt|json|md|csv|pdf)$' THEN
    INSERT INTO project_index_jobs(file_id) VALUES(NEW.id) ON CONFLICT DO NOTHING;
   END IF;
 ELSIF TG_TABLE_NAME='thread_outputs' THEN
   IF TG_OP='UPDATE' THEN DELETE FROM project_index_jobs WHERE output_id=NEW.id; END IF;
   IF NEW.filename ~* '[.](xlsx|pptx|docx|txt|json|md|csv|pdf)$' AND (NEW.expires_at IS NULL OR NEW.expires_at>now()) THEN
     INSERT INTO project_index_jobs(output_id) VALUES(NEW.id) ON CONFLICT DO NOTHING;
   END IF;
 ELSE
   IF TG_OP='UPDATE' THEN DELETE FROM project_index_jobs WHERE upload_id=NEW.id; END IF;
   IF NEW.filename ~* '[.](xlsx|pptx|docx|txt|json|md|csv|pdf)$' THEN
     INSERT INTO project_index_jobs(upload_id) VALUES(NEW.id) ON CONFLICT DO NOTHING;
   END IF;
 END IF;
 RETURN NEW;
 END $$;
 DROP TRIGGER IF EXISTS project_index_output ON thread_outputs;
 CREATE TRIGGER project_index_output AFTER INSERT OR UPDATE OF filename,filepath,file_size,thread_id,expires_at ON thread_outputs FOR EACH ROW EXECUTE FUNCTION enqueue_project_index();
 DROP TRIGGER IF EXISTS project_index_upload ON thread_uploads;
 CREATE TRIGGER project_index_upload AFTER INSERT OR UPDATE OF filename,filepath,file_size,thread_id ON thread_uploads FOR EACH ROW EXECUTE FUNCTION enqueue_project_index();
 DROP TRIGGER IF EXISTS project_index_file ON project_files;
 CREATE TRIGGER project_index_file AFTER INSERT ON project_files FOR EACH ROW EXECUTE FUNCTION enqueue_project_index();
 INSERT INTO project_index_jobs(file_id) SELECT id FROM current_project_files WHERE name ~* '[.](xlsx|pptx|docx|txt|json|md|csv|pdf)$' ON CONFLICT DO NOTHING;
 INSERT INTO project_index_jobs(output_id) SELECT id FROM thread_outputs WHERE EXISTS(SELECT 1 FROM threads t WHERE t.id=thread_outputs.thread_id) AND (expires_at IS NULL OR expires_at>now()) AND filename ~* '[.](xlsx|pptx|docx|txt|json|md|csv|pdf)$' ON CONFLICT DO NOTHING;
 INSERT INTO project_index_jobs(upload_id) SELECT id FROM thread_uploads WHERE filename ~* '[.](xlsx|pptx|docx|txt|json|md|csv|pdf)$' ON CONFLICT DO NOTHING;
 CREATE TABLE IF NOT EXISTS project_preferences(
 project uuid REFERENCES private_projects(id) ON DELETE CASCADE,
 name text NOT NULL, file uuid NOT NULL REFERENCES project_files(id) ON DELETE CASCADE,
 PRIMARY KEY(project,name));
 CREATE OR REPLACE VIEW current_project_files AS
 WITH latest AS (
 SELECT DISTINCT ON(f.project,f.name) f.project,f.name,f.id,f.revision,f.digest,f.origin,f.created,f.design_revision,octet_length(f.data) AS size
 FROM project_files f LEFT JOIN project_preferences pref ON pref.project=f.project AND pref.name=f.name
 ORDER BY f.project,f.name,(pref.file=f.id) DESC NULLS LAST,f.revision DESC)
 SELECT f.* FROM latest f WHERE f.design_revision IS NULL OR EXISTS(
 SELECT 1 FROM project_designs d JOIN latest source ON source.id=d.workbook AND source.project=d.project
 WHERE d.project=f.project AND d.revision=f.design_revision AND d.revision=(SELECT max(revision) FROM project_designs WHERE project=f.project));
 ALTER TABLE project_sites ADD COLUMN IF NOT EXISTS refresh_deck boolean NOT NULL DEFAULT false;
 ALTER TABLE project_sites ADD COLUMN IF NOT EXISTS deck_head text;
 ALTER TABLE project_designs ADD COLUMN IF NOT EXISTS refreshed_from integer;
 CREATE TABLE IF NOT EXISTS project_output_sources(
 output_id integer PRIMARY KEY REFERENCES thread_outputs(id) ON DELETE CASCADE,
 project uuid NOT NULL REFERENCES private_projects(id) ON DELETE CASCADE,
 manifest jsonb NOT NULL, created timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS project_output_project ON project_output_sources(project);

 -- Some generated outputs intentionally outlive a chat. Remove private
 -- search copies without touching the downloadable output or a saved copy.
 CREATE OR REPLACE FUNCTION forget_thread_index() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
 DELETE FROM project_index_jobs j USING thread_outputs o WHERE j.output_id=o.id AND o.thread_id=OLD.id;
 DELETE FROM project_index_jobs j USING thread_uploads u WHERE j.upload_id=u.id AND u.thread_id=OLD.id;
 DELETE FROM project_output_sources r USING thread_outputs o WHERE r.output_id=o.id AND o.thread_id=OLD.id;
 RETURN OLD;
 END $$;
 DROP TRIGGER IF EXISTS project_forget_thread ON threads;
 CREATE TRIGGER project_forget_thread BEFORE DELETE ON threads FOR EACH ROW EXECUTE FUNCTION forget_thread_index();
 `.execute(db);
}

export async function migrateProjectDelivery(db:Kysely<DB>){
 await sql`
 CREATE TABLE IF NOT EXISTS project_file_reviews (
   id bigserial PRIMARY KEY,file uuid NOT NULL REFERENCES project_files(id) ON DELETE CASCADE,
   digest text NOT NULL,report jsonb NOT NULL,created timestamptz NOT NULL DEFAULT now()
 );
 CREATE INDEX IF NOT EXISTS project_review_history ON project_file_reviews(file,id DESC);
 CREATE TABLE IF NOT EXISTS project_deliveries(
   id uuid PRIMARY KEY,project uuid NOT NULL REFERENCES private_projects(id) ON DELETE CASCADE,
   actor integer NOT NULL, digest text NOT NULL,destination text NOT NULL,
   state text NOT NULL,receipt jsonb,created timestamptz NOT NULL DEFAULT now()
 );
 CREATE INDEX IF NOT EXISTS delivery_history ON project_deliveries(project,created DESC);
 `.execute(db);
}
