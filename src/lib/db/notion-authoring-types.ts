import type { Generated } from 'kysely';
import type { MutationOutcome } from '@/types/hosted-connectors';
export interface NotionWriteGrantsTable {
  binding_id: string; owner_id: number; organization_id: number;
  binding_revision: number; revision: number; enabled: boolean; root_ids: string; scope_digest: string;
  updated_at: Generated<string>;
}
/** One bounded task doubles as its one-operation authorization and mutation ledger.
 * Separate from v1 main-chat run FKs so profile tasks do not forge chat turns. */
export interface NotionDraftTasksTable {
  id: string; owner_id: number; organization_id: number; binding_id: string; connection_id: string;
  request_digest: string; envelope_ciphertext: string; manifest_ciphertext: string | null; manifest_digest: string | null;
  outcome: MutationOutcome; receipt: string | null; expires_at: string;
  created_at: Generated<string>; updated_at: Generated<string>;
}
export interface NotionDraftLocksTable {
  connection_id: string; target_id: string; task_id: string; owner_id: number; organization_id: number;
}
export interface NotionAppDraftsTable {
  connection_id: string; page_id: string; binding_id: string; owner_id: number; organization_id: number;
  generation: number; binding_revision: number; grant_revision: number; record_ciphertext: string;
}
