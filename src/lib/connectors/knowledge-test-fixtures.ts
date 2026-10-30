import type { KnowledgeBindingContract, SourcePolicy } from '@/types/hosted-connectors';
export const rootId = '123456781234123412341234567890ab';
export const readBinding: KnowledgeBindingContract = { version: 1, revision: 1, scope: { userId: 1, organizationId: 1,
  categoryId: 2, grantRevision: 1, connectionId: 'connection', generation: 1, remoteUserId: 'person', remoteWorkspaceId: 'workspace' },
navigationRoot: rootId, instructionRoots: [], templateRoots: [], readResources: [rootId], draftWriteResources: [], relationResources: [], schemaHashes: {}, timezone: 'UTC' };
export const selectedPolicy: SourcePolicy = { version: 1, mode: 'selected', sources: ['notion'], webEnabled: false };
