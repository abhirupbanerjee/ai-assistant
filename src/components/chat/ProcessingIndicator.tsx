/**
 * Processing Indicator Component
 *
 * Unified progressive disclosure UI for streaming chat:
 * - Collapsed bar showing current phase (default)
 * - Expandable panel with skills, tool execution status, and agent task progress
 * - Real-time updates during tool execution
 * - Handles both normal mode (RAG/LLM/TOOL) and agent mode (Plan/Execute/Check/Summarize)
 */

'use client';

import { useLayoutEffect, useMemo, useRef } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Search,
  Wrench,
  Sparkles,
  CheckCircle,
  CheckCircle2,
  XCircle,
  Loader2,
  Zap,
  Pause,
  Play,
  Square,
  FileText,
  Globe,
  Youtube,
  AlertCircle,
  AlertTriangle,
  Brain,
  ClipboardCheck,
} from 'lucide-react';
import type { ProcessingDetails, StreamPhase, ToolExecutionState, OperationLogEntry, UploadExtractionState, ContextTruncationWarning } from '@/types';
import type { AutonomousPlanState } from '@/hooks/useStreamingChat';
import TaskCard from './TaskCard';

interface ProcessingIndicatorProps {
  details: ProcessingDetails;
  // A suspended stream may still report an earlier tool after the phone wakes.
  serverStatus?: string;
  onToggleExpand: () => void;
  // Agent mode control
  isAutonomous?: boolean;
  isPaused?: boolean;
  isStopped?: boolean;
  onPause?: () => void;
  onResume?: () => void;
  onStop?: () => void;
  // Agent task list (unified — replaces separate AutonomousTaskList)
  autonomousPlan?: AutonomousPlanState | null;
  onSkipTask?: (taskId: number) => void;
}

/**
 * Get phase display info
 */
function getPhaseInfo(phase: StreamPhase): { icon: React.ReactNode; label: string; color: string } {
  switch (phase) {
    case 'init':
      return {
        icon: <Loader2 size={16} className="animate-spin" />,
        label: 'Starting...',
        color: 'text-gray-600',
      };
    case 'rag':
      return {
        icon: <Search size={16} />,
        label: 'Searching knowledge base...',
        color: 'text-blue-600',
      };
    case 'clarifying_question':
      return {
        icon: <Pause size={16} />,
        label: 'Waiting for your input...',
        color: 'text-amber-600',
      };
    case 'tools':
      return {
        icon: <Wrench size={16} />,
        label: 'Executing tools...',
        color: 'text-purple-600',
      };
    case 'generating':
      return {
        icon: <Sparkles size={16} />,
        label: 'Generating response...',
        color: 'text-green-600',
      };
    case 'agent_planning':
      return {
        icon: <Brain size={16} className="animate-pulse" />,
        label: 'Planning tasks...',
        color: 'text-indigo-600',
      };
    case 'agent_executing':
      return {
        icon: <Wrench size={16} className="animate-spin" />,
        label: 'Executing tasks...',
        color: 'text-purple-600',
      };
    case 'agent_checking':
      return {
        icon: <ClipboardCheck size={16} />,
        label: 'Checking quality...',
        color: 'text-cyan-600',
      };
    case 'agent_summarizing':
      return {
        icon: <FileText size={16} className="animate-pulse" />,
        label: 'Summarizing results...',
        color: 'text-teal-600',
      };
    case 'complete':
      return {
        icon: <CheckCircle2 size={16} />,
        label: 'Complete',
        color: 'text-gray-600',
      };
    default:
      return {
        icon: <Loader2 size={16} className="animate-spin" />,
        label: 'Processing...',
        color: 'text-gray-600',
      };
  }
}

/**
 * Get tool status icon
 */
function getToolStatusIcon(status: ToolExecutionState['status']): React.ReactNode {
  switch (status) {
    case 'pending':
      return <div className="w-3 h-3 rounded-full bg-gray-300" />;
    case 'running':
      return <Loader2 size={12} className="animate-spin text-blue-500" />;
    case 'success':
      return <CheckCircle2 size={12} className="text-green-500" />;
    case 'error':
      return <XCircle size={12} className="text-red-500" />;
  }
}

/**
 * Format duration in ms to human readable
 */
function formatDuration(ms?: number): string {
  if (ms === undefined) return '';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Get upload source type icon
 */
function getUploadTypeIcon(sourceType: UploadExtractionState['sourceType']): React.ReactNode {
  switch (sourceType) {
    case 'file':
      return <FileText size={12} className="text-blue-500" />;
    case 'web':
      return <Globe size={12} className="text-green-500" />;
    case 'youtube':
      return <Youtube size={12} className="text-red-500" />;
  }
}

/**
 * Get upload status icon
 */
function getUploadStatusIcon(status: UploadExtractionState['status']): React.ReactNode {
  switch (status) {
    case 'pending':
      return <div className="w-3 h-3 rounded-full bg-gray-300" />;
    case 'extracting':
      return <Loader2 size={12} className="animate-spin text-blue-500" />;
    case 'success':
      return <CheckCircle2 size={12} className="text-green-500" />;
    case 'error':
      return <AlertCircle size={12} className="text-red-500" />;
  }
}

/**
 * Format content length to human readable
 */
function formatContentLength(length?: number): string {
  if (!length) return '';
  if (length < 1000) return `${length} chars`;
  return `${(length / 1000).toFixed(1)}k chars`;
}

// ============ Agent Task Components ============

// ============ Main Component ============

export default function ProcessingIndicator({
  details,
  serverStatus,
  onToggleExpand,
  isAutonomous = false,
  isPaused = false,
  isStopped = false,
  onPause,
  onResume,
  onStop,
  autonomousPlan,
  onSkipTask,
}: ProcessingIndicatorProps) {
  const phaseInfo = getPhaseInfo(details.phase);
  const isAgentPhase = details.phase.startsWith('agent_');
  const operations = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  // Keep the latest activity visible without moving the conversation or
  // pulling someone away from an earlier operation they scrolled back to.
  useLayoutEffect(() => {
    const list = operations.current;
    if (!list) followLatest.current = true;
    else if (followLatest.current) list.scrollTop = list.scrollHeight;
  }, [details.isExpanded, details.operationLog, details.toolsExecuted]);

  // Find currently running tool for collapsed view
  const runningTool = useMemo(() => {
    return details.toolsExecuted.find(t => t.status === 'running');
  }, [details.toolsExecuted]);

  // Count completed and total tools
  const toolStats = useMemo(() => {
    const completed = details.toolsExecuted.filter(t => t.status === 'success' || t.status === 'error').length;
    const total = details.toolsExecuted.length;
    return { completed, total };
  }, [details.toolsExecuted]);

  // Agent task progress
  const agentProgress = useMemo(() => {
    if (!autonomousPlan) return null;
    const completed = autonomousPlan.tasks.filter(t => ['done', 'skipped', 'needs_review'].includes(t.status)).length;
    const total = autonomousPlan.tasks.length;
    const current = autonomousPlan.tasks.find(t => t.status === 'running');
    return { completed, total, current, percent: total > 0 ? (completed / total) * 100 : 0 };
  }, [autonomousPlan]);

  // Build collapsed label
  const collapsedLabel = useMemo(() => {
    if (serverStatus) return serverStatus;
    if (isPaused && details.phase !== 'complete') return 'Pausing after current task...';
    if (isAgentPhase && agentProgress) {
      if (details.phase === 'agent_executing' && agentProgress.current) {
        return `Task ${agentProgress.completed + 1}/${agentProgress.total}: ${agentProgress.current.description.substring(0, 40)}${agentProgress.current.description.length > 40 ? '...' : ''}`;
      }
    }
    if (details.phase === 'tools' && runningTool) return runningTool.action ?? `Running ${runningTool.displayName}...`;
    return details.statusMessage || phaseInfo.label;
  }, [serverStatus, isPaused, isAgentPhase, agentProgress, details.phase, details.statusMessage, runningTool, phaseInfo.label]);

  return (
    <div className="bg-gray-50 border border-gray-200 rounded-xl overflow-hidden relative">
      {/* Paused/Stopped Banner */}
      {(isPaused || isStopped) && isAutonomous && (
        <div className={`px-4 py-1.5 text-xs font-medium ${
          isPaused
            ? 'bg-yellow-50 text-yellow-700 border-b border-yellow-200'
            : 'bg-orange-50 text-orange-700 border-b border-orange-200'
        }`}>
          {isPaused
            ? `Paused at ${agentProgress?.completed ?? 0}/${agentProgress?.total ?? 0} tasks`
            : `Stopped at ${agentProgress?.completed ?? 0}/${agentProgress?.total ?? 0} tasks`}
        </div>
      )}

      {details.handover && details.phase !== 'complete' && details.phase !== 'error' && (
        <div role="status" aria-atomic="true" className="border-b border-slate-200 bg-white px-3 py-2 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-x-1.5 text-xs font-medium text-slate-700">
            <span>{details.handover.from}</span>
            <span aria-hidden="true">→</span>
            <span className="sr-only">handed over to</span>
            <span className="text-blue-700">{details.handover.to}</span>
            {details.handover.revising && (
              <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-900">Revision {details.handover.revision} requested</span>
            )}
          </div>
          {details.handover.summary && <p className="mt-1 text-sm leading-5 text-slate-700">{details.handover.summary}</p>}
        </div>
      )}

      {/* Collapsed Bar */}
      <div className="flex items-center">
        <button
          aria-expanded={details.isExpanded}
          onClick={onToggleExpand}
          className="min-w-0 flex-1 flex gap-2 items-center justify-between px-3 py-2 hover:bg-gray-100 transition-colors"
        >
          <div className="flex min-w-0 items-center gap-2">
            <div className={`${phaseInfo.color}`}>
              {phaseInfo.icon}
            </div>
            <span title={collapsedLabel} className={`line-clamp-2 text-left text-sm font-medium [overflow-wrap:anywhere] ${phaseInfo.color}`}>
              {collapsedLabel}
            </span>
            {/* Phase badge */}
            {isAgentPhase && agentProgress && (
              <span className="text-xs text-gray-500">
                ({agentProgress.completed}/{agentProgress.total})
              </span>
            )}
            {details.phase === 'tools' && toolStats.total > 0 && (
              <span className="text-xs text-gray-500">
                ({toolStats.completed}/{toolStats.total})
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {details.skills.length > 0 && (
              <span className="whitespace-nowrap text-xs text-gray-500 bg-gray-200 px-2 py-0.5 rounded-full">
                {details.skills.length} skill{details.skills.length !== 1 ? 's' : ''}
              </span>
            )}
            {details.isExpanded ? (
              <ChevronUp size={16} className="text-gray-400" />
            ) : (
              <ChevronDown size={16} className="text-gray-400" />
            )}
          </div>
        </button>

        {isAutonomous && details.phase !== 'complete' && !isStopped && (
          <div className="flex shrink-0 items-center gap-1 pr-1">
            {isPaused ? (
              <button
                onClick={(e) => { e.stopPropagation(); onResume?.(); }}
                className="p-1.5 rounded-lg text-green-500 hover:bg-green-50 hover:text-green-600 transition-colors"
                title="Resume execution"
              >
                <Play size={18} />
              </button>
            ) : (
              <button
                onClick={(e) => { e.stopPropagation(); onPause?.(); }}
                className="p-1.5 rounded-lg text-yellow-500 hover:bg-yellow-50 hover:text-yellow-600 transition-colors"
                title="Pause after current task"
              >
                <Pause size={18} />
              </button>
            )}
            <button
              onClick={(e) => { e.stopPropagation(); onStop?.(); }}
              className="p-1.5 rounded-lg text-orange-500 hover:bg-orange-50 hover:text-orange-600 transition-colors"
              title="Stop gracefully (keep completed work)"
            >
              <Square size={16} />
            </button>
          </div>
        )}
      </div>

      {/* Agent Progress Bar */}
      {agentProgress && agentProgress.total > 0 && (
        <div className="h-1 bg-gray-100">
          <div
            className="h-full bg-gradient-to-r from-purple-500 to-blue-500 transition-all duration-500"
            style={{ width: `${agentProgress.percent}%` }}
          />
        </div>
      )}

      {/* Expanded Details */}
      {details.isExpanded && (
        <div className="border-t border-gray-200 px-4 py-3 bg-white">
          {/* Skills Section */}
          {details.skills.length > 0 && (
            <div className="mb-3">
              <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
                Active Skills
              </h4>
              <div className="flex flex-wrap gap-2">
                {details.skills.map((skill, i) => (
                  <div
                    key={i}
                    className="flex items-center gap-1.5 text-xs bg-purple-50 text-purple-700 px-2 py-1 rounded-full"
                  >
                    <Zap size={10} />
                    <span>{skill.name}</span>
                    {skill.triggerReason && (
                      <span className="text-purple-400">
                        ({skill.triggerReason})
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Operations — unified chronological log (RAG, MEMORY, LLM, TOOL) */}
          {((details.operationLog?.length ?? 0) > 0 || details.toolsExecuted.length > 0) && (
            <div className="mb-3">
              <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
                Operations
              </h4>
              <div
                ref={operations}
                role="log"
                aria-label="Operations"
                className="max-h-[16dvh] space-y-1.5 overflow-y-auto md:max-h-[20dvh]"
                onScroll={({ currentTarget: list }) => {
                  followLatest.current = list.scrollHeight - list.scrollTop - list.clientHeight < 12;
                }}
              >
                {[
                  ...(details.operationLog ?? []).map(e => ({ ...e, _kind: 'log' as const, category: (e as any).category || 'system' })),
                  ...details.toolsExecuted.map(t => ({
                    ...t,
                    _kind: 'tool' as const,
                    category: 'tool' as const,
                    timestamp: t.startTime ?? 0,
                  })),
                ]
                  .sort((a, b) => a.timestamp - b.timestamp)
                  .map((item, i) => {
                    const badgeColor =
                      item.category === 'rag' ? 'bg-blue-100 text-blue-700' :
                      item.category === 'llm' ? 'bg-amber-100 text-amber-700' :
                      item.category === 'memory' ? 'bg-purple-100 text-purple-700' :
                      'bg-green-100 text-green-700';

                    const tool = item._kind === 'tool' ? item : undefined;
                    const limited = tool?.outcome === 'limited';
                    const skipped = tool?.outcome === 'skipped';
                    const failed = tool?.status === 'error' && !limited && !skipped;
                    const tone = limited ? 'text-amber-700' : skipped ? 'text-gray-500' : failed ? 'text-red-600' : 'text-gray-700';
                    return (
                      <div key={i} className={`flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs [overflow-wrap:anywhere] ${tone}`}>
                        <span className={`px-1.5 py-0.5 rounded font-medium ${limited ? 'bg-amber-100' : skipped ? 'bg-gray-100' : failed ? 'bg-red-100' : badgeColor}`}>
                          {limited ? 'LIMIT' : skipped ? 'SKIPPED' : tool?.outcome === 'quota' ? 'QUOTA' : item.category.toUpperCase()}
                        </span>
                        {tool && !limited && !skipped && getToolStatusIcon(tool.status)}
                        <span className="min-w-0">{item._kind === 'tool' ? item.displayName : item.message}</span>
                        {tool?.status === 'success' && tool.outcome === 'recovered' && (
                          <span className="text-green-700">Recovered after retry</span>
                        )}
                        {tool?.duration !== undefined && <span className="text-gray-500">{formatDuration(tool.duration)}</span>}
                        {failed && tool?.name === 'image_gen' && !tool.error && (
                          <span>Image generation failed</span>
                        )}
                        {tool?.error && <span className="min-w-0 basis-full">{tool.error}</span>}
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          {/* User Uploads Section */}
          {details.userUploads && details.userUploads.length > 0 && (
            <div>
              <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
                User Uploads ({details.userUploads.length})
              </h4>
              <div className="space-y-2">
                {details.userUploads.map((upload, i) => (
                  <div
                    key={i}
                    className="bg-gray-50 rounded-lg p-2"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        {getUploadStatusIcon(upload.status)}
                        {getUploadTypeIcon(upload.sourceType)}
                        <span className={`text-sm ${upload.status === 'error' ? 'text-red-600' : 'text-gray-700'} truncate max-w-[200px]`} title={upload.filename}>
                          {upload.filename}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        {upload.contentLength && upload.status === 'success' && (
                          <span className="text-xs text-gray-400">
                            {formatContentLength(upload.contentLength)}
                          </span>
                        )}
                        {upload.status === 'extracting' && (
                          <span className="text-xs text-blue-500">
                            Extracting...
                          </span>
                        )}
                      </div>
                    </div>
                    {upload.contentPreview && upload.status === 'success' && (
                      <div className="mt-1.5 text-xs text-gray-500 bg-white rounded p-1.5 border border-gray-100">
                        <span className="line-clamp-2">{upload.contentPreview}</span>
                      </div>
                    )}
                    {upload.error && (
                      <div className="mt-1.5 text-xs text-red-500">
                        {upload.error}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Agent Task List (in expanded view) */}
          {autonomousPlan && autonomousPlan.tasks.length > 0 && (
            <div className="mb-3">
              <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
                Task Plan: {autonomousPlan.title}
              </h4>
              <div className="space-y-0">
                {autonomousPlan.tasks.map((task, index) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    isLast={index === autonomousPlan.tasks.length - 1}
                    onSkip={onSkipTask ? () => onSkipTask(task.id) : undefined}
                    compact
                  />
                ))}
              </div>
              {/* Telemetry summary */}
              {autonomousPlan.stats && (
                <div className="mt-2 pt-2 border-t border-gray-100 grid grid-cols-3 gap-2 text-xs">
                  <div className="text-center p-1.5 bg-blue-50 rounded">
                    <div className="font-medium text-blue-700">
                      {autonomousPlan.stats.tokens_used?.toLocaleString() || 0}
                    </div>
                    <div className="text-blue-600">Tokens</div>
                  </div>
                  <div className="text-center p-1.5 bg-purple-50 rounded">
                    <div className="font-medium text-purple-700">{autonomousPlan.stats.llm_calls || 0}</div>
                    <div className="text-purple-600">LLM Calls</div>
                  </div>
                  <div className="text-center p-1.5 bg-cyan-50 rounded">
                    <div className="font-medium text-cyan-700">{autonomousPlan.stats.web_searches || 0}</div>
                    <div className="text-cyan-600">Searches</div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Truncation Warnings Section */}
          {details.truncationWarnings && details.truncationWarnings.length > 0 && (
            <div className="mb-3">
              <h4 className="text-xs font-semibold text-amber-600 uppercase tracking-wide mb-2 flex items-center gap-1">
                <AlertTriangle size={12} />
                Content Truncated
              </h4>
              <div className="space-y-1.5">
                {details.truncationWarnings.map((warning, i) => (
                  <div
                    key={i}
                    className="flex items-start gap-2 text-sm bg-amber-50 text-amber-700 rounded-lg p-2"
                  >
                    <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
                    <div>
                      <span className="font-medium">{warning.filename}</span>
                      <p className="text-xs text-amber-600">{warning.message}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Empty state */}
          {!autonomousPlan && !details.operationLog?.length && details.skills.length === 0 && details.toolsAvailable.length === 0 && details.toolsExecuted.length === 0 && (!details.userUploads || details.userUploads.length === 0) && (!details.truncationWarnings || details.truncationWarnings.length === 0) && (
            <p className="text-sm text-gray-500 text-center py-2">
              No additional processing details
            </p>
          )}
        </div>
      )}
    </div>
  );
}
