import type { Generated } from 'kysely';
export interface McpConnectionsTable {
  id: string; owner_id: number; organization_id: number; provider: 'notion_mcp';
  resource: string; issuer: string;
  status: 'pending' | 'connected' | 'identity_unresolved' | 'reconnect_required' | 'disconnected';
  remote_user_id: string | null; remote_workspace_id: string | null;
  generation: Generated<number>; token_revision: Generated<number>;
  registration_ciphertext: string | null; grant_ciphertext: string | null;
  expires_at: string | null; refresh_lease: string | null; refresh_lease_until: string | null;
  oauth_started_at: string | null; created_at: Generated<string>; updated_at: Generated<string>;
}
export interface McpOAuthPendingTable {
  state_hash: string; connection_id: string; owner_id: number; organization_id: number;
  generation: number; session_hash: string; context_ciphertext: string;
  expires_at: string; consumed_at: string | null;
}
export interface KnowledgeBindingsTable {
  id: string; connection_id: string; owner_id: number; organization_id: number;
  revision: number; contract: string; created_at: Generated<string>;
}
export interface KnowledgeRunsTable {
  id: string; binding_id: string; owner_id: number; organization_id: number;
  submission_id: string; contract: string; status: Generated<'created' | 'active' | 'succeeded' | 'failed' | 'uncertain' | 'canceled'>;
  checkpoint: string | null; created_at: Generated<string>;
}
export interface ChatSourceTurnsTable {
  id: string; owner_id: number; organization_id: number; thread_id: string;
  submission_id: string; policy: string; created_at: Generated<string>;
  request_digest: Generated<string | null>; output_checkpoint: Generated<string | null>;
}
export interface ConnectorEvidenceTable {
  id: string; turn_id: string; owner_id: number; organization_id: number;
  record: string; expires_at: string; created_at: Generated<string>;
}
export interface ConnectorTaskAuthorizationsTable {
  id: string; run_id: string; owner_id: number; organization_id: number;
  contract: string; expires_at: string; revoked_at: string | null; created_at: Generated<string>;
}
export interface ConnectorMutationsTable {
  id: string; authorization_id: string; owner_id: number; organization_id: number;
  operation_key: string; manifest_digest: string; manifest: string;
  outcome: import('@/types/hosted-connectors').MutationOutcome;
  claim_token: string | null; lease_until: string | null; receipt: string | null;
  created_at: Generated<string>; updated_at: Generated<string>;
}
