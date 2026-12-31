import { sql, type Kysely } from 'kysely';
import type { DB } from '../db/db-types';
import { mediaRoles } from './permissions';
import { specialists, presets } from './catalogue';

export async function migrateCapabilities(db: Kysely<DB>) {
  await sql`CREATE TABLE IF NOT EXISTS agent_capability_history(
    revision bigserial PRIMARY KEY, model_id text NOT NULL, author integer NOT NULL,
    prior_catalog text, prior_legacy text, tier text NOT NULL CHECK(tier IN ('unclassified','swarm_full','swarm_limited')),
    created_at timestamptz NOT NULL DEFAULT now())`.execute(db);
}

export async function migrateTeamCalls(db: Kysely<DB>) {
  await sql`
    ALTER TABLE agent_team_versions
      ADD COLUMN IF NOT EXISTS initial_calls integer NOT NULL DEFAULT 6 CHECK(initial_calls BETWEEN 1 AND 12),
      ADD COLUMN IF NOT EXISTS revision_calls integer NOT NULL DEFAULT 3 CHECK(revision_calls BETWEEN 0 AND 6);
    ALTER TABLE agent_run_steps
      ADD COLUMN IF NOT EXISTS call_limit integer,
      ADD COLUMN IF NOT EXISTS prior_calls integer,
      ADD COLUMN IF NOT EXISTS model_calls integer;
  `.execute(db);
}

// Fresh installs seed teams with the new default in CREATE TABLE below.
// Upgrade the v3 column in place without rewriting any saved budget or version.
export async function migrateTeamBudget(db: Kysely<DB>) {
  await sql`
    DO $budget$
    DECLARE
      budget_check text;
    BEGIN
      SELECT regexp_replace(pg_get_expr(conbin, conrelid), '[()[:space:]]', '', 'g') INTO budget_check
      FROM pg_constraint
      WHERE conrelid = 'agent_team_versions'::regclass AND contype = 'c'
        AND conname = 'agent_team_versions_max_run_tokens_check';

      IF budget_check = 'max_run_tokens>=1000ANDmax_run_tokens<=128000' THEN
        ALTER TABLE agent_team_versions
          DROP CONSTRAINT agent_team_versions_max_run_tokens_check,
          ADD CONSTRAINT agent_team_versions_max_run_tokens_check CHECK(max_run_tokens BETWEEN 1000 AND 2000000);
      ELSIF budget_check IS DISTINCT FROM 'max_run_tokens>=1000ANDmax_run_tokens<=2000000' THEN
        RAISE EXCEPTION 'Unexpected agent_team_versions max_run_tokens constraint: %', budget_check;
      END IF;
      ALTER TABLE agent_team_versions ALTER COLUMN max_run_tokens SET DEFAULT 500000;
    END $budget$;
  `.execute(db);
}

export async function migrateTeamLimits(db: Kysely<DB>) {
  await sql`
    ALTER TABLE agent_team_versions
      ADD COLUMN IF NOT EXISTS max_revisions integer NOT NULL DEFAULT 2 CHECK(max_revisions BETWEEN 0 AND 2),
      ADD COLUMN IF NOT EXISTS max_run_tokens integer NOT NULL DEFAULT 128000 CHECK(max_run_tokens BETWEEN 1000 AND 128000);
    ALTER TABLE agent_runs
      ADD COLUMN IF NOT EXISTS token_limit integer,
      ADD COLUMN IF NOT EXISTS revision_limit integer;
    ALTER TABLE agent_run_steps
      ADD COLUMN IF NOT EXISTS member_position integer,
      ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS requested_action text,
      ADD COLUMN IF NOT EXISTS budget_used integer;
    CREATE TABLE IF NOT EXISTS agent_chat_findings (
      run_id uuid NOT NULL, step integer NOT NULL,
      message_id text NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      reason text NOT NULL, finding text NOT NULL,
      PRIMARY KEY(run_id,step),
      FOREIGN KEY(run_id,step) REFERENCES agent_run_steps(run_id,step) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS agent_chat_findings_message ON agent_chat_findings(message_id);
  `.execute(db);
}

export async function migrateSpecialistOutput(db: Kysely<DB>) {
  await sql`
    ALTER TABLE agent_workspace_assignments ADD COLUMN IF NOT EXISTS output_tokens integer
      CHECK (output_tokens BETWEEN 1 AND 250000);
    ALTER TABLE agent_run_steps
      ADD COLUMN IF NOT EXISTS requested_output integer,
      ADD COLUMN IF NOT EXISTS effective_output integer,
      ADD COLUMN IF NOT EXISTS finish_reason text,
      ADD COLUMN IF NOT EXISTS failure_code text;`.execute(db);
}

export async function migrateMediaSpecialists(db: Kysely<DB>) {
  await seedSpecialists(db, ['tpl-podcast-executor', 'tpl-infographic-executor']);
}

export async function migrateSpecialists(db: Kysely<DB>) {
  return seedSpecialists(db);
}

async function seedSpecialists(db: Kysely<DB>, additions?: string[]) {
  const apply = async (tx: Kysely<DB>) => {
    await sql`SELECT pg_advisory_xact_lock(72824,18)`.execute(tx);
    if (!additions) await sql`
 CREATE TABLE IF NOT EXISTS agent_versions (
  version bigserial PRIMARY KEY, agent_id text NOT NULL, snapshot jsonb NOT NULL, created_at timestamptz DEFAULT now());
 CREATE INDEX IF NOT EXISTS agent_version_latest ON agent_versions(agent_id,version DESC);
 CREATE TABLE IF NOT EXISTS agent_workspace_assignments (
  agent_id text PRIMARY KEY REFERENCES agent(id) ON DELETE CASCADE, surfaces text[] NOT NULL,
  description text NOT NULL, auto_fallback boolean NOT NULL DEFAULT true, max_tokens integer NOT NULL DEFAULT 64000 CHECK(max_tokens BETWEEN 1000 AND 500000),
  revision int NOT NULL DEFAULT 1);
 CREATE TABLE IF NOT EXISTS agent_assignment_versions(
   agent_id text NOT NULL REFERENCES agent(id) ON DELETE CASCADE, revision int NOT NULL,
   settings jsonb NOT NULL, created_at timestamptz DEFAULT now(), PRIMARY KEY(agent_id,revision));
 CREATE TABLE IF NOT EXISTS agent_teams (
  id text PRIMARY KEY,name text NOT NULL,version int NOT NULL DEFAULT 1,published boolean NOT NULL DEFAULT true,
  pilot boolean NOT NULL DEFAULT false);
 CREATE TABLE IF NOT EXISTS agent_team_versions (
  team_id text REFERENCES agent_teams(id), version int NOT NULL, name text NOT NULL, members text[] NOT NULL,
  surfaces text[] NOT NULL, author integer, created_at timestamptz DEFAULT now(), PRIMARY KEY(team_id,version),
  max_run_tokens integer NOT NULL DEFAULT 500000 CHECK(max_run_tokens BETWEEN 1000 AND 2000000),
  CHECK(cardinality(members) BETWEEN 2 AND 4));
 CREATE TABLE IF NOT EXISTS agent_routing_rules (key text PRIMARY KEY, keywords text NOT NULL);
 CREATE TABLE IF NOT EXISTS agent_runs (
  id uuid PRIMARY KEY, user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE, organization_id integer,
  thread_id text REFERENCES threads(id) ON DELETE CASCADE, surface text NOT NULL, request_id uuid NOT NULL,
  selection jsonb NOT NULL, name text NOT NULL, status text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz, message_id text, UNIQUE(user_id,request_id));
 CREATE INDEX IF NOT EXISTS agent_history ON agent_runs(organization_id,created_at DESC);
 CREATE INDEX IF NOT EXISTS agent_thread_history ON agent_runs(thread_id,created_at DESC);
 CREATE TABLE IF NOT EXISTS agent_run_steps (
  run_id uuid REFERENCES agent_runs(id) ON DELETE CASCADE, step int NOT NULL, agent_id text NOT NULL, version text NOT NULL,
  model text NOT NULL,primary_model text,fallback_reason text,status text NOT NULL,started_at timestamptz DEFAULT now(),finished_at timestamptz,
  tokens integer, PRIMARY KEY(run_id,step));
 CREATE TABLE IF NOT EXISTS agent_evaluations (
  run_id uuid PRIMARY KEY REFERENCES agent_runs ON DELETE CASCADE,
  scenario text NOT NULL, direct_model text, direct_ms integer, direct_tokens integer,
  verdict text CHECK(verdict IN ('direct','assisted','tie','reject')));
 CREATE TABLE IF NOT EXISTS agent_champ_analysis (
  run_id uuid PRIMARY KEY REFERENCES champ_reports(run_id) ON DELETE CASCADE, state text NOT NULL,
  result text, started_at timestamptz);
 CREATE OR REPLACE FUNCTION record_agent_change() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
 IF TG_OP='INSERT' OR (to_jsonb(NEW)-'updated_at') IS DISTINCT FROM (to_jsonb(OLD)-'updated_at') THEN
 INSERT INTO agent_versions(agent_id,snapshot) VALUES (NEW.id,to_jsonb(NEW));
 END IF;
 RETURN NEW;
 END $$;
 DROP TRIGGER IF EXISTS registry_revision ON agent;
 CREATE TRIGGER registry_revision AFTER INSERT OR UPDATE ON agent FOR EACH ROW EXECUTE FUNCTION record_agent_change();
 INSERT INTO agent_versions(agent_id,snapshot) SELECT a.id,to_jsonb(a) FROM agent a
 WHERE NOT EXISTS(SELECT FROM agent_versions v WHERE v.agent_id=a.id);
 `.execute(tx);
    for (const [id, p] of Object.entries(specialists)) {
      if (additions && !additions.includes(id)) continue;
      const tool = mediaRoles.get(id);
      const added = await sql`INSERT INTO agent(id,name,role_family,system_prompt,tool_allowlist,config,enabled)
     VALUES(${id},${p.name},${p.role},${p.description},${JSON.stringify(tool ? [tool] : [])}::jsonb,'{}',true) ON CONFLICT DO NOTHING`.execute(tx);
      if (additions && !added.numAffectedRows) continue;
      await sql`INSERT INTO agent_workspace_assignments(agent_id,surfaces,description)
   VALUES(${id},${p.workspaces}::text[],${p.description}) ON CONFLICT DO NOTHING`.execute(tx);
      await sql`INSERT INTO agent_routing_rules VALUES(${'agent:' + id},${p.keywords}) ON CONFLICT DO NOTHING`.execute(
        tx,
      );
    }
    await sql`INSERT INTO agent_assignment_versions(agent_id,revision,settings)
     SELECT w.agent_id,w.revision,to_jsonb(w)||jsonb_build_object('keywords',r.keywords)
     FROM agent_workspace_assignments w LEFT JOIN agent_routing_rules r ON r.key='agent:'||w.agent_id ON CONFLICT DO NOTHING`.execute(
      tx,
    );
    if (additions) return;
    for (const t of presets) {
      const created = await sql`INSERT INTO agent_teams(id,name,pilot) VALUES(${t.id},${t.name},${t.pilot})
   ON CONFLICT DO NOTHING RETURNING id`.execute(tx);
      if (!created.rows.length) continue;
      await sql`INSERT INTO agent_team_versions(team_id,version,name,members,surfaces)
    VALUES(${t.id},1,${t.name},${t.members}::text[],${t.surfaces}::text[])`.execute(tx);
      await sql`INSERT INTO agent_routing_rules VALUES(${'team:' + t.id},${t.keywords}) ON CONFLICT DO NOTHING`.execute(
        tx,
      );
    }
  };
  if (db.isTransaction) await apply(db);
  else await db.transaction().execute(apply);
}
