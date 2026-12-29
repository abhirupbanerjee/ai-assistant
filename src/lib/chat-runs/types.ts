import type { ProcessingDetails, StreamEvent } from '@/types';

// The stage and its expandable activity share a version. Content and
// keep-alives must never be taken as evidence that an update was received.
export type ChatStreamEvent = StreamEvent & { progressVersion?: number };

// Only display fields from the active turn. Expansion belongs to the viewer.
export type ChatActivity = Pick<ProcessingDetails,
  'phase' | 'skills' | 'operationLog' | 'toolsExecuted' | 'handover'
>;

export type Decision = Extract<
  StreamEvent,
  { type: 'hitl_preflight' | 'hitl_plan_approval' | 'subagent_human_approval_needed' }
>;

export interface ChatRunSnapshot {
  threadId: string;
  submissionId: string;
  messageId: string | null;
  answerId: string | null;
  state: 'running' | 'completed' | 'failed' | 'cancelled';
  status: string;
  version: number;
  updatedAt: string;
  planId: string | null;
  activity?: ChatActivity;
  decision?: Decision;
}
