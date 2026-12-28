import type { StreamEvent } from '@/types';

// Only events that advance the saved stage need a version. Content and
// keep-alives must never be taken as evidence that a stage was received.
export type ChatStreamEvent = StreamEvent & { progressVersion?: number };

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
  decision?: Decision;
}
