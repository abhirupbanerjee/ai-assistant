/**
 * Orchestrator Agent
 *
 * Main coordinator for autonomous mode execution:
 * - Plan → Execute → Check → Summarize loop
 * - Budget enforcement at each step
 * - Stuck plan detection
 * - Idempotent state management
 * - Progress streaming
 */

// @ts-nocheck - Type compatibility between TaskPlan and AgentPlan will be addressed in future refactor
import type {
  AgentPlan,
  AgentTask,
  AgentModelConfig,
  ExecutionResult,
  OrchestratorResult,
} from '@/types/agent';
import type { StreamEvent } from '@/types/stream';
import { createPlan } from './planner';
import { executeTask, resolveExecutorModelForTask, type ExecutorCallbacks } from './executor';
import { runSubagentTaskLoop } from './subagent';
import { createSubagentBudget } from './subagent-budget';
import type { SubagentConfig } from '../db/compat/agent-config';
import { generateSummary } from './summarizer';
import { checkTaskQuality } from './checker';
import { GlobalBudgetTracker } from './budget-tracker';
import { detectStuckPlan, getReadyTasks } from './dependency-validator';
import {
  getTaskPlan,
  updateTaskPlanStatus,
  transitionTaskState,
  incrementBudgetUsage,
  getPlanControlStatus,
  createAutonomousPlan,
  stopPlan,
  replacePlanTasks,
  replaceFailedTasks,
  resetFailedTasks,
} from '../db/compat/task-plans';
import { getThreadById } from '../db/compat/threads';

/**
 * Compute the highest budget utilization percentage across all budget dimensions.
 * Returns 0 if plan has no budget configured.
 */
function computeBudgetPct(plan: AgentPlan): number {
  if (!plan.budget) return 0;
  const used = plan.budget_used || { llm_calls: 0, tokens_used: 0, web_searches: 0 };
  const llmPct = plan.budget.max_llm_calls > 0 ? (used.llm_calls / plan.budget.max_llm_calls) * 100 : 0;
  const tokenPct = plan.budget.max_tokens > 0 ? (used.tokens_used / plan.budget.max_tokens) * 100 : 0;
  const searchPct = plan.budget.max_web_searches > 0 ? (used.web_searches / plan.budget.max_web_searches) * 100 : 0;
  return Math.max(llmPct, tokenPct, searchPct);
}

/**
 * Orchestrator callbacks for progress updates
 */
export interface OrchestratorCallbacks {
  // Planning phase callbacks (user-friendly progress)
  onAnalyzing?: () => void;
  onPlanning?: () => void;
  onPlanReady?: (taskCount: number) => void;
  // Execution callbacks (key callbacks support async for progressive streaming)
  onPlanCreated?: (plan: AgentPlan) => void | Promise<void>;
  onTaskStarted?: (task: AgentTask) => void;
  onTaskChecking?: (task: AgentTask) => void; // When checker validates task result
  onTaskCompleted?: (task: AgentTask, result: ExecutionResult) => void | Promise<void>;
  onTaskSummary?: (task: AgentTask, summary: string) => void; // Brief output summary after each task
  onToolStart?: (name: string, displayName: string, taskId?: number) => void;
  onToolEnd?: (name: string, success: boolean, duration: number, error?: string, taskId?: number) => void;
  onArtifact?: (event: StreamEvent) => void;
  onSkillsLoaded?: (skills: { name: string; triggerReason: 'always' | 'category' | 'keyword' }[]) => void;
  onBudgetWarning?: (message: string, percentage: number) => void;
  onBudgetExceeded?: (message: string) => void;
  onError?: (error: string) => void;
  onSummarizing?: () => void; // When generating final summary
  onPlanCompleted?: (plan: AgentPlan, summary: string) => void | Promise<void>;
  // HITL callbacks
  onPlanApprovalNeeded?: (plan: AgentPlan) => Promise<{ approved: boolean; feedback?: string }>;
  // Wave execution callbacks
  onWaveStarted?: (waveNumber: number, taskCount: number, taskIds: number[]) => void;
  // Re-planning callbacks
  onReplanNeeded?: (planId: string, failedTasks: { id: number; description: string; error?: string }[]) => void;
  // Control callbacks
  onPlanPaused?: (plan: AgentPlan, reason?: string) => void;
  onPlanStopped?: (plan: AgentPlan, reason?: string) => void;
}

/**
 * Execute autonomous plan from start to finish
 *
 * @param planId - The plan ID to execute
 * @param modelConfig - Model configuration for agent roles
 * @param callbacks - Progress callbacks for streaming updates
 * @returns Orchestrator result with summary and statistics
 */
export async function executeAutonomousPlan(
  planId: string,
  modelConfig: AgentModelConfig,
  callbacks?: OrchestratorCallbacks,
  subagentConfig?: SubagentConfig
): Promise<OrchestratorResult> {
  // Load plan from database
  let plan = await getTaskPlan(planId) as unknown as AgentPlan | undefined;
  if (!plan) {
    const error = `Plan ${planId} not found`;
    callbacks?.onError?.(error);
    return {
      success: false,
      error,
      plan_id: planId,
    };
  }

  // Initialize budget tracker with callbacks
  const budgetTracker = await GlobalBudgetTracker.create((event) => {
    if (event.type === 'budget_warning') {
      callbacks?.onBudgetWarning?.(
        `Budget ${event.level} warning: ${event.percentage}% used`,
        event.percentage
      );
    } else if (event.type === 'budget_exceeded') {
      callbacks?.onBudgetExceeded?.(event.message);
    }
  });

  try {
    // Phase 1: Planning (already done if plan exists with tasks)
    if (!plan.tasks || plan.tasks.length === 0) {
      callbacks?.onError?.('Plan has no tasks - planning phase failed');
      await updateTaskPlanStatus(planId, 'failed');
      return {
        success: false,
        error: 'Plan has no tasks',
        plan_id: planId,
      };
    }

    await callbacks?.onPlanCreated?.(plan);

    // Phase 2: Execution Loop
    const executionResult = await executeTasksInOrder(plan, modelConfig, budgetTracker, callbacks, subagentConfig);

    if (!executionResult.success) {
      return executionResult;
    }

    // Reload plan to get updated task states
    plan = (await getTaskPlan(planId) as unknown as AgentPlan) || plan;

    // Phase 3: Summarization
    callbacks?.onSummarizing?.();
    const summaryResult = await generatePlanSummary(plan, modelConfig, budgetTracker);

    if (!summaryResult.success) {
      callbacks?.onError?.(summaryResult.error || 'Summary generation failed');
      await updateTaskPlanStatus(planId, 'failed');
      return {
        success: false,
        error: summaryResult.error,
        plan_id: planId,
      };
    }

    // Mark plan as completed
    await updateTaskPlanStatus(planId, 'completed');

    // Bug fix: Reload plan from database to get fresh data for callback
    const finalPlan = (await getTaskPlan(planId) as unknown as AgentPlan) || plan;
    await callbacks?.onPlanCompleted?.(finalPlan, summaryResult.summary || '');

    return {
      success: true,
      plan_id: planId,
      summary: summaryResult.summary,
      stats: calculatePlanStats(finalPlan),
    };
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    console.error('[Orchestrator] Execution error:', errorMsg);
    callbacks?.onError?.(errorMsg);
    await updateTaskPlanStatus(planId, 'failed');

    return {
      success: false,
      error: errorMsg,
      plan_id: planId,
    };
  }
}

/**
 * Execute tasks in dependency-driven waves
 *
 * Each iteration finds ALL tasks whose dependencies are satisfied (a "wave")
 * and executes them in parallel via Promise.allSettled. Results are processed
 * sequentially to maintain event ordering and safe state transitions.
 */
async function executeTasksInOrder(
  plan: AgentPlan,
  modelConfig: AgentModelConfig,
  budgetTracker: GlobalBudgetTracker,
  callbacks?: OrchestratorCallbacks,
  subagentConfig?: SubagentConfig
): Promise<OrchestratorResult> {
  const maxWaves = 200; // Safety limit — waves, not individual tasks
  let waveCount = 0;
  // No fixed threshold — every retry-exhausted task triggers re-planning at wave boundary

  while (waveCount < maxWaves) {
    waveCount++;

    // 1. Budget check before wave
    const budgetStatus = await budgetTracker.checkBudget();
    if (budgetStatus.exceeded) {
      const errorMsg = `Budget exceeded: ${budgetStatus.message}`;
      callbacks?.onError?.(errorMsg);
      await updateTaskPlanStatus(plan.id, 'failed');
      return { success: false, error: errorMsg, plan_id: plan.id };
    }

    // 2. Reload plan for latest task states
    const currentPlan = await getTaskPlan(plan.id);
    if (!currentPlan) {
      callbacks?.onError?.('Plan not found during execution');
      await updateTaskPlanStatus(plan.id, 'failed');
      return { success: false, error: 'Plan not found during execution', plan_id: plan.id };
    }

    // 3. Get all ready tasks (deps satisfied) — the "wave"
    const wave = getReadyTasks(currentPlan.tasks);

    // 3b. If over base budget limit, only allow retry-only waves to consume reserve
    const overBase = await budgetTracker.isOverBaseLimit();
    if (overBase && wave.length > 0) {
      const allRetries = wave.every((t) => (t.retry_count || 0) > 0);
      if (!allRetries) {
        const errorMsg = `Budget exceeded: LLM call limit reached, only retry waves allowed`;
        callbacks?.onError?.(errorMsg);
        await updateTaskPlanStatus(plan.id, 'failed');
        return { success: false, error: errorMsg, plan_id: plan.id };
      }
      console.warn(`[Orchestrator] Over base budget limit but allowing retry-only wave ${waveCount}`);
    }

    if (wave.length === 0) {
      // Check if any pending tasks are in retry backoff — sleep without burning a wave
      const pendingBackoffTasks = currentPlan.tasks.filter(
        (t) => t.status === 'pending' && t.retry_after && t.retry_after > Date.now()
      );
      if (pendingBackoffTasks.length > 0) {
        const earliestRetry = Math.min(...pendingBackoffTasks.map((t) => t.retry_after!));
        const sleepMs = Math.max(earliestRetry - Date.now(), 1000);
        callbacks?.onTaskSummary?.(
          pendingBackoffTasks[0],
          `Waiting ${Math.ceil(sleepMs / 1000)}s for retry backoff...`
        );
        await new Promise((resolve) => setTimeout(resolve, sleepMs));
        waveCount--; // Don't burn a wave on sleep
        continue;
      }

      // Check if plan is complete or stuck
      const allCompleted = currentPlan.tasks.every((t) =>
        ['done', 'skipped', 'needs_review'].includes(t.status)
      );
      if (allCompleted) {
        return { success: true, plan_id: plan.id };
      }

      const stuckResult = detectStuckPlan(currentPlan.tasks);
      if (stuckResult.isStuck) {
        const errorMsg = `Plan stuck: ${stuckResult.reason}`;
        callbacks?.onError?.(errorMsg);
        await updateTaskPlanStatus(plan.id, 'failed');
        return { success: false, error: errorMsg, plan_id: plan.id };
      }

      const errorMsg = 'No executable task found but plan not complete or stuck';
      callbacks?.onError?.(errorMsg);
      return { success: false, error: errorMsg, plan_id: plan.id };
    }

    // Sort wave by priority (highest first) for consistent ordering
    wave.sort((a, b) => (b.priority || 1) - (a.priority || 1));
    const budgetPct = computeBudgetPct(currentPlan);
    const downgradeBudgetStatus = budgetPct >= 80 ? { pct: Math.round(budgetPct) } : undefined;
    const routedWave = await Promise.all(wave.map(async (task) => ({
      ...task,
      executor_profile: (await resolveExecutorModelForTask(task, modelConfig, currentPlan, downgradeBudgetStatus)).profileUsed,
    })));

    // 4. Notify wave and task starts
    if (routedWave.length > 1) {
      callbacks?.onWaveStarted?.(waveCount, routedWave.length, routedWave.map(t => t.id));
    }
    for (const task of routedWave) {
      callbacks?.onTaskStarted?.(task);
    }

    // 5. Reserve budget headroom for this wave to prevent mid-wave overruns
    const headroom = {
      llm_calls: routedWave.length,
      tokens_used: routedWave.length * 5000,
      web_searches: 0,
    };
    const canReserve = await budgetTracker.reserveBudget(plan.id, headroom);
    if (!canReserve) {
      const completionPlan = await getTaskPlan(plan.id);
      const hasResults = completionPlan?.tasks?.some(
        (t: AgentTask) => t.result && t.result.length > 0
      );
      if (hasResults) {
        console.warn(`[Orchestrator] Budget exceeded before wave ${waveCount} — entering graceful completion`);
        const pendingTasks = completionPlan?.tasks?.filter((t: AgentTask) => t.status === 'pending') || [];
        for (const pendingTask of pendingTasks) {
          await transitionTaskState(plan.id, pendingTask.id, 'skipped', {
            error: 'Budget exceeded — task skipped to preserve partial results',
          });
        }
        return { success: true, plan_id: plan.id };
      }
      const errorMsg = `Budget exceeded: cannot reserve headroom for wave ${waveCount}`;
      callbacks?.onError?.(errorMsg);
      await updateTaskPlanStatus(plan.id, 'failed');
      return { success: false, error: errorMsg, plan_id: plan.id };
    }

    // 5b. Execute wave — parallel if multiple tasks, sequential fast path if single
    const baseCallbacksFactory = (task: AgentTask): ExecutorCallbacks => ({
      onToolStart: (name: string, displayName: string) => callbacks?.onToolStart?.(name, displayName, task.id),
      onToolEnd: (name: string, success: boolean, duration: number, error?: string) => callbacks?.onToolEnd?.(name, success, duration, error, task.id),
      onArtifact: callbacks?.onArtifact,
      onSkillsLoaded: callbacks?.onSkillsLoaded,
    });

    let waveResults: { task: AgentTask; result: ExecutionResult }[];

    // Log wave execution unconditionally (both single-task fast path and parallel path)
    console.log(`[Orchestrator] Executing wave ${waveCount}: ${routedWave.length} task(s) [${routedWave.map(t => t.id).join(', ')}]`);

    if (routedWave.length === 1) {
      // Single task — no Promise.allSettled overhead
      const task = routedWave[0];
      const result = await executeSingleTask(task, currentPlan, modelConfig, baseCallbacksFactory(task), callbacks, subagentConfig);
      waveResults = [{ task, result }];
    } else {
      // Parallel wave execution
      const settled = await Promise.allSettled(
        routedWave.map((task) => {
          return executeSingleTask(task, currentPlan, modelConfig, baseCallbacksFactory(task), callbacks, subagentConfig)
            .then((result) => ({ task, result }));
        })
      );
      waveResults = settled.map((s, i) =>
        s.status === 'fulfilled'
          ? s.value
          : {
              task: routedWave[i],
              result: {
                success: false,
                error: (s.reason as Error)?.message || 'Task execution failed',
              } as ExecutionResult,
            }
      );
    }

    // 6. Process results SEQUENTIALLY (budget, events, retries)
    for (const { task, result } of waveResults) {
      // Budget usage
      if (result.tokens_used || result.llm_calls || result.web_searches) {
        await incrementBudgetUsage(plan.id, {
          llm_calls: result.llm_calls || 0,
          tokens_used: result.tokens_used || 0,
          web_searches: result.web_searches || 0,
        });
      }

      // Reload task for fresh state after execution
      const updatedPlan = await getTaskPlan(plan.id);
      const updatedTask = updatedPlan?.tasks?.find((t: AgentTask) => t.id === task.id) || task;
      await callbacks?.onTaskCompleted?.(updatedTask, result);

      // Emit per-task output summary
      const taskSummary = generateTaskOutputSummary(updatedTask, result);
      callbacks?.onTaskSummary?.(updatedTask, taskSummary);

      // A registered draft has already exhausted its review budget.
      // Leave the draft in needs_review and account for this wave normally.
      if (result.needsReview && (result.presentationSaved || result.artifactSaved)) continue;
      // === Retry Logic ===
      if (result.needsReview && (updatedTask.retry_count || 0) < 2) {
        const retrySuggestion = result.retry_suggestion || 'more_specific_prompt';
        console.log(`[Orchestrator] Task ${task.id} needs review — retrying with strategy: ${retrySuggestion}`);
        // M-6: Build rich retry context with checker notes and up to 2000 chars of previous result
        const previousResult = result.result?.substring(0, 2000) || '';
        const checkerNotes = updatedTask.review_notes || `Low confidence (${result.confidence}%)`;
        const retryContext = `Checker feedback: ${checkerNotes}. Previous result: ${previousResult}`;
        await transitionTaskState(plan.id, task.id, 'pending', {
          retry_count: (updatedTask.retry_count || 0) + 1,
          retry_context: retryContext.length > 2500 ? retryContext.substring(0, 2500) + '... [truncated]' : retryContext,
          retry_strategy: retrySuggestion,
        });
        callbacks?.onTaskSummary?.(updatedTask, `Retrying with alternative approach: ${retrySuggestion}`);
        continue; // Skip error check — task will be retried in next wave
      }

      // Error handling
      if (!result.success) {
        if (result.skipped) {
          console.warn(`[Orchestrator] Task ${task.id} skipped: ${result.error}`);
        } else if (result.needsReview) {
          // Retry exhausted — mark as failed so downstream tasks are blocked
          console.warn(
            `[Orchestrator] Task ${task.id} retry exhausted (confidence: ${result.confidence}%, retries: ${updatedTask.retry_count || 0})`
          );
          await transitionTaskState(plan.id, task.id, 'failed', {
            error: `Retry exhausted: confidence ${result.confidence}% after ${updatedTask.retry_count || 0} retries`,
          });
        } else {
          const errorMsg = `Task ${task.id} failed: ${result.error}`;
          callbacks?.onError?.(errorMsg);
          // Release budget reservation so the failed wave doesn't permanently consume headroom
          await budgetTracker.releaseReservation(plan.id, headroom);
          return { success: false, error: errorMsg, plan_id: plan.id };
        }
      }
    }

    // 6a. Commit budget reservation with actual wave usage
    const actualWaveUsage = waveResults.reduce(
      (acc, { result }) => ({
        llm_calls: acc.llm_calls + (result.llm_calls || 0),
        tokens_used: acc.tokens_used + (result.tokens_used || 0),
        web_searches: acc.web_searches + (result.web_searches || 0),
      }),
      { llm_calls: 0, tokens_used: 0, web_searches: 0 }
    );
    await budgetTracker.commitReservation(plan.id, actualWaveUsage);

    // 6b. Save working memory for cross-wave recall (gated by feature flag)
    const { isWorkingMemoryEnabled } = await import('../db/compat/agent-config');
    if (await isWorkingMemoryEnabled()) {
      const { saveWaveMemory } = await import('./memory');
      const completedInWave = waveResults
        .filter(({ task }) => task.status === 'done')
        .map(({ task }) => ({
          id: task.id,
          description: task.description,
          type: task.type,
          result: task.result,
          tool_name: task.tool_name,
        }));
      if (completedInWave.length > 0) {
        await saveWaveMemory(plan.id, waveCount, completedInWave);
      }
    }

    // 6c. Re-plan: collect ALL retry-exhausted tasks from this wave and re-plan
    const freshPlan = await getTaskPlan(plan.id);
    const failedTasks = (freshPlan?.tasks || [])
      .filter((t: any) =>
        t.status === 'failed' &&
        t.error?.startsWith('Retry exhausted') &&
        (t.replan_count || 0) < 2  // Max 2 re-plans per task (loop guard)
      )
      .map((t: any) => ({
        id: t.id,
        description: t.description,
        type: t.type,
        error: t.review_notes || t.error,
        last_result: t.result?.substring(0, 1500) || 'No result produced',
        retries_attempted: t.retry_count || 0,
        retry_strategies_used: t.retry_strategy || 'none',
      }));

    if (failedTasks.length > 0) {
      const budgetCheck = await budgetTracker.checkBudget();
      if (!budgetCheck.exceeded) {
        // O-17: Plan-level task cap — prevent runaway plan growth from compounded replans
        const currentTaskCount = freshPlan.tasks.length;
        const initialTaskCount = freshPlan.initialTaskCount || currentTaskCount;
        const maxTasks = initialTaskCount * 3;
        if (currentTaskCount >= maxTasks) {
          console.warn(`[Orchestrator] Plan task cap reached (${currentTaskCount}/${maxTasks}), skipping replan`);
          callbacks?.onError?.(`Plan task cap reached (${currentTaskCount}/${maxTasks}). ${failedTasks.length} tasks could not be replanned.`);
        } else {
          callbacks?.onReplanNeeded?.(plan.id, failedTasks);

          try {
            const replanResult = await createPlan(
              freshPlan?.originalRequest || '',
              {
                replanContext: failedTasks,
                executorProfiles: Object.entries(modelConfig.executor_profiles || {}).map(([name, spec]) => ({
                  name: name as 'default' | 'fast_low_cost' | 'deep_reasoning' | 'long_context' | 'artifact_generation' | 'local_private' | 'agentic_tool_loop' | 'code_generation' | 'multilingual',
                  provider: spec.provider,
                  model: spec.model,
                  notes: name === 'default' ? 'baseline executor profile' : undefined,
                })),
                subagentConfig,
              },
              modelConfig
            );

            if (replanResult.tasks.length > 0) {
              const routedReplacementTasks = await Promise.all(replanResult.tasks.map(async (task) => ({
                ...task,
                executor_profile: (await resolveExecutorModelForTask(task, modelConfig, currentPlan)).profileUsed,
              })));
              await resetFailedTasks(plan.id, failedTasks.map(t => t.id), routedReplacementTasks);
              await incrementBudgetUsage(plan.id, {
                llm_calls: replanResult.llm_calls || 0,
                tokens_used: replanResult.tokens_used || 0,
              });
              console.log(`[Orchestrator] Re-planned: reset ${failedTasks.length} tasks with improved descriptions`);
            }
          } catch (e) {
            console.error('[Orchestrator] Re-planning failed:', e);
          }
        }
      }
    }

    // 7. Post-wave budget check
    const postWaveBudget = await budgetTracker.checkBudget();
    if (postWaveBudget.exceeded) {
      // Graceful completion: if any task produced results, skip remaining tasks and return partial success
      const completionPlan = await getTaskPlan(plan.id);
      const hasResults = completionPlan?.tasks?.some(
        (t: AgentTask) => t.result && t.result.length > 0
      );
      if (hasResults) {
        console.warn(
          `[Orchestrator] Budget exceeded after wave ${waveCount} — entering graceful completion with partial results`
        );
        const pendingTasks = completionPlan?.tasks?.filter((t: AgentTask) => t.status === 'pending') || [];
        for (const pendingTask of pendingTasks) {
          await transitionTaskState(plan.id, pendingTask.id, 'skipped', {
            error: 'Budget exceeded — task skipped to preserve partial results',
          });
        }
        return { success: true, plan_id: plan.id };
      }

      const errorMsg = `Budget exceeded after wave ${waveCount}: ${postWaveBudget.message}`;
      callbacks?.onError?.(errorMsg);
      await updateTaskPlanStatus(plan.id, 'failed');
      return { success: false, error: errorMsg, plan_id: plan.id };
    }

    // 8. Control signals — check once per wave
    const controlStatus = await getPlanControlStatus(plan.id);
    if (controlStatus) {
      if (controlStatus.isPaused) {
        const pausedPlan = (await getTaskPlan(plan.id) as unknown as AgentPlan) || plan;
        callbacks?.onPlanPaused?.(pausedPlan, controlStatus.pauseReason);
        console.log(`[Orchestrator] Plan ${plan.id} paused after wave ${waveCount}`);
        return { success: true, paused: true, plan_id: plan.id };
      }

      if (controlStatus.isStopped) {
        const stoppedPlan = (await getTaskPlan(plan.id) as unknown as AgentPlan) || plan;
        callbacks?.onPlanStopped?.(stoppedPlan, controlStatus.stopReason);
        console.log(`[Orchestrator] Plan ${plan.id} stopped after wave ${waveCount}`);
        const summaryResult = await generatePlanSummary(stoppedPlan, modelConfig, budgetTracker);
        return {
          success: true,
          stopped: true,
          plan_id: plan.id,
          summary: summaryResult.summary,
          stats: calculatePlanStats(stoppedPlan),
        };
      }
    }
  }

  // Safety limit
  const errorMsg = `Execution exceeded maximum waves (${maxWaves})`;
  callbacks?.onError?.(errorMsg);
  await updateTaskPlanStatus(plan.id, 'failed');
  return { success: false, error: errorMsg, plan_id: plan.id };
}

/**
 * Execute a single task — routes to subagent loop or standard executor
 */
async function executeSingleTask(
  task: AgentTask,
  plan: AgentPlan,
  modelConfig: AgentModelConfig,
  baseCallbacks: ExecutorCallbacks,
  orchestratorCallbacks?: OrchestratorCallbacks,
  subagentConfig?: SubagentConfig
): Promise<ExecutionResult> {
  if (task.subagent_enabled) {
    // Subagent mode: task-level ReAct loop
    const maxIterations = subagentConfig?.maxIterations ?? 5;
    const planBudget = plan.budget?.max_tokens ?? 500000;
    const budget = subagentConfig
      ? createSubagentBudget(planBudget, subagentConfig.budgetRatio)
      : undefined;

    // Resolve executor model for state tracking
    const budgetPct = computeBudgetPct(plan);
    const budgetStatus = budgetPct >= 80 ? { pct: Math.round(budgetPct) } : undefined;
    const { model: executorSelection } = await resolveExecutorModelForTask(task, modelConfig, plan, budgetStatus);
    const effectiveModel = executorSelection.model;

    // Mark as running
    await transitionTaskState(plan.id, task.id, 'running', {
      executor_model_used: effectiveModel,
    });

    const receipts:{tool:string;raw:string}[]=[];
    const subagentResult = await runSubagentTaskLoop(
      task,
      plan,
      modelConfig,
      {
        onReview:(tool,raw)=>receipts.push({tool,raw}),
        onStep: (event) => orchestratorCallbacks?.onArtifact?.(event),
        onThinking: (event) => orchestratorCallbacks?.onArtifact?.(event),
        onBudgetWarning: (event) => orchestratorCallbacks?.onArtifact?.(event),
        onComplete: (event) => orchestratorCallbacks?.onArtifact?.(event),
        onHumanApprovalNeeded: (event) => orchestratorCallbacks?.onArtifact?.(event),
        onToolStart: (name, displayName, taskId) => orchestratorCallbacks?.onToolStart?.(name, displayName, taskId),
        onToolEnd: (name, success, duration, error, taskId) => orchestratorCallbacks?.onToolEnd?.(name, success, duration, error, taskId),
      },
      maxIterations,
      budget
    );

    // Compute honest success semantics
    const dubious = subagentResult.hit_iteration_limit && subagentResult.tools_used.length === 0;
    const success = !dubious && !subagentResult.content.startsWith('Subagent failed:');

    // Quality check
    let checkResult: Awaited<ReturnType<typeof checkTaskQuality>> | undefined;
    let artifactSaved=false, reviewTokens=0, reviewCalls=0;
    const reviewReports: string[] = [];
    if (success) {
      orchestratorCallbacks?.onTaskChecking?.(task);
      for(const {tool,raw} of receipts){
        try{
          const receipt=JSON.parse(raw);
          if(!receipt.success||!receipt.review?.digest)continue;
          artifactSaved=true;
          const report=receipt.review.finalReview??receipt.review;
          reviewTokens+=report.tokens??0;
          reviewCalls+=report.calls??0;
          const checked=await checkTaskQuality({...task,type:tool,tool_name:tool},raw,modelConfig);
          if (checked.notes) reviewReports.push(checked.notes);
          if(!checkResult||checked.status==='needs_review')checkResult=checked;
        }catch{ /* Invalid tool receipts cannot approve an artifact. */ }
      }
      if (reviewReports.length) {
        subagentResult.content += '\n\n' + reviewReports.join('\n\n');
      }
      checkResult??=await checkTaskQuality(task, subagentResult.content, modelConfig);
    }

    const totalTokens = subagentResult.tokens_used + reviewTokens+(checkResult?.tokens_used || 0);
    const totalLlmCalls = subagentResult.iterations + 1 + reviewCalls+(checkResult?.llm_calls || 0);

    if (checkResult && checkResult.status === 'approved') {
      await transitionTaskState(plan.id, task.id, 'done', {
        result: subagentResult.content,
        confidence_score: checkResult.confidence_score,
        tokens_used: totalTokens,
        llm_calls: totalLlmCalls,
        executor_model_used: subagentResult.model_used,
        subagent_iterations: subagentResult.iterations,
        subagent_hit_limit: subagentResult.hit_iteration_limit,
      });

      return {
        success: true,
        result: subagentResult.content,
        confidence: checkResult.confidence_score,
        tokens_used: totalTokens,
        llm_calls: totalLlmCalls,
        tools_used: subagentResult.tools_used,
        executor_model_used: subagentResult.model_used,
        subagent_state: {
          iterations: subagentResult.iterations,
          hit_iteration_limit: subagentResult.hit_iteration_limit,
        },
      };
    }

    if (checkResult && checkResult.status === 'needs_review') {
      await transitionTaskState(plan.id, task.id, 'needs_review', {
        result: subagentResult.content,
        confidence_score: checkResult.confidence_score,
        review_notes: checkResult.notes,
        executor_model_used: subagentResult.model_used,
        subagent_iterations: subagentResult.iterations,
        subagent_hit_limit: subagentResult.hit_iteration_limit,
      });

      return {
        success: false,
        result: subagentResult.content,
        needsReview: true,artifactSaved,
        confidence: checkResult.confidence_score,
        retry_suggestion: checkResult.retry_suggestion,
        tokens_used: totalTokens,
        llm_calls: totalLlmCalls,
        tools_used: subagentResult.tools_used,
        executor_model_used: subagentResult.model_used,
        subagent_state: {
          iterations: subagentResult.iterations,
          hit_iteration_limit: subagentResult.hit_iteration_limit,
        },
      };
    }

    // No quality check (dubious result) or checker unavailable — mark as done with warning
    await transitionTaskState(plan.id, task.id, 'done', {
      result: subagentResult.content,
      tokens_used: totalTokens,
      llm_calls: totalLlmCalls,
      executor_model_used: subagentResult.model_used,
      subagent_iterations: subagentResult.iterations,
      subagent_hit_limit: subagentResult.hit_iteration_limit,
    });

    return {
      success,
      result: subagentResult.content,
      tokens_used: totalTokens,
      llm_calls: totalLlmCalls,
      tools_used: subagentResult.tools_used,
      executor_model_used: subagentResult.model_used,
      subagent_state: {
        iterations: subagentResult.iterations,
        hit_iteration_limit: subagentResult.hit_iteration_limit,
      },
    };
  }

  // Standard executor path
  return executeTask(task, plan, modelConfig, baseCallbacks);
}

/**
 * Generate plan summary
 */
async function generatePlanSummary(
  plan: AgentPlan,
  modelConfig: AgentModelConfig,
  budgetTracker: GlobalBudgetTracker
): Promise<{ success: boolean; summary?: string; error?: string }> {
  // Check budget before summary
  const budgetStatus = await budgetTracker.checkBudget();
  if (budgetStatus.exceeded) {
    return {
      success: false,
      error: `Cannot generate summary - budget exceeded: ${budgetStatus.message}`,
    };
  }

  try {
    const summaryResult = await generateSummary(plan, modelConfig);

    // Track summarizer LLM usage
    await incrementBudgetUsage(plan.id, {
      llm_calls: summaryResult.llm_calls || 0,
      tokens_used: summaryResult.tokens_used,
    });

    return {
      success: true,
      summary: summaryResult.summary,
    };
  } catch (error) {
    console.error('[Orchestrator] Summary generation error:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Calculate plan statistics
 */
function calculatePlanStats(plan: AgentPlan): {
  total_tasks: number;
  completed_tasks: number;
  failed_tasks: number;
  skipped_tasks: number;
  needs_review_tasks: number;
  average_confidence: number;
} {
  const total = plan.tasks.length;
  const completed = plan.tasks.filter((t) => t.status === 'done').length;
  const failed = plan.tasks.filter((t) => t.status === 'failed').length;
  const skipped = plan.tasks.filter((t) => t.status === 'skipped').length;
  const needsReview = plan.tasks.filter((t) => t.status === 'needs_review').length;

  const confidenceScores = plan.tasks
    .filter((t) => t.confidence_score !== undefined)
    .map((t) => t.confidence_score!);

  const avgConfidence =
    confidenceScores.length > 0
      ? confidenceScores.reduce((sum, score) => sum + score, 0) / confidenceScores.length
      : 0;

  return {
    total_tasks: total,
    completed_tasks: completed,
    failed_tasks: failed,
    skipped_tasks: skipped,
    needs_review_tasks: needsReview,
    average_confidence: avgConfidence,
  };
}

/**
 * Generate a brief human-readable summary of task output
 */
function generateTaskOutputSummary(task: AgentTask, result: ExecutionResult): string {
  if (result.skipped) {
    return `Skipped: ${result.error || 'Unknown error'}`;
  }
  if (result.needsReview) {
    return `Needs review (${result.confidence || 0}% confidence)`;
  }
  if (!result.success) {
    return `Failed: ${result.error || 'Unknown error'}`;
  }

  const resultText = result.result || task.result || '';
  const taskType = task.type.toLowerCase();

  // Tool outputs — extract key info
  if (resultText.includes('Document generated:')) {
    const match = resultText.match(/Document generated: (.+)/);
    return match ? `Generated: ${match[1]}` : 'Document generated';
  }
  if (resultText.includes('Image generated:')) {
    return `Image generated (${task.target})`;
  }
  if (resultText.includes('Spreadsheet generated:')) {
    const match = resultText.match(/Spreadsheet generated: (.+)/);
    return match ? `Generated: ${match[1]}` : 'Spreadsheet generated';
  }
  if (resultText.includes('Presentation generated:')) {
    const match = resultText.match(/Presentation generated: (.+)/);
    return match ? `Generated: ${match[1]}` : 'Presentation generated';
  }
  if (resultText.includes('Diagram generated:')) {
    return `Diagram created: ${task.target}`;
  }
  if (resultText.includes('Podcast generated:')) {
    return `Podcast generated: ${task.target}`;
  }

  // Search results
  if (taskType === 'search') {
    const match = resultText.match(/Found (\d+) results/);
    return match ? `Found ${match[1]} results for "${task.target.substring(0, 50)}"` : 'Search completed';
  }

  // LLM tasks — first 150 chars
  const preview = resultText.substring(0, 150).replace(/\n/g, ' ').trim();
  return preview.length >= 150 ? `${preview}...` : preview || 'Completed';
}

/**
 * Create and execute autonomous plan from user request
 *
 * @param userRequest - The user's autonomous mode request
 * @param context - Additional context (RAG, conversation history, etc.)
 * @param planConfig - Plan configuration (budget, model config, thread/user IDs)
 * @param callbacks - Progress callbacks
 * @returns Orchestrator result
 */
export async function createAndExecuteAutonomousPlan(
  userRequest: string,
  context: {
    ragContext?: string;
    conversationHistory?: string;
    categoryContext?: string;
  },
  planConfig: {
    threadId: string;
    userId: string;
    categorySlug?: string;
    budget?: Record<string, unknown>;
    modelConfig: AgentModelConfig;
    hitlEnabled?: boolean;
    hitlMinTasks?: number;
    hitlTimeoutMs?: number;
    subagentConfig?: SubagentConfig;
  },
  callbacks?: OrchestratorCallbacks
): Promise<OrchestratorResult> {
  try {
    // Validate thread exists before creating plan (FK constraint)
    const thread = await getThreadById(planConfig.threadId);
    if (!thread) {
      const error = `Thread ${planConfig.threadId} not found — cannot create autonomous plan`;
      callbacks?.onError?.(error);
      return { success: false, error, plan_id: '' };
    }

    // Phase 1a: Analyzing user request
    callbacks?.onAnalyzing?.();

    // Fetch skill catalog for planner (keyword-triggered skills)
    let skillCatalog: { id: number; name: string; description: string | null; trigger_value: string | null; tool_name: string | null; force_mode: string | null }[] = [];
    let resolvedSkillContext: {
      matchedSkills: { id: number; name: string; prompt_summary: string }[];
      toolHints: { tool_name: string; force_mode: string; skill_name: string }[];
    } = { matchedSkills: [], toolHints: [] };

    try {
      const { getSkillCatalogForPlanner } = await import('../db/compat/skills');
      let category: { id: number; name: string; slug: string } | null = null;
      if (planConfig.categorySlug) {
        const { getCategoryBySlug } = await import('../db/compat/categories');
        category = await getCategoryBySlug(planConfig.categorySlug);
        skillCatalog = await getSkillCatalogForPlanner(category ? [category.id] : []);
      } else {
        skillCatalog = await getSkillCatalogForPlanner([]);
      }
      if (skillCatalog.length > 0) {
        console.log(`[Orchestrator] Loaded ${skillCatalog.length} keyword skills for planner:`,
          skillCatalog.map(s => `${s.name} (id=${s.id}, keywords="${s.trigger_value}")`));
      }

      // Pre-resolve skills against user request for routing hints
      const { resolveSkills } = await import('../skills/resolver');
      const categoryIds = category ? [category.id] : [];
      const resolved = await resolveSkills(categoryIds, userRequest);

      const keywordMatched = resolved.skills.filter(s =>
        resolved.activatedBy.keyword.includes(s.name)
      );
      resolvedSkillContext.matchedSkills = keywordMatched.map(s => ({
        id: s.id,
        name: s.name,
        prompt_summary: s.description || s.prompt_content.substring(0, 100),
      }));

      if (resolved.toolRouting?.matches) {
        resolvedSkillContext.toolHints = resolved.toolRouting.matches.map(m => ({
          tool_name: m.toolName,
          force_mode: m.forceMode,
          skill_name: m.skillName,
        }));
      }

      if (resolvedSkillContext.matchedSkills.length > 0) {
        console.log(`[Orchestrator] Pre-resolved ${resolvedSkillContext.matchedSkills.length} keyword skills:`,
          resolvedSkillContext.matchedSkills.map(s => s.name));
      }
      if (resolvedSkillContext.toolHints.length > 0) {
        console.log(`[Orchestrator] Tool routing hints:`,
          resolvedSkillContext.toolHints.map(h => `${h.skill_name} → ${h.tool_name} (${h.force_mode})`));
      }
    } catch (err) {
      console.warn('[Orchestrator] Failed to load skill catalog for planner:', err);
    }

    // Fetch enabled tools dynamically for planner awareness
    let availableTools: { name: string; description: string }[] = [];
    try {
      const { getToolDefinitions } = await import('../tools');
      const categoryIds = planConfig.categorySlug
        ? await (async () => {
            const { getCategoryBySlug } = await import('../db/compat/categories');
            const cat = await getCategoryBySlug(planConfig.categorySlug!);
            return cat ? [cat.id] : [];
          })()
        : [];
      const toolDefs = await getToolDefinitions(categoryIds, 'planner');
      availableTools = toolDefs.map(t => ({
        name: t.function.name,
        description: t.function.description || '',
      }));
      if (availableTools.length > 0) {
        console.log(`[Orchestrator] ${availableTools.length} tools available for planner:`,
          availableTools.map(t => t.name));
      }
    } catch (err) {
      console.warn('[Orchestrator] Failed to fetch tool definitions for planner:', err);
    }

    const executorProfiles = Object.entries(planConfig.modelConfig.executor_profiles || {})
      .map(([name, spec]) => ({
        name: name as 'default' | 'fast_low_cost' | 'deep_reasoning' | 'long_context' | 'artifact_generation' | 'local_private' | 'agentic_tool_loop' | 'code_generation' | 'multilingual',
        provider: spec.provider,
        model: spec.model,
        notes: name === 'default' ? 'baseline executor profile' : undefined,
      }));

    // Phase 1b: Creating task plan
    callbacks?.onPlanning?.();
    const planResult = await createPlan(
      userRequest,
      { ...context, skillCatalog, resolvedSkillContext, availableTools, executorProfiles, subagentConfig: planConfig.subagentConfig },
      planConfig.modelConfig
    );

    if (planResult.error || planResult.tasks.length === 0) {
      const error = planResult.error || 'Failed to create plan';
      callbacks?.onError?.(error);
      return {
        success: false,
        error,
        plan_id: '',
      };
    }

    const plannedTasks = await Promise.all(planResult.tasks.map(async (task) => ({
      ...task,
      executor_profile: (await resolveExecutorModelForTask(task, planConfig.modelConfig)).profileUsed,
    })));

    // Create plan in database
    const planId = await createAutonomousPlan(
      planConfig.threadId,
      planConfig.userId,
      planResult.title,
      plannedTasks.map((t) => ({
        id: t.id,
        description: t.description,
        type: t.type,
        target: t.target,
        dependencies: t.dependencies,
        expected_output: t.expected_output,
        priority: t.priority,
        execution_hint: t.execution_hint,
        skill_ids: t.skill_ids,
        tool_name: t.tool_name,
        diagram_type: t.diagram_type,
        direction: t.direction,
        executor_profile: t.executor_profile,
        executor_profile_reason: t.executor_profile_reason,
        subagent_enabled: t.subagent_enabled,
        retry_count: 0,
      })),
      {
        categorySlug: planConfig.categorySlug,
        budget: planConfig.budget,
        modelConfig: planConfig.modelConfig,
        originalRequest: userRequest,
      }
    );

    if (planResult.llm_calls || planResult.tokens_used) {
      await incrementBudgetUsage(planId, {
        llm_calls: planResult.llm_calls || 0,
        tokens_used: planResult.tokens_used || 0,
      });
    }

    // Phase 1c: Plan ready - notify user with task count
    callbacks?.onPlanReady?.(plannedTasks.length);

    // Phase 1d: HITL plan approval (conditional)
    const hitlMinTasks = planConfig.hitlMinTasks ?? 5;
    const shouldRequestApproval = callbacks?.onPlanApprovalNeeded
      && planConfig.hitlEnabled !== false
      && plannedTasks.length >= hitlMinTasks;

    if (shouldRequestApproval) {
      let approvalAttempts = 0;
      const MAX_REPLAN_ITERATIONS = 3;

      while (approvalAttempts < MAX_REPLAN_ITERATIONS) {
        approvalAttempts++;
        const plan = await getTaskPlan(planId);
        if (!plan) break;

        const approval = await callbacks.onPlanApprovalNeeded!(plan as unknown as AgentPlan);

        if (!approval.approved) {
          await stopPlan(planId, 'User rejected plan');
          callbacks?.onPlanStopped?.(plan as unknown as AgentPlan, 'User rejected plan');
          return {
            success: false,
            error: 'Plan cancelled by user.',
            plan_id: planId,
          };
        }

        if (!approval.feedback) break; // Approved without feedback → proceed

        // Re-plan with user feedback
        console.log(`[Orchestrator] Re-planning (attempt ${approvalAttempts}) with feedback: ${approval.feedback}`);
        const revisedResult = await createPlan(
          userRequest,
          { ...context, skillCatalog, resolvedSkillContext, availableTools, executorProfiles, planningFeedback: approval.feedback, subagentConfig: planConfig.subagentConfig },
          planConfig.modelConfig
        );

        if (revisedResult.error || revisedResult.tasks.length === 0) {
          console.warn('[Orchestrator] Re-plan failed, proceeding with current plan');
          break;
        }

        const revisedTasks = await Promise.all(revisedResult.tasks.map(async (task) => ({
          ...task,
          executor_profile: (await resolveExecutorModelForTask(task, planConfig.modelConfig)).profileUsed,
        })));

        await replacePlanTasks(planId, revisedTasks, revisedResult.title);
        if (revisedResult.llm_calls || revisedResult.tokens_used) {
          await incrementBudgetUsage(planId, {
            llm_calls: revisedResult.llm_calls || 0,
            tokens_used: revisedResult.tokens_used || 0,
          });
        }
        callbacks?.onPlanReady?.(revisedTasks.length);
        // Loop → show revised plan for approval
      }
    }

    // Phase 2 & 3: Execute plan
    return await executeAutonomousPlan(planId, planConfig.modelConfig, callbacks, planConfig.subagentConfig);
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    console.error('[Orchestrator] Create and execute error:', errorMsg);
    callbacks?.onError?.(errorMsg);
    return {
      success: false,
      error: errorMsg,
      plan_id: '',
    };
  }
}
