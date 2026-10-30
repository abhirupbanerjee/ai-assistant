import { sql, type Kysely } from 'kysely';
import type { DB } from './db-types';

export const HOSTED_CONNECTORS_MIGRATION_ID = '2026-10-25-hosted-connectors-v1';
export const HOSTED_CONNECTORS_SCHEMA = `
CREATE TABLE IF NOT EXISTS mcp_connections (
  id TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'notion_mcp' CHECK (provider = 'notion_mcp'),
  resource TEXT NOT NULL CHECK (resource = 'https://mcp.notion.com/mcp'),
  issuer TEXT NOT NULL CHECK (issuer = 'https://mcp.notion.com'),
  status TEXT NOT NULL CHECK (status IN ('pending','connected','identity_unresolved','reconnect_required','disconnected')),
  remote_user_id TEXT, remote_workspace_id TEXT,
  generation INTEGER NOT NULL DEFAULT 1 CHECK (generation > 0),
  token_revision INTEGER NOT NULL DEFAULT 0,
  registration_ciphertext TEXT, grant_ciphertext TEXT,
  expires_at TIMESTAMPTZ,
  refresh_lease TEXT, refresh_lease_until TIMESTAMPTZ,
  oauth_started_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, owner_id, organization_id),
  CHECK ((remote_user_id IS NULL) = (remote_workspace_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS mcp_connection_remote_identity ON mcp_connections(owner_id, organization_id, resource, remote_user_id, remote_workspace_id) WHERE remote_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS mcp_connection_owner ON mcp_connections(owner_id, organization_id);
CREATE TABLE IF NOT EXISTS mcp_oauth_pending (
  state_hash TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  generation INTEGER NOT NULL, session_hash TEXT NOT NULL,
  context_ciphertext TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL, consumed_at TIMESTAMPTZ,
  FOREIGN KEY (connection_id, owner_id, organization_id) REFERENCES mcp_connections(id, owner_id, organization_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS mcp_oauth_pending_expiry ON mcp_oauth_pending(expires_at);
CREATE TABLE IF NOT EXISTS knowledge_bindings (
  id TEXT PRIMARY KEY, connection_id TEXT NOT NULL,
  owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0), contract TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (id, owner_id, organization_id),
  FOREIGN KEY (connection_id, owner_id, organization_id) REFERENCES mcp_connections(id, owner_id, organization_id)
);
CREATE TABLE IF NOT EXISTS knowledge_runs (
  id TEXT PRIMARY KEY, binding_id TEXT NOT NULL,
  owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  submission_id TEXT NOT NULL, contract TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created','active','succeeded','failed','uncertain','canceled')),
  checkpoint TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (owner_id, organization_id, submission_id), UNIQUE (id, owner_id, organization_id),
  FOREIGN KEY (binding_id, owner_id, organization_id) REFERENCES knowledge_bindings(id, owner_id, organization_id)
);
CREATE TABLE IF NOT EXISTS chat_source_turns (
  id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id),
  organization_id INTEGER NOT NULL REFERENCES organizations(id),
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL, policy TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (owner_id, organization_id, thread_id, submission_id), UNIQUE (id, owner_id, organization_id)
);
CREATE TABLE IF NOT EXISTS connector_evidence (
  id TEXT PRIMARY KEY, turn_id TEXT NOT NULL, owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  record TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (turn_id, owner_id, organization_id) REFERENCES chat_source_turns(id, owner_id, organization_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS connector_evidence_turn ON connector_evidence(turn_id);
CREATE INDEX IF NOT EXISTS connector_evidence_expiry ON connector_evidence(expires_at);
CREATE TABLE IF NOT EXISTS connector_task_authorizations (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL, owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  contract TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (id, owner_id, organization_id),
  FOREIGN KEY (run_id, owner_id, organization_id) REFERENCES knowledge_runs(id, owner_id, organization_id)
);
CREATE TABLE IF NOT EXISTS connector_mutations (
  id TEXT PRIMARY KEY, authorization_id TEXT NOT NULL, owner_id INTEGER NOT NULL, organization_id INTEGER NOT NULL,
  operation_key TEXT NOT NULL, manifest_digest TEXT NOT NULL, manifest TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('prepared','dispatched','queued','accepted_unverified','succeeded','failed_no_side_effect','partial','canceled_before_dispatch','uncertain')),
  claim_token TEXT, lease_until TIMESTAMPTZ, receipt TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (authorization_id, operation_key),
  FOREIGN KEY (authorization_id, owner_id, organization_id) REFERENCES connector_task_authorizations(id, owner_id, organization_id)
);
CREATE INDEX IF NOT EXISTS connector_mutations_unsettled ON connector_mutations(outcome, lease_until) WHERE outcome IN ('dispatched','queued','accepted_unverified','partial','uncertain');
`;

/** Independent advisory lock + in-transaction version check protects concurrent workers. */
export async function migrateHostedConnectors(database: Kysely<DB>) {
  await database.transaction().execute(async trx => {
    await sql`SELECT pg_advisory_xact_lock(1729042510)`.execute(trx);
    const applied = await sql<{ id: string }>`SELECT id FROM _migrations WHERE id = ${HOSTED_CONNECTORS_MIGRATION_ID}`.execute(trx);
    if (applied.rows.length) return;
    await sql.raw(HOSTED_CONNECTORS_SCHEMA).execute(trx);
    await sql`INSERT INTO _migrations(id) VALUES (${HOSTED_CONNECTORS_MIGRATION_ID})`.execute(trx);
  });
}
