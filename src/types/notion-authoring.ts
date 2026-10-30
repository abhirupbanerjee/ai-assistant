import type { ConnectionScope, MutationOutcome } from './hosted-connectors';

/** User-authored structured scope. Never accepted from an LLM/tool call. One ID = one operation. */
export type NotionDraftIntent = {
  version: 1; operationId: string; bindingId: string; bindingRevision: number; grantRevision: number;
  taskText: string; rootId: string;
  /** Optional main-chat context must currently select Notion and this binding. */
  threadId?: string; sourcePolicyRevision?: number;
} & ({ action: 'draft_create'; title: string; body: string } |
  { action: 'draft_append'; pageId: string; expectedBodyHash: string; anchor: string; body: string });

export interface NotionDraftEnvelope {
  version: 1; scope: ConnectionScope; intent: NotionDraftIntent;
  bindingDigest: string; requestDigest: string; grantRevision: number;
  operations: readonly ['draft_create'] | readonly ['draft_append'];
  maxOperations: 1; maxBytes: number; expiresAt: string;
}
export interface NotionDraftReceipt {
  version: 1; operationId: string; outcome: MutationOutcome; saved: boolean;
  resourceId?: string; location?: string; providerTaskId?: string;
  warnings: string[]; bodyHash?: string;
}
export interface NotionDraftRecord {
  pageId: string; rootId: string; bodyHash: string; title: string; bindingId: string;
}
export interface NotionWriteGrant {
  bindingId: string; bindingRevision: number; revision: number; rootIds: string[]; enabled: boolean;
}
