import type { Generated } from 'kysely';
import type { ConnectorSource, SourcePolicy } from '@/types/hosted-connectors';

/** Only immutable, server-validated binding revisions; no hosted-MCP identity for Drive. */
export interface StrictReadRunContract {
  version: 1;
  turnId: string;
  submissionId: string;
  policy: SourcePolicy;
  bindings: Partial<Record<ConnectorSource, { id: string; revision: number }>>;
  expiresAt: string;
  budgets: { requests: number; bytes: number; mutations: 0 };
}
export type StrictReadRunStatus = 'active' | 'succeeded' | 'failed' | 'canceled';
export interface StrictReadRunSummary { bodyReads: number; failedReads: number }
export interface StrictSourceReadRunsTable {
  id: string;
  turn_id: string;
  owner_id: number;
  organization_id: number;
  submission_id: string;
  contract: string;
  status: Generated<'created' | StrictReadRunStatus>;
  checkpoint: string | null;
  created_at: Generated<string>;
}
