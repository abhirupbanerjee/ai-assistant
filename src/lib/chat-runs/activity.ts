import type { OperationLogEntry, StreamEvent } from '@/types/stream';
import { updateToolExecutions } from '../../hooks/tool-executions';
import { specialistOperation } from '../agent-registry/progress';
import type { ChatActivity } from './types';

// Recover a bounded view of the panel, never a replay of the event stream.
// No answer tokens, reasoning, draft findings, approval arguments or files.
export function nextActivity(
  current: ChatActivity | undefined,
  event: StreamEvent,
  timestamp: number,
): ChatActivity | undefined {
  const previous: ChatActivity = current ?? {
    phase: 'init', skills: [], toolsExecuted: [], operationLog: [],
  };
  const append = (entry: OperationLogEntry) =>
    [...previous.operationLog.slice(-99), { ...entry, message: entry.message.slice(0, 300) }];

  switch (event.type) {
    case 'status':
      return previous.phase === event.phase ? current : { ...previous, phase: event.phase };
    case 'specialist': {
      const h = event.handover;
      const handover = h
        ? { from: h.from, to: h.to, revision: h.revision, revising: h.revising, summary: '' }
        : ['started', 'blocked', 'failed'].includes(event.state) ? undefined : previous.handover;
      return { ...previous, handover, operationLog: append(specialistOperation(event, timestamp)) };
    }
    case 'operation_log': {
      // The live style diagnostic can include custom user instructions.
      const message = event.category === 'style' ? 'Resolved response style' : event.message;
      return { ...previous, operationLog: append({ category: event.category, message, timestamp }) };
    }
    case 'context_loaded': {
      const skills = [...previous.skills];
      for (const { name, triggerReason } of event.skills) {
        if (skills.length >= 32) break;
        if (!skills.some(skill => skill.name === name)) skills.push({ name, triggerReason });
      }
      return skills.length === previous.skills.length ? current : { ...previous, skills };
    }
    case 'tool_start':
    case 'tool_end': {
      // Keep call IDs for matching concurrent tools. Omit raw error details.
      const rows = updateToolExecutions(previous.toolsExecuted,
        event.type === 'tool_end' ? { ...event, error: undefined } : event, timestamp);
      if (rows === previous.toolsExecuted) return current;
      return { ...previous, toolsExecuted: rows.slice(-50) };
    }
    case 'model_switch':
      return { ...previous, operationLog: append({
        timestamp, category: 'llm', message: 'Switched model to ' + event.newModel,
      }) };
    default:
      return current;
  }
}
