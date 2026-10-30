/** Server-owned contracts. Provider content and tool annotations never grant authority. */
export type ConnectorSource = 'notion' | 'google_drive' | 'onedrive';
/** One explicit, server-validated binding per selected provider. bindingId is a Notion-only legacy alias. */
export type ProviderBindingSelection = Partial<Record<ConnectorSource, string>>;
export interface ConnectorPrincipal {
  readonly userId: number;
  readonly organizationId: number;
}
export interface ConnectionScope extends ConnectorPrincipal {
  readonly connectionId: string;
  readonly generation: number;
  readonly remoteUserId: string;
  readonly remoteWorkspaceId: string;
  readonly categoryId: number;
  readonly grantRevision: number;
}
export type SourcePolicy =
  | { version: 1; mode: 'auto'; webEnabled: boolean }
  | { version: 1; mode: 'selected'; sources: readonly ConnectorSource[]; webEnabled: false };
export interface KnowledgeBindingContract {
  version: 1;
  scope: ConnectionScope;
  revision: number;
  navigationRoot: string;
  instructionRoots: readonly string[];
  templateRoots: readonly string[];
  readResources: readonly string[];
  draftWriteResources: readonly string[];
  relationResources: readonly string[];
  schemaHashes: Readonly<Record<string, string>>;
  timezone: string;
}
export interface KnowledgeRunContract {
  version: 1;
  bindingId: string;
  binding: KnowledgeBindingContract;
  surface: 'main_chat';
  submissionId: string;
  turnId: string;
  task: string;
  policy: SourcePolicy;
  expiresAt: string;
  budgets: { requests: number; bytes: number; depth: number; mutations: number };
}
/** Drive authority is a binding/account snapshot, never a fabricated hosted-MCP connection. */
export interface DriveEvidenceScope extends ConnectorPrincipal {
  readonly kind: 'drive';
  readonly categoryId: number;
  readonly bindingId: string;
  readonly grantRevision: number;
  readonly accountFingerprint: string;
}
export interface SourceEvidence {
  version: 1;
  sourceId: string;
  turnId: string;
  scope: ConnectionScope | DriveEvidenceScope;
  provider: ConnectorSource;
  transport: 'notion_mcp' | 'rest';
  resourceId: string;
  contentHash: string;
  fetchedAt: string;
  location: string;
  coverage: 'body' | 'property' | 'metadata' | 'partial';
  excerpt: string;
}
/** Public citation excludes connection/principal scope and retained provider bodies. */
export type ConnectorCitation = Pick<SourceEvidence, 'version' | 'sourceId' | 'turnId' | 'provider' | 'transport' |
  'resourceId' | 'contentHash' | 'fetchedAt' | 'location' | 'coverage'>;
export interface TaskAuthorizationContract {
  version: 1;
  runId: string;
  scope: ConnectionScope;
  initiatingMessageId: string;
  operations: readonly ('read' | 'draft_create' | 'draft_edit')[];
  targetResources: readonly string[];
  maxOperations: number;
  maxBytes: number;
  expiresAt: string;
}
export type MutationOutcome = 'prepared' | 'dispatched' | 'queued' | 'accepted_unverified'
  | 'succeeded' | 'failed_no_side_effect' | 'partial' | 'canceled_before_dispatch' | 'uncertain';
export interface MutationReceipt {
  version: 1;
  operationId: string;
  authorizationId: string;
  manifestDigest: string;
  outcome: MutationOutcome;
  providerTaskId?: string;
  resourceIds: readonly string[];
  warnings: readonly string[];
  readbackHashes: Readonly<Record<string, string>>;
}
