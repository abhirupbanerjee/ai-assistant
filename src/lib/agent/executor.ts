import { outputIntent } from '../image-gen/intent';
import { imageDetails } from '@/lib/image-gen/metadata';
import { diagramIntent } from '../diagram-gen/catalog';
import { reviewNotices } from '../artifact-review/notices';
import { presentationCheck, providerCounts } from '../pptxgen/turn';
/**
 * Executor Agent
 *
 * Executes tasks with:
 * - Idempotency (crash-recoverable)
 * - Fail-fast (no retries)
 * - Task timeout enforcement
 * - Quality checking (80% threshold)
 * - Tool execution (document generation, image generation, web search)
 */

import type { AgentTask, AgentPlan, ExecutionResult, AgentModelConfig, ModelSpec, ExecutorProfileName } from '@/types/agent';
import type { StreamEvent } from '@/types/stream';
import type { GeneratedDocumentInfo, GeneratedImageInfo } from '@/types';
import type { ResolvedSkills } from '../skills/types';
import { detectProvider, generateWithModelFallback, getModelForRole } from './llm-router';
import { isAutoRoleSpec, resolveModelForRole, profileToDimension } from './auto-role';
import { backupsAfterFailure, isRecoverableApiError } from '../llm-fallback';
import { extractJSON } from './json-parser';
import { checkTaskQuality } from './checker';
import { transitionTaskState, getTaskPlan } from '../db/compat/task-plans';
import { getExecutorSystemPrompt } from '../db/compat/agent-config';
import { documentGenerationTool } from '../tools/docgen';
import { imageGenTool } from '../tools/image-gen';
import { tavilyWebSearch } from '../tools/tavily';
import { xlsxGenTool } from '../tools/xlsx-gen';
import { pptxGenTool } from '../tools/pptx-gen';
import { diagramGenTool } from '../tools/diagram-gen';
import { runWithContextAsync, getRequestContext } from '../request-context';
import { chatAuthorBrief } from '../pptxgen/workspace';
import { storyInstructions } from '../pptxgen/editorial';
import { resolveSkills } from '../skills/resolver';
import { getCategoryBySlug } from '../db/compat/categories';
import { AVAILABLE_TOOLS, isToolEnabled } from '../tools';
import { isToolEnabledForCategory } from '../db/compat/category-tool-config';
import { isMcpTool } from '../mcp/mcp-tools';

// ============ Skills Resolution ============

/**
 * Resolve skills for the plan's category context
 * Returns the combined skill prompt content to inject into executor prompts
 */
export async function resolveSkillsForTask(plan: AgentPlan, task: AgentTask, callbacks?: ExecutorCallbacks): Promise<string> {
  // Priority 1: Load skills tagged by planner (keyword skills resolved at plan time)
  if (task.skill_ids && task.skill_ids.length > 0) {
    try {
      const { getSkillsByIds } = await import('../db/compat/skills');
      const slug = plan.category_slug || (plan as AgentPlan & { categorySlug?: string }).categorySlug;
      const category = slug ? await getCategoryBySlug(slug) : null;
      const skills = await getSkillsByIds(task.skill_ids, category ? [category.id] : []);
      if (skills.length > 0) {
        console.log(`[Executor] Loaded ${skills.length} planner-tagged skills for task ${task.id}:`,
          skills.map(s => s.name));
        callbacks?.onSkillsLoaded?.(skills.map(s => ({ name: s.name, triggerReason: 'keyword' as const })));
        // Combine planner-tagged skills with category-based skills
        const categoryPrompt = await resolveCategorySkills(plan, task.description, callbacks);
        const taggedPrompt = skills.map(s => s.prompt_content).join('\n\n');
        return categoryPrompt ? `${categoryPrompt}\n\n${taggedPrompt}` : taggedPrompt;
      }
    } catch (err) {
      console.warn('[Executor] Failed to load planner-tagged skills:', err);
    }
  }

  // Priority 2: Resolve keyword skills against the original user request (deterministic fallback)
  // The planner may not tag skill_ids, so match keywords against plan.original_request
  // which contains the actual user message (not technical task descriptions)
  // Handle both snake_case (AgentPlan) and camelCase (TaskPlan) property names
  const originalRequest = plan.original_request || (plan as any).originalRequest || '';
  const categoryPrompt = await resolveCategorySkills(plan, task.description, callbacks);
  if (originalRequest) {
    const keywordPrompt = await resolveKeywordSkillsByUserRequest(plan, callbacks);
    if (keywordPrompt) {
      return categoryPrompt ? `${categoryPrompt}\n\n${keywordPrompt}` : keywordPrompt;
    }
  }

  return categoryPrompt;
}

/**
 * Deterministic keyword skill resolution against the original user request.
 * This bypasses the planner-tagging approach and directly matches skill keywords
 * against what the user actually typed (stored in plan.original_request).
 * Results are cached per plan to avoid redundant resolution across tasks.
 */
const keywordSkillCache = new Map<string, string>();
const toolRoutingCache = new Map<string, ResolvedSkills['toolRouting']>();

async function resolveKeywordSkillsByUserRequest(plan: AgentPlan, callbacks?: ExecutorCallbacks): Promise<string> {
  // Return cached result if already resolved for this plan
  if (keywordSkillCache.has(plan.id)) {
    return keywordSkillCache.get(plan.id)!;
  }

  const categorySlug = (plan as any).category_slug || (plan as any).categorySlug;
  const categoryIds: number[] = [];
  if (categorySlug) {
    const category = await getCategoryBySlug(categorySlug);
    if (category) categoryIds.push(category.id);
  }

  // Resolve skills using the original user message (not task description)
  // Handle both snake_case (AgentPlan) and camelCase (TaskPlan) property names
  const userRequest = plan.original_request || (plan as any).originalRequest || '';
  const resolved = await resolveSkills(categoryIds, userRequest);
  const keywordSkills = resolved.skills.filter(s =>
    resolved.activatedBy.keyword.includes(s.name)
  );

  let result = '';
  if (keywordSkills.length > 0) {
    console.log(`[Executor] Matched ${keywordSkills.length} keyword skills against user request:`,
      keywordSkills.map(s => s.name));
    callbacks?.onSkillsLoaded?.(keywordSkills.map(s => ({
      name: s.name,
      triggerReason: 'keyword' as const,
    })));
    result = keywordSkills.map(s => s.prompt_content).join('\n\n');
  }

  // Cache tool routing from resolved skills
  if (resolved.toolRouting && resolved.toolRouting.matches.length > 0) {
    toolRoutingCache.set(plan.id, resolved.toolRouting);
    console.log(`[Executor] Cached tool routing for plan ${plan.id}:`,
      resolved.toolRouting.matches.map(m => `${m.skillName} → ${m.toolName} (${m.forceMode})`));
  }

  keywordSkillCache.set(plan.id, result);
  return result;
}

async function resolveCategorySkills(plan: AgentPlan, taskDescription: string, callbacks?: ExecutorCallbacks): Promise<string> {
  const categorySlug = (plan as any).category_slug || (plan as any).categorySlug;
  if (!categorySlug) return '';

  const category = await getCategoryBySlug(categorySlug);
  if (!category) {
    console.log(`[Executor] No category found for slug: ${categorySlug}`);
    return '';
  }

  const resolved = await resolveSkills([category.id], taskDescription);
  if (resolved.skills.length > 0) {
    console.log(`[Executor] Loaded ${resolved.skills.length} category skills for "${categorySlug}":`,
      resolved.activatedBy);
    callbacks?.onSkillsLoaded?.(resolved.skills.map(s => ({
      name: s.name,
      triggerReason: resolved.activatedBy.always.includes(s.name) ? 'always' as const
        : resolved.activatedBy.category.includes(s.name) ? 'category' as const
        : 'keyword' as const,
    })));
  }
  return resolved.combinedPrompt;
}

// ============ Tool Detection ============

type ExecutorToolType = 'doc_gen' | 'image_gen' | 'web_search' | 'web_extract' | 'web_crawl' | 'web_map' | 'chart_gen' | 'xlsx_gen' | 'pptx_gen' | 'podcast_gen' | 'diagram_gen';
type ExecutorProfileUsed = NonNullable<AgentTask['executor_profile']>;
type ExecutorRouting = { model: ModelSpec; profileUsed: ExecutorProfileUsed };
type TaskExecutionPayload = {
  artifactSaved?: boolean;
  presentationSaved?: boolean;
  content: string;
  tokens_used?: number;
  llm_calls?: number;
  web_searches?: number;
  model_used?: string;
  /** Names of tools executed during this task */
  tools_used?: string[];
};

const TOOL_REGISTRY: Record<ExecutorToolType, { explicitTypes: string[]; keywords: string[] }> = {
  doc_gen:     { explicitTypes: ['document', 'doc_gen', 'generate_document'], keywords: ['document', 'report', 'word', 'docx', 'pdf', 'memo', 'letter', 'brief'] },
  image_gen:   { explicitTypes: ['image', 'image_gen', 'generate_image'], keywords: ['image', 'infographic', 'visual', 'picture', 'graphic', 'illustration', 'draw', 'svg'] },
  chart_gen:   { explicitTypes: ['chart', 'chart_gen', 'generate_chart'], keywords: ['chart', 'graph', 'bar chart', 'line chart', 'pie chart', 'plot'] },
  xlsx_gen:    { explicitTypes: ['xlsx', 'xlsx_gen', 'spreadsheet'], keywords: ['spreadsheet', 'excel', 'xlsx', 'data export', 'table export'] },
  pptx_gen:    { explicitTypes: ['pptx', 'pptx_gen', 'presentation'], keywords: ['presentation', 'slides', 'powerpoint', 'pptx', 'deck'] },
  podcast_gen: { explicitTypes: ['podcast', 'podcast_gen'], keywords: ['podcast', 'audio', 'narrate', 'voice', 'listen'] },
  diagram_gen: { explicitTypes: ['diagram', 'diagram_gen'], keywords: ['diagram', 'flowchart', 'swimlane', 'kanban', 'architecture', 'process flow', 'mindmap', 'mermaid'] },
  web_search:  { explicitTypes: ['search', 'web_search'], keywords: ['search', 'web', 'internet', 'online', 'lookup', 'research'] },
  web_extract: { explicitTypes: ['extract', 'web_extract', 'read_url'], keywords: ['extract', 'read', 'fetch', 'scrape', 'url', 'page content'] },
  web_crawl:   { explicitTypes: ['crawl', 'web_crawl', 'explore_site'], keywords: ['crawl', 'explore', 'site', 'website', 'browse', 'traverse'] },
  web_map:     { explicitTypes: ['map', 'web_map', 'discover_urls'], keywords: ['map', 'discover', 'urls', 'sitemap', 'list pages', 'find links'] },
};

/**
 * Map skill tool_name to executor tool type
 */
function mapSkillToolToExecutorTool(toolName: string): ExecutorToolType | null {
  const mapping: Record<string, ExecutorToolType> = {
    'web_search': 'web_search',
    'web_extract': 'web_extract',
    'web_crawl': 'web_crawl',
    'web_map': 'web_map',
    'document': 'doc_gen', 'document_gen': 'doc_gen', 'doc_gen': 'doc_gen',
    'image': 'image_gen', 'image_gen': 'image_gen',
    'chart': 'chart_gen', 'chart_gen': 'chart_gen',
    'spreadsheet': 'xlsx_gen', 'xlsx_gen': 'xlsx_gen',
    'presentation': 'pptx_gen', 'pptx_gen': 'pptx_gen',
    'podcast': 'podcast_gen', 'podcast_gen': 'podcast_gen',
    'diagram': 'diagram_gen', 'diagram_gen': 'diagram_gen',
  };
  return mapping[toolName.toLowerCase()] || null;
}

/**
 * Detect which tool (if any) should be used for this task
 * Priority order: planner tool_name > skill routing > explicit type match > keyword scoring > fallback search
 */
function detectToolForTask(task: AgentTask, planId?: string): string | null {
  // 0. Planner-specified tool_name (highest priority — planner already evaluated)
  if (task.tool_name && (AVAILABLE_TOOLS[task.tool_name] || isMcpTool(task.tool_name))) {
    return task.tool_name;
  }

  const typeLC = task.type.toLowerCase();
  if (typeLC === 'diagram' || typeLC === 'diagram_gen') return 'diagram_gen';
  const combinedText = `${task.target.toLowerCase()} ${task.description.toLowerCase()}`;

  // 1. Skill-based tool routing (cached from keyword skill resolution)
  if (planId && toolRoutingCache.has(planId)) {
    const routing = toolRoutingCache.get(planId)!;
    for (const match of routing.matches) {
      const mappedTool = mapSkillToolToExecutorTool(match.toolName);
      if (mappedTool && (match.forceMode === 'required' || match.forceMode === 'preferred')) {
        // Check if this task relates to the routed tool's domain
        const toolKeywords = TOOL_REGISTRY[mappedTool]?.keywords || [];
        if (toolKeywords.some(kw => combinedText.includes(kw))) {
          console.log(`[Executor] Skill routing override: ${match.skillName} → ${mappedTool} (${match.forceMode})`);
          return mappedTool;
        }
      }
    }
  }

  // 1. Explicit type match
  for (const [tool, config] of Object.entries(TOOL_REGISTRY)) {
    if (config.explicitTypes.includes(typeLC)) {
      return tool as ExecutorToolType;
    }
  }

  // 2. Keyword scoring for generic "generate" type
  if (typeLC === 'generate') {
    const scores: Partial<Record<ExecutorToolType, number>> = {};
    for (const [tool, config] of Object.entries(TOOL_REGISTRY)) {
      if (tool.startsWith('web_')) continue; // search/extract/crawl/map are not generation tools
      const score = config.keywords.filter(kw => combinedText.includes(kw)).length;
      if (score > 0) scores[tool as ExecutorToolType] = score;
    }
    if (Object.keys(scores).length > 0) {
      return Object.entries(scores).sort(([, a], [, b]) => b - a)[0][0] as ExecutorToolType;
    }
  }

  // 3. Fallback search detection
  if (TOOL_REGISTRY.web_search.keywords.some(kw => combinedText.includes(kw))) {
    return 'web_search';
  }

  return null;
}

export async function resolveExecutorModelForTask(
  task: AgentTask,
  modelConfig: AgentModelConfig,
  plan?: AgentPlan,
  budgetStatus?: { pct: number }
): Promise<ExecutorRouting> {
  const configuredProfiles = modelConfig.executor_profiles;
  let defaultModel = configuredProfiles?.default || getModelForRole('executor', modelConfig);

  // Resolve Auto sentinel on the default executor model
  if (isAutoRoleSpec(defaultModel)) {
    defaultModel = await resolveModelForRole('executor', modelConfig, {
      userMessage: `${task.description} ${task.target}`,
      executorProfile: 'default',
    });
  }

  // Pre-resolve Auto sentinels in executor profiles
  // Build a resolved profiles map so resolveFromProfile stays sync
  const resolvedProfiles: Record<string, ModelSpec> = {};
  if (configuredProfiles) {
    for (const [profileName, profileSpec] of Object.entries(configuredProfiles)) {
      if (profileSpec && isAutoRoleSpec(profileSpec)) {
        // local_private must never resolve to Auto
        if (profileName === 'local_private') {
          console.warn('[Executor] local_private profile is Auto — skipping Auto resolution, using default');
          resolvedProfiles[profileName] = defaultModel;
        } else {
          resolvedProfiles[profileName] = await resolveModelForRole('executor', modelConfig, {
            userMessage: `${task.description} ${task.target}`,
            executorProfile: profileName as ExecutorProfileName,
          });
        }
      } else if (profileSpec) {
        resolvedProfiles[profileName] = profileSpec;
      }
    }
  }

  const availableProfileKeys = new Set(
    Object.keys(configuredProfiles || {})
  ) as Set<NonNullable<AgentTask['executor_profile']>>;

  const resolveFromProfile = (
    profile: ExecutorProfileUsed
  ): ExecutorRouting => {
    const profileModel = resolvedProfiles[profile];
    if (!profileModel) {
      if (profile !== 'default') {
        console.warn(
          `[Executor] Requested executor profile "${profile}" is not configured. Falling back to default profile.`
        );
      }
      return { model: defaultModel, profileUsed: 'default' };
    }
    return { model: profileModel, profileUsed: profile };
  };

  const profile = task.executor_profile ?? inferExecutorProfileForTask(task, availableProfileKeys, plan, budgetStatus);
  const selection = resolveFromProfile(profile);
  if (profile !== 'local_private' && detectToolForTask(task, plan?.id) === 'pptx_gen') {
    const { defaultPresentationAuthor } = await import('../pptxgen/author-model');
    const author = await defaultPresentationAuthor(getRequestContext().categoryIds);
    if (author) return { ...selection, model: { model: author, provider: detectProvider(author), temperature: undefined } };
  }
  return selection;
}

function inferExecutorProfileForTask(
  task: AgentTask,
  availableProfiles: Set<ExecutorProfileUsed>,
  plan?: AgentPlan,
  budgetStatus?: { pct: number }
): ExecutorProfileUsed {
  // O-7: Budget-aware profile downgrade — force fast_low_cost when budget is ≥80% consumed
  if (budgetStatus && budgetStatus.pct >= 80 && availableProfiles.has('fast_low_cost')) {
    console.log(`[Executor] Budget ${budgetStatus.pct}% consumed — downgrading to fast_low_cost`);
    return 'fast_low_cost';
  }

  const type = task.type.toLowerCase();
  const text = `${task.description} ${task.target} ${task.expected_output || ''}`.toLowerCase();
  const dependencyCount = task.dependencies?.length || 0;

  // O-5: Estimate dependency payload size for accurate long-context routing
  let depPayloadSize = 0;
  if (plan && task.dependencies?.length) {
    depPayloadSize = task.dependencies
      .map((depId) => {
        const depTask = plan.tasks.find((t) => t.id === depId);
        return depTask?.result?.length || 0;
      })
      .reduce((a, b) => a + b, 0);
  }
  const isArtifactTask = [
    'document',
    'image',
    'chart',
    'spreadsheet',
    'presentation',
    'podcast',
    'diagram',
    'doc_gen',
    'image_gen',
    'chart_gen',
    'xlsx_gen',
    'pptx_gen',
    'podcast_gen',
    'diagram_gen',
  ].includes(type);

  if (isArtifactTask && availableProfiles.has('artifact_generation')) {
    return 'artifact_generation';
  }

  const likelyLongContext = dependencyCount >= 3
    || text.length > 1200
    || /\b(comprehensive|across|all|full|end-to-end|detailed|multi-step|cross-cutting)\b/.test(text)
    || depPayloadSize > 20_000;
  if (likelyLongContext && availableProfiles.has('long_context')) {
    return 'long_context';
  }

  const deepReasoningType = ['compare', 'synthesize', 'validate'].includes(type);
  const deepReasoningText = /\b(compare|trade-?off|evaluate|risk|root cause|scenario|decision|architecture|analyze|assess|complex|multi-factor)\b/.test(text);
  if ((deepReasoningType || deepReasoningText) && availableProfiles.has('deep_reasoning')) {
    return 'deep_reasoning';
  }

  const fastLowCostType = ['extract', 'search', 'summarize'].includes(type);
  const fastLowCostText = /\b(extract|list|summarize|quick|brief|short|fetch|lookup|count|status)\b/.test(text);
  if ((fastLowCostType || fastLowCostText) && availableProfiles.has('fast_low_cost')) {
    return 'fast_low_cost';
  }

  const codeGenerationType = ['code', 'script', 'function', 'implement', 'develop', 'program'].includes(type);
  const codeGenerationText = /\b(code|script|function|implement|develop|program|refactor|debug|algorithm|class|module|api|endpoint)\b/.test(text);
  if ((codeGenerationType || codeGenerationText) && availableProfiles.has('code_generation')) {
    return 'code_generation';
  }

  const multilingualText = /\b(translate|translation|language|non-english|french|spanish|chinese|arabic|bilingual|localize|i18n)\b/.test(text);
  if (multilingualText && availableProfiles.has('multilingual')) {
    return 'multilingual';
  }

  if (task.subagent_enabled && availableProfiles.has('agentic_tool_loop')) {
    return 'agentic_tool_loop';
  }

  if (availableProfiles.has('default')) {
    return 'default';
  }

  // Should not happen (default profile is required), but keep fail-safe.
  return 'default';
}

// ============ Tool Execution Callbacks ============

export interface ExecutorCallbacks {
  onToolStart?: (name: string, displayName: string, taskId?: number) => void;
  onToolEnd?: (name: string, success: boolean, duration: number, error?: string, taskId?: number) => void;
  onArtifact?: (event: StreamEvent) => void;
  onChecking?: () => void; // When checker validates task result
  onSkillsLoaded?: (skills: { name: string; triggerReason: 'always' | 'category' | 'keyword' }[]) => void;
}

/**
 * Execute a single task
 *
 * @param task - The task to execute
 * @param plan - The parent plan (for context and budget tracking)
 * @param modelConfig - Model configuration
 * @param callbacks - Optional callbacks for streaming progress
 * @returns Execution result
 */
export async function executeTask(
  task: AgentTask,
  plan: AgentPlan,
  modelConfig: AgentModelConfig,
  callbacks?: ExecutorCallbacks
): Promise<ExecutionResult> {
  // Bug fix: Query fresh task status from database for accurate idempotency check
  const planId = (plan as any).id || (plan as any).planId;
  const freshPlan = await getTaskPlan(planId);
  const freshTask = freshPlan?.tasks?.find((t) => t.id === task.id);
  const currentStatus = freshTask?.status || task.status;

  // Check if already executed (idempotency)
  if (currentStatus !== 'pending') {
    return {
      success: true,
      skipReason: `Task already ${currentStatus}`,
    };
  }

  const selectionTask: AgentTask = {
    ...task,
    type: freshTask?.type || task.type,
    target: freshTask?.target || task.target,
    description: freshTask?.description || task.description,
    dependencies: Array.isArray(freshTask?.dependencies) ? freshTask.dependencies : task.dependencies,
    priority: typeof freshTask?.priority === 'number' ? freshTask.priority : task.priority,
    status: (freshTask?.status as AgentTask['status']) || task.status,
    executor_profile: freshTask?.executor_profile || task.executor_profile,
  };
  const executorSelection = await resolveExecutorModelForTask(selectionTask, modelConfig, plan);

  // Mark as running and save state history
  try {
    await transitionTaskState(planId, task.id, 'running', {
      executor_profile: executorSelection.profileUsed,
      executor_model_used: executorSelection.model.model,
    });
  } catch (error) {
    return {
      success: false,
      error: `Failed to transition to running: ${error instanceof Error ? error.message : String(error)}`,
      skipped: true,
    };
  }

  try {
    // Get task timeout: per-task override > type default > plan budget > global default
    const typeTimeoutMap: Record<string, number> = {
      image: 15,
      document: 15,
      chart: 10,
      diagram: 10,
      spreadsheet: 10,
      presentation: 15,
      podcast: 15,
      research: 10,
      deep_analysis: 20,
    };
    const timeoutMinutes = task.task_timeout_minutes
      || typeTimeoutMap[task.type]
      || plan.budget?.task_timeout_minutes
      || 5;
    const timeoutMs = timeoutMinutes * 60 * 1000;

    // Perform task execution with timeout enforcement
    const result = await Promise.race([
      runWithContextAsync({threadId:plan.thread_id??(plan as any).threadId,userId:plan.user_id??(plan as any).userId,
        privateExecutor:task.executor_profile === 'local_private',
        presentationRequest:task.description,agentTask:task.description},()=>performTaskExecution(task, plan, modelConfig, callbacks, executorSelection)),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Task execution timed out after ${timeoutMinutes} minutes`)), timeoutMs)
      ),
    ]);

    // Quality check with 80% threshold
    callbacks?.onChecking?.();
    const checkResult = await checkTaskQuality(task, result.content, modelConfig);
    const totalTokens = (result.tokens_used || 0) + (checkResult.tokens_used || 0);
    const totalLlmCalls = (result.llm_calls || 0) + (checkResult.llm_calls || 0);

    // Handle check result
    if (checkResult.status === 'approved') {
      // Auto-approved
      await transitionTaskState(plan.id, task.id, 'done', {
        result: result.content,
        confidence_score: checkResult.confidence_score,
        tokens_used: totalTokens,
        llm_calls: totalLlmCalls,
        executor_model_used: result.model_used,
      });

      return {
        success: true,
        result: result.content,
        confidence: checkResult.confidence_score,
        tokens_used: totalTokens,
        llm_calls: totalLlmCalls,
        web_searches: result.web_searches,
        tools_used: result.tools_used,
      };
    } else {
      // Low confidence - mark as needs_review
      await transitionTaskState(plan.id, task.id, 'needs_review', {
        result: result.content,
        confidence_score: checkResult.confidence_score,
        review_notes: checkResult.notes,
        tokens_used: totalTokens,
        llm_calls: totalLlmCalls,
        executor_model_used: result.model_used,
      });

      return {
        success: false,
        needsReview: true,
        artifactSaved:result.artifactSaved,
        presentationSaved: result.presentationSaved,
        result: result.content,
        confidence: checkResult.confidence_score,
        retry_suggestion: checkResult.retry_suggestion,
        tokens_used: totalTokens,
        llm_calls: totalLlmCalls,
        web_searches: result.web_searches,
        tools_used: result.tools_used,
      };
    }
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    const isRetryable = isRecoverableApiError(error as Error);

    if (isRetryable && (task.retry_count || 0) < 2) {
      const retryDelayMs = Math.min(Math.pow(2, task.retry_count || 0) * 1000, 30000);
      const retryAfter = Date.now() + retryDelayMs;
      await transitionTaskState(plan.id, task.id, 'pending', {
        error: errorMsg,
        retry_suggestion: 'retry_same_provider',
        retry_count: (task.retry_count || 0) + 1,
        retry_context: `Transient error: ${isRetryable}. Will retry after ${retryDelayMs}ms.`,
        retry_after: retryAfter,
      });
      return {
        success: false,
        error: errorMsg,
        needsRetry: true,
        retryAfter,
      };
    }

    // Fatal or exhausted — mark skipped
    const fallbackModel = executorSelection.model.model;
    await transitionTaskState(plan.id, task.id, 'skipped', {
      error: errorMsg,
      executor_profile: executorSelection.profileUsed,
      executor_model_used: fallbackModel,
    });

    return {
      success: false,
      error: errorMsg,
      skipped: true,
    };
  }
}

/**
 * Perform actual task execution (LLM call or tool execution)
 */
async function performTaskExecution(
  task: AgentTask,
  plan: AgentPlan,
  modelConfig: AgentModelConfig,
  callbacks?: ExecutorCallbacks,
  executorSelection?: ExecutorRouting
): Promise<TaskExecutionPayload> {
  // Detect if this task requires a tool
  // On retry with fallback strategy, skip tool detection and use LLM instead
  const isRetryWithFallback = task.retry_count && task.retry_count > 0 &&
    (task.retry_strategy === 'fallback_ascii_diagram' || task.retry_strategy === 'fallback_text_description');

  const toolType = isRetryWithFallback ? null : detectToolForTask(task, plan.id);
  const { model: taskExecutorModel } = executorSelection || await resolveExecutorModelForTask(task, modelConfig, plan);

  if (toolType) {
    return executeToolForTask(task, plan, taskExecutorModel, toolType, callbacks);
  }

  // Default: LLM-based execution
  let prompt = await buildExecutionPrompt(task, plan);
  let webSearches = 0;

  // Handle retry strategies that augment the prompt
  if (task.retry_count && task.retry_count > 0 && task.retry_strategy) {
    if (task.retry_strategy === 'fallback_ascii_diagram') {
      prompt += '\n\n**FALLBACK: Generate an ASCII/text-based diagram instead of Mermaid. Use box-drawing characters or simple text layout.**';
    } else if (task.retry_strategy === 'fallback_text_description') {
      prompt += '\n\n**FALLBACK: Instead of generating an image, provide a detailed textual description of the visual with key data points and layout.**';
    } else if (task.retry_strategy === 'expand_web_search') {
      // Prepend web search results to provide additional context
      try {
        const searchResult = await executeWebSearchTool(
          { ...task, target: task.target || task.description } as AgentTask,
          callbacks
        );
        webSearches += 1;
        prompt += `\n\n**Additional web search context (added on retry):**\n${searchResult}`;
      } catch {
        prompt += '\n\n**Note: Web search augmentation was attempted but failed. Use available context to improve the response.**';
      }
    } else if (task.retry_strategy === 'more_specific_prompt') {
      prompt += `\n\n**Be more specific and detailed. Expected output: ${task.expected_output || task.description}**`;
    }
  }

  // Resolve skills for this plan's category context
  const skillPrompt = await resolveSkillsForTask(plan, task, callbacks);

  // Load configurable system prompt (falls back to default).
  //
  // Response-style scoping: the resolved `<response_style>` block is
  // intentionally NOT threaded into the executor. Executor outputs are
  // intermediate artifacts that the summarizer/main LLM later consolidates;
  // injecting personal tone/verbosity here would override DOMAIN-SPECIFIC
  // GUIDELINES, RAG grounding, and the executor's task contract. Tone is
  // applied at the main-LLM layer.
  const basePrompt = await getExecutorSystemPrompt();

  // Build system prompt with skills injected
  let systemPrompt = basePrompt;
  if (skillPrompt) {
    systemPrompt = `${basePrompt}\n\n--- DOMAIN-SPECIFIC GUIDELINES ---\n${skillPrompt}`;
  }

  // Get executor model (with escalation on retries)
  let executorModel: ModelSpec = taskExecutorModel;

  if (task.retry_count && task.retry_count > 0) {
    try {
      const backups = await backupsAfterFailure(executorModel.model);
      const model = backups[task.retry_count - 1];
      if (model) executorModel = { ...executorModel, model, provider: detectProvider(model) };
    } catch (e) {
      console.warn('[Executor] Model escalation failed, using default:', e);
    }

    // M-7: Conditional thinking on retries — enable for reasoning failures, disable for others
    const reasoningTaskTypes = ['compare', 'synthesize', 'validate', 'analyze'];
    const isReasoningFailure = reasoningTaskTypes.includes(task.type.toLowerCase()) ||
      task.retry_strategy === 'more_specific_prompt';

    if (isReasoningFailure && !executorModel.thinking_enabled) {
      console.log(`[Executor] Retry ${task.retry_count} on reasoning task — enabling thinking for deeper analysis`);
      executorModel = { ...executorModel, thinking_enabled: true };
      prompt += '\n\n**THINK STEP BY STEP: Take time to reason through this carefully before answering.**';
    } else if (!isReasoningFailure && executorModel.thinking_enabled) {
      // O-14: Disable thinking for non-reasoning retries
      console.log(`[Executor] Retry ${task.retry_count} with thinking_enabled — disabling thinking for different approach`);
      executorModel = { ...executorModel, thinking_enabled: false };
      prompt += '\n\n**APPROACH DIFFERENTLY: Your previous attempt with extended reasoning did not succeed. Try a simpler, more direct approach.**';
    }
  }

  // Generate result (with fallback chain on recoverable errors)
  const response = await generateWithModelFallback(executorModel, prompt, {
    systemPrompt,
    temperature: 0.4, // Balanced creativity
  });

  return {
    content: response.content,
    tokens_used: response.tokens_used,
    llm_calls: 1,
    web_searches: webSearches,
    model_used: response.model || executorModel.model,
    tools_used: [],
  };
}

/**
 * Execute a tool for the task
 */
async function executeToolForTask(
  task: AgentTask,
  plan: AgentPlan,
  executorModel: ModelSpec,
  toolType: string,
  callbacks?: ExecutorCallbacks
): Promise<TaskExecutionPayload> {
  const startTime = Date.now();

  // Get display name for the tool (static map for built-in tools, dynamic for others)
  const toolDisplayNames: Record<string, string> = {
    doc_gen: 'Document Generation',
    image_gen: 'Image Generation',
    web_search: 'Web Search',
    web_extract: 'Web Extract',
    web_crawl: 'Web Crawl',
    web_map: 'Web Map',
    chart_gen: 'Chart Generation',
    xlsx_gen: 'Spreadsheet Generation',
    pptx_gen: 'Presentation Generation',
    podcast_gen: 'Podcast Generation',
    diagram_gen: 'Diagram Generation',
  };

  const displayName = toolDisplayNames[toolType]
    || AVAILABLE_TOOLS[toolType]?.displayName
    || toolType;
  callbacks?.onToolStart?.(toolType, displayName, task.id);

  try {
    let result: TaskExecutionPayload;

    switch (toolType) {
      case 'doc_gen':
        result = await executeDocGenTool(task, plan, executorModel, callbacks);
        break;
      case 'image_gen':
        result = { content: await executeImageGenTool(task, plan, callbacks) };
        break;
      case 'chart_gen':
        {
          const content=await executeGenericTool(task,plan,'chart_gen',executorModel,callbacks);
          result={content};
          const chart=JSON.parse(content);
          if(chart.success&&chart.visualizationHint){
            callbacks?.onArtifact?.({type:'artifact',subtype:'visualization',data:{...chart.visualizationHint,data:chart.data,title:chart.chartTitle,notes:chart.notes,seriesMode:chart.seriesMode}});
          }
        }
        break;
      case 'xlsx_gen':
        result = await executeXlsxGenTool(task, plan, executorModel, callbacks);
        break;
      case 'pptx_gen':
        result = await executePptxGenTool(task, plan, executorModel, callbacks);
        break;
      case 'podcast_gen':
        result = await executePodcastGenTool(task, plan, executorModel, callbacks);
        break;
      case 'diagram_gen':
        result = await executeDiagramGenTool(task, plan, executorModel, callbacks);
        break;
      case 'web_search':
        result = {
          content: await executeWebSearchTool(task, callbacks),
          web_searches: 1,
        };
        break;
      default:
        // Generic bridge — handles any AVAILABLE_TOOLS tool
        if (AVAILABLE_TOOLS[toolType]) {
          result = { content: await executeGenericTool(task, plan, toolType, executorModel, callbacks) };
        } else {
          throw new Error(`Unknown tool type: ${toolType}`);
        }
    }

    if(['doc_gen','xlsx_gen','image_gen','diagram_gen','chart_gen','html_gen','file_to_html'].includes(toolType)){
      try{
        const {success,review}=JSON.parse(result.content);
        if(success&&review?.digest){
          result.artifactSaved=true;
          result.tokens_used=(result.tokens_used??0)+review.tokens;
          result.llm_calls=(result.llm_calls??0)+review.calls;
        }
      }catch{ /* The checker rejects incomplete receipts. */ }
    }
    const duration = Date.now() - startTime;
    callbacks?.onToolEnd?.(toolType, true, duration, undefined, task.id);

    return {
      ...result,
      tokens_used: result.tokens_used || 0,
      llm_calls: result.llm_calls || 0,
      web_searches: result.web_searches || 0,
      tools_used: [toolType],
    };
  } catch (error) {
    const duration = Date.now() - startTime;
    const errorMsg = error instanceof Error ? error.message : String(error);
    callbacks?.onToolEnd?.(toolType, false, duration, errorMsg);
    throw error;
  }
}

/**
 * Execute document generation tool
 */
function artifactCheck(review: import('../artifact-review/agent').Report | undefined, digest?: string) {
  if (!review) return;
  const verified = review.passed && review.digest === digest && !review.issues.length && !review.unresolvedCount;
  const issue = reviewNotices(verified, review.issues, review.correctedIssues ?? [], review.minorNotes ?? []);
  return { verified, issue, reviewer: review.reviewer, corrections: review.edits };
}
async function executeDocGenTool(
  task: AgentTask,
  plan: AgentPlan,
  executorModel: ModelSpec,
  callbacks?: ExecutorCallbacks
): Promise<TaskExecutionPayload> {
  // Resolve skills for this plan's category context
  const skillPrompt = await resolveSkillsForTask(plan, task, callbacks);

  // Build system prompt with skills injected
  // Skills are CRITICAL for document generation - they define the output structure
  let docSystemPrompt = DOC_CONTENT_SYSTEM_PROMPT;
  if (skillPrompt) {
    docSystemPrompt = `${DOC_CONTENT_SYSTEM_PROMPT}\n\n--- DOMAIN-SPECIFIC GUIDELINES ---\nFollow these guidelines precisely when generating the document:\n\n${skillPrompt}`;
  }

  // First, generate the document content using LLM
  const contentPrompt = buildDocContentPrompt(task, plan);
  const contentResponse = await generateWithModelFallback(executorModel, contentPrompt, {
    systemPrompt: docSystemPrompt,
    temperature: 0.4,
  });

  const generatedContent = contentResponse.content;

  // Determine format from task description
  let format: 'docx' | 'pdf' | 'md' = 'docx';
  const descLower = task.description.toLowerCase();
  if (descLower.includes('pdf')) format = 'pdf';
  else if (descLower.includes('markdown') || descLower.includes('.md')) format = 'md';

  // Generate document title from task
  const title = task.target || `${plan.title} - Task ${task.id}`;

  // Execute the doc_gen tool with request context
  // Note: plan may have either snake_case (AgentPlan) or camelCase (TaskPlan) properties
  // depending on how it was loaded. Handle both cases.
  const threadId = (plan as any).thread_id || (plan as any).threadId;
  const userId = (plan as any).user_id || (plan as any).userId;

  // Bug fix: Wrap in try-catch for graceful error handling
  let result: string;
  try {
    result = await runWithContextAsync(
      { threadId, userId, browserModel:contentResponse.model || executorModel.model },
      async () => {
        return await documentGenerationTool.execute({
          title,
          content: generatedContent,
          format,
        });
      }
    );
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    return {
      content: `Document generation failed: ${errorMsg}`,
      tokens_used: contentResponse.tokens_used,
      llm_calls: 1,
      model_used: contentResponse.model || executorModel.model,
    };
  }

  // Parse result and emit artifact event
  try {
    const parsed = JSON.parse(result);
    if (parsed.success && parsed.document) {
      const docInfo: GeneratedDocumentInfo = {
        artifactCheck:artifactCheck(parsed.review, parsed.document.digest),id: parsed.document.id,
        filename: parsed.document.filename,
        fileType: parsed.document.fileType,
        fileSize: parsed.document.fileSize,
        fileSizeFormatted: parsed.document.fileSizeFormatted,
        downloadUrl: parsed.document.downloadUrl,
        expiresAt: parsed.document.expiresAt || null,
      };

      callbacks?.onArtifact?.({
        type: 'artifact',
        subtype: 'document',
        data: docInfo,
      });

      return {
        content: result,
        tokens_used: contentResponse.tokens_used,
        llm_calls: 1,
        model_used: contentResponse.model || executorModel.model,
      };
    } else {
      return {
        content: `Document generation failed: ${parsed.error || 'Unknown error'}`,
        tokens_used: contentResponse.tokens_used,
        llm_calls: 1,
        model_used: contentResponse.model || executorModel.model,
      };
    }
  } catch {
    return {
      content: result,
      tokens_used: contentResponse.tokens_used,
      llm_calls: 1,
      model_used: contentResponse.model || executorModel.model,
    };
  }
}

/**
 * Execute image generation tool
 */
async function executeImageGenTool(
  task: AgentTask,
  plan: AgentPlan,
  callbacks?: ExecutorCallbacks
): Promise<string> {
  // Build image prompt from task and context
  const imagePrompt = buildImagePrompt(task, plan);

  // Determine style from task
  let style: 'infographic' | 'diagram' | 'illustration' | 'chart' = 'infographic';
  const descLower = task.description.toLowerCase();
  if (descLower.includes('diagram')) style = 'diagram';
  else if (descLower.includes('chart')) style = 'chart';
  else if (descLower.includes('illustration')) style = 'illustration';

  // Execute image generation
  const ctx = getRequestContext();
  const request = plan.original_request || ctx.userMessage || task.description;
  const intent = outputIntent(request, ['image_gen']);
  if (intent.kind === 'clarify') return 'Image request needs clarification before generation.';
  const imageBrief = ctx.imageBrief ?? (intent.svg || intent.png ? {
    key: intent.views.length === 1 ? intent.views[0] : task.description.slice(0, 100), architecture: intent.architecture,
    png: intent.png, svg: intent.svg, includePng: intent.includePng, inventory: [], links: [],
  } : undefined);
  const result = await runWithContextAsync({ imageBrief, userMessage: request }, () =>
    imageGenTool.execute({ prompt: imagePrompt, style, aspectRatio: '16:9', svg: imageBrief?.svg === true }),
  );

  // Parse result and emit artifact event
  try {
    const parsed = JSON.parse(result);
    // Note: Response uses 'imageHint' (not 'image') per ImageGenResponse type
    if (parsed.success && parsed.imageHint) {
      const imageInfo: GeneratedImageInfo = {
        id: parsed.imageHint.id || `img-${Date.now()}`,
        url: parsed.imageHint.url,
        thumbnailUrl: parsed.imageHint.thumbnailUrl,
        alt: parsed.imageHint.alt || `${style} visualization: ${task.description.substring(0, 100)}`,
        ...imageDetails(parsed.metadata, parsed.review),
        width: parsed.imageHint.width || 1024,
        height: parsed.imageHint.height || 1024,
        expiresAt: parsed.imageHint.expiresAt ?? null,
      };

      callbacks?.onArtifact?.({
        type: 'artifact',
        subtype: 'image',
        data: imageInfo,
      });

      return JSON.stringify({
        success: true, imageHint: imageInfo, digest: parsed.digest, review: parsed.review,
        metadata: {
          provider: imageInfo.provider, model: imageInfo.model, view: imageInfo.view,
          diagnostics: { format: imageInfo.format, textChecked: imageInfo.textChecked, includePng: imageBrief?.includePng },
        },
      });
    } else {
      return `Image generation failed: ${parsed.error?.message || parsed.error || 'Unknown error'}`;
    }
  } catch {
    return result;
  }
}

/**
 * Execute web search tool
 */
async function executeWebSearchTool(
  task: AgentTask,
  callbacks?: ExecutorCallbacks
): Promise<string> {
  // Build search query from task
  const query = task.target || task.description;

  // Bug fix: Validate query is not empty
  if (!query || query.trim().length === 0) {
    return 'Web search failed: No search query provided. Task target and description are both empty.';
  }

  // Extract quantity from task text (e.g., "top 10", "5 best", "find 20")
  const combinedText = `${task.target || ''} ${task.description || ''}`;
  const quantityMatch = combinedText.match(/(?:top|best|find|search|get)\s+(\d+)|(\d+)\s+(?:top|best|results?|items?|movies?|shows?|books?)/i);
  const maxResults = quantityMatch ? Math.min(Math.max(parseInt(quantityMatch[1] || quantityMatch[2], 10), 1), 20) : 5;
  if (maxResults !== 5) {
    console.log(`[Executor] Detected quantity ${maxResults} in search task, overriding default max_results`);
  }

  // Execute web search — search_depth, topic, time_range etc. default to admin settings
  const result = await tavilyWebSearch.execute({
    query,
    max_results: maxResults,
  });

  // Parse and format results
  try {
    const parsed = JSON.parse(result);
    if (parsed.error) {
      return `Web search failed: ${parsed.error}`;
    }

    // Format search results
    const results = parsed.results || [];
    if (results.length === 0) {
      return 'No search results found.';
    }

    let formatted = `Found ${results.length} results:\n\n`;
    for (const r of results.slice(0, 5)) {
      formatted += `**${r.title}**\n${r.url}\n${r.content?.substring(0, 200)}...\n\n`;
    }

    // Include AI answer if available
    if (parsed.answer) {
      formatted = `**Summary:** ${parsed.answer}\n\n${formatted}`;
    }

    // Note: Removed table visualization for search results in autonomous mode
    // Search results are stored as text and passed to dependent analyze tasks
    // The analyze task should process the results, then outputs (doc/image/chart)
    // can visualize the analysis, not raw search URLs

    return formatted;
  } catch {
    return result;
  }
}

/**
 * Generic tool bridge — executes any tool from AVAILABLE_TOOLS registry.
 * The planner already decided which tool to use; this just executes it.
 * Extracts URL from task target for URL-based tools.
 */
async function executeGenericTool(
  task: AgentTask,
  plan: AgentPlan,
  toolName: string,
  executorModel: ModelSpec,
  callbacks?: ExecutorCallbacks
): Promise<string> {
  // 1. Check global enablement
  const globallyEnabled = await isToolEnabled(toolName);
  if (!globallyEnabled) {
    return JSON.stringify({ success: false, errorCode: 'TOOL_DISABLED',
      message: `Tool "${toolName}" is not enabled globally` });
  }

  // 2. Check per-category enablement
  const categorySlug = (plan as any).category_slug || (plan as any).categorySlug;
  if (categorySlug) {
    try {
      const category = await getCategoryBySlug(categorySlug);
      if (category) {
        const categoryEnabled = await isToolEnabledForCategory(toolName, category.id);
        if (!categoryEnabled) {
          return JSON.stringify({ success: false, errorCode: 'TOOL_DISABLED',
            message: `Tool "${toolName}" is disabled for category "${categorySlug}"` });
        }
      }
    } catch {
      // Non-fatal: if category check fails, proceed with global check result
    }
  }

  const tool = AVAILABLE_TOOLS[toolName];
  if (!tool && isMcpTool(toolName)) {
    // MCP tools are dispatched through executeTool; the agent executor generic
    // bridge does not build MCP arguments, so route back through executeTool.
    const { executeTool } = await import('../tools');
    return await executeTool(toolName, JSON.stringify({ target: task.target, description: task.description }));
  }
  if (!tool) {
    return `Tool "${toolName}" not found in registry`;
  }

  // 3. Build arguments using the tool's function definition schema
  if (tool.definition?.function?.parameters) {
    try {
      const schema = tool.definition.function.parameters;
      const argPrompt = buildToolArgumentPrompt(task, toolName, tool.definition.function.description || '', schema);
      const argResponse = await generateWithModelFallback(executorModel, argPrompt, {
        systemPrompt: 'You are a tool argument extractor. Output ONLY valid JSON that matches the provided schema. Do not include markdown fences, explanations, or any text outside the JSON.',
        temperature: 0.1,
        maxTokens: 1000,
      });

      const parsed = extractJSON(argResponse.content);
      if (parsed.found && parsed.json) {
        try {
          const args = JSON.parse(parsed.json);
          if (typeof args === 'object' && args !== null) {
            console.log(`[Executor] Generic tool bridge: ${toolName} with schema-driven args`);
            return await runWithContextAsync({browserModel:argResponse.model||executorModel.model},()=>tool.execute(args));
          }
        } catch {
          // Invalid JSON from extraction, fall through to fallback
        }
      }
    } catch (e) {
      console.warn(`[Executor] Schema-driven argument extraction failed for ${toolName}, falling back:`, e);
    }
  }

  // 4. Fallback: URL extraction for URL-based tools
  const urlMatch = task.target.match(/https?:\/\/[^\s,)]+/);
  let url: string;

  if (urlMatch) {
    url = urlMatch[0];
  } else {
    url = task.target.trim().split(/[\s,]+/)[0];
    if (!url.includes('://')) {
      url = `https://${url}`;
    }
  }

  const args: Record<string, unknown> = { url };
  if (toolName === 'website_analysis') {
    args.accessibilityAudit = true;
  }

  console.log(`[Executor] Generic tool bridge: ${toolName}(${url}) [fallback]`);
  return await tool.execute(args);
}

function buildToolArgumentPrompt(
  task: AgentTask,
  toolName: string,
  toolDescription: string,
  schema: Record<string, unknown>
): string {
  return `Extract arguments for the tool "${toolName}" from the task below.

Tool description: ${toolDescription}

Required JSON schema:
${JSON.stringify(schema, null, 2)}

Task description: ${task.description}
Task target: ${task.target || '(none)'}

Output ONLY a JSON object matching the schema. Use null for optional fields when not applicable.`;
}

/**
 * Execute spreadsheet generation tool
 */
async function executeXlsxGenTool(
  task: AgentTask,
  plan: AgentPlan,
  executorModel: ModelSpec,
  callbacks?: ExecutorCallbacks
): Promise<TaskExecutionPayload> {
  // Use LLM to generate structured spreadsheet data from task context
  const depContext = buildDependencyContext(task, plan);
  const prompt = `Use Excel formulas only in formulas, leave their target cells null, and use numeric values for inputs. Omit formulas if unnecessary. Generate spreadsheet data for: ${task.description}\n\n${depContext}\n\nRespond with JSON: { "filename": "...", "sheets": [{ "name": "...", "headers": [...], "rows": [[...], ...], "formulas": [{"cell":"C2","formula":"=A2*B2"}] }] }`;
  const response = await generateWithModelFallback(executorModel, prompt, { temperature: 0.3 });

  try {
    const extracted = extractJSON(response.content);
    if (!extracted.found) {
      return {
        content: `Spreadsheet generation failed: could not find JSON in LLM response`,
        tokens_used: response.tokens_used,
        llm_calls: 1,
        model_used: response.model || executorModel.model,
      };
    }
    const data = JSON.parse(extracted.json);
    // Normalize: LLM may return "title" instead of "filename"
    if (!data.filename && data.title) data.filename = data.title;
    if (!data.filename) data.filename = task.target || 'spreadsheet';

    // Validate sheets structure before passing to tool (LLM may return wrong format)
    if (!Array.isArray(data.sheets)) {
      // Try to recover: if sheets is an object with a single sheet's data, wrap it
      if (data.sheets && typeof data.sheets === 'object' && data.sheets.headers) {
        data.sheets = [{ name: 'Sheet1', ...data.sheets }];
      } else if (data.headers && Array.isArray(data.rows)) {
        // LLM returned flat structure instead of sheets array
        data.sheets = [{ name: 'Sheet1', headers: data.headers, rows: data.rows }];
      } else {
        return {
          content: `Spreadsheet generation failed: LLM returned invalid sheets format (expected array, got ${typeof data.sheets})`,
          tokens_used: response.tokens_used,
          llm_calls: 1,
          model_used: response.model || executorModel.model,
        };
      }
    }
    // Ensure each sheet has required fields
    for (const sheet of data.sheets) {
      if (!sheet.name) sheet.name = 'Sheet1';
      if (!Array.isArray(sheet.headers)) sheet.headers = [];
      if (!Array.isArray(sheet.rows)) sheet.rows = [];
    }

    const threadId = (plan as any).thread_id || (plan as any).threadId;
    const userId = (plan as any).user_id || (plan as any).userId;

    const result = await runWithContextAsync(
      { threadId, userId, browserModel:response.model || executorModel.model },
      () => xlsxGenTool.execute(data)
    );

    const parsed = JSON.parse(result);
    if (parsed.success && parsed.document) {
      callbacks?.onArtifact?.({ type: 'artifact', subtype: 'document', data: {...parsed.document,fileType:'xlsx',artifactCheck:artifactCheck(parsed.review, parsed.document.digest)} });
      return {
        content: result,
        tokens_used: response.tokens_used,
        llm_calls: 1,
        model_used: response.model || executorModel.model,
      };
    }
    return {
      content: `Spreadsheet generation failed: ${parsed.error || 'Unknown error'}`,
      tokens_used: response.tokens_used,
      llm_calls: 1,
      model_used: response.model || executorModel.model,
    };
  } catch (error) {
    return {
      content: `Spreadsheet generation failed: ${error instanceof Error ? error.message : 'could not parse structured data from LLM response'}`,
      tokens_used: response.tokens_used,
      llm_calls: 1,
      model_used: response.model || executorModel.model,
    };
  }
}

/**
 * Execute presentation generation tool
 */
async function executePptxGenTool(
  task: AgentTask,
  plan: AgentPlan,
  executorModel: ModelSpec,
  callbacks?: ExecutorCallbacks
): Promise<TaskExecutionPayload> {
  const depContext = buildDependencyContext(task, plan);
  const prompt = `Generate a professional presentation for: ${task.description}

${depContext}\n\n${storyInstructions}${await chatAuthorBrief(task.description)}

Use the shared exhibit format above. For single visual slides these legacy types are also available.
Available slide types and required fields:
- title: { title, description }                                   — first slide only
- content: { title, content, icon }                               — last resort; use an approved icon name
- chart: { title, chartData: { categories:[...], series:[{name,values:[...]}], chartType:"bar"|"line"|"pie"|"doughnut"|"area" } }
- table: { title, tableData: { headers:[...], rows:[[...],...] } }
- timeline: { title, timelineData: { events:[{date,title,description}] } }
- project Gantt: type timeline, timelineData: { gantt:{unit:"week"|"month",periods:number}, events:[{phase,date,title,kind:"work"|"meeting"|"delivery"|"milestone"}] }. Date is a 1-based period, range "1-4" or list "2,6,10". Group activities by phase in order. A non-work range repeats the marker. Use up to 26 weeks or 12 months.
- detailed delivery approach: follow the process overview with one icon-grid per phase as space allows. Use Objective, Activities, Deliverables, Outcomes in this order. Include dates, owner, effort and acceptance criteria only when supported.
- metric-cards: { title, metricCardsData: { cards:[{label,value,trend:"up"|"down"|"flat",trendValue}] } }
- stats: { title, stats:[{value,label,caption?}] }
- comparison: { title, leftContent, rightContent }
- two-column: { title, leftContent, rightContent }
- swot: { title, swotData: { strengths:[...], weaknesses:[...], opportunities:[...], threats:[...] } }
- funnel: { title, funnelData: { stages:[{label,value}] } }
- process: { title, processData: { steps:[{number,title,description,kind}], edges:[{from,to,label}], orientation, showNumbers, showArrows } }
- mermaid: { title, mermaid, mermaidMode:"auto"|"native"|"vector" }
- swimlane: { title, swimlaneData: { lanes:["Requester","Reviewer"], steps:[{number,title,lane,kind}], edges:[{from,to,label}], orientation } }
- before-after: { title, beforeAfterData: { left:{label,content}, right:{label,content} } }
- icon-grid: { title, iconGridData: { items:[{icon,title,desc}] } }
- radial-progress: { title, radialProgressData: { items:[{label,value,color}] } }
- pyramid: { title, pyramidData: { levels:[{label}] } }
- kanban: { title, kanbanData: { columns:[{header,cards:[...]}] } }
- comparison-matrix: { title, comparisonMatrixData: { headers:[...], rows:[[...],...] } }
- quote: { title, quoteData: { quote, attribution } }
- agenda: { title, agendaData: { items:[{number,title,description}] } }
- team: { title, teamData: { members:[{name,role,bio}] } }
- geo: { title, geoData: { markers:[{label,lat,lng}] } }
- image: { title, imagePrompt, imageStyle }                       — if image_gen enabled
- closing: { title, description }                                  — final slide only

All slide types support optional "description" and "speakerNotes".

Supply evidence, takeaway and optional jump {label,slide} per slide. For material figures outside the shared calculation graph, provide claims as [{label,unit,period,status,value,source}], where status is observed, assumption, calculated or unknown. Calculated figures need inputs, operation (sum, difference, percentChange or ratio) and decimals. Include decisionData with owner, approver, action, fundingRequested and spendingCap when applicable.

Respond with JSON: { "brief":{"audience":"...","purpose":"pitch","decision":"..."}, "title": "...", "figures": [], "slides": [ { "type": "...", "title": "...", ...per-type fields... } ] }`;
  const response = await generateWithModelFallback(executorModel, prompt, { temperature: 0.4,effort:{mode:getRequestContext().effort?.mode??'auto',stage:'plan'} });
  console.info('[Presentation] provider usage',{model:response.model,stage:'plan',requested:getRequestContext().effort?.mode??'auto',effective:response.effectiveEffort,...providerCounts(response.usage,0)});

  try {
    const extracted = extractJSON(response.content);
    if (!extracted.found) {
      return {
        content: `Presentation generation failed: could not find JSON in LLM response`,
        tokens_used: response.tokens_used,
        llm_calls: 1,
        model_used: response.model || executorModel.model,
      };
    }
    const data = JSON.parse(extracted.json);
    const threadId = (plan as any).thread_id || (plan as any).threadId;
    const userId = (plan as any).user_id || (plan as any).userId;

    const result = await runWithContextAsync(
      { threadId, userId,browserModel: response.provider === executorModel.provider && executorModel.model.endsWith(response.model) ? executorModel.model : response.model },
      () => pptxGenTool.execute(data)
    );

    const parsed = JSON.parse(result);
    if (parsed.success && parsed.document) {
      const review = parsed.review as import('@/types/pptx-gen').PresentationReview | undefined;
      callbacks?.onArtifact?.({ type: 'artifact', subtype: 'document',
        data: {...parsed.document, presentationCheck:presentationCheck(review,parsed.document)} });
      return {
        presentationSaved: Boolean(parsed.document.id && parsed.document.digest &&
          parsed.review?.receipt?.digest === parsed.document.digest),
        content: JSON.stringify({document:parsed.document,review:parsed.review}),
        tokens_used: response.tokens_used + (parsed.review?.critic?.tokens ?? 0) + (parsed.review?.finalReview?.tokens ?? 0),
        llm_calls: (parsed.review?.critic ? 2 : 1) + (parsed.review?.finalReview?.calls ?? 0),
        model_used: response.model || executorModel.model,
      };
    }
    return {
      content: `Presentation generation failed: ${parsed.error || 'Unknown error'}`,
      tokens_used: response.tokens_used,
      llm_calls: 1,
      model_used: response.model || executorModel.model,
    };
  } catch (error) {
    return {
      content: `Presentation generation failed: ${error instanceof Error ? error.message : 'could not parse structured data from LLM response'}`,
      tokens_used: response.tokens_used,
      llm_calls: 1,
      model_used: response.model || executorModel.model,
    };
  }
}

/**
 * Execute podcast generation tool
 */
async function executePodcastGenTool(
  task: AgentTask,
  plan: AgentPlan,
  executorModel: ModelSpec,
  callbacks?: ExecutorCallbacks
): Promise<TaskExecutionPayload> {
  const depContext = buildDependencyContext(task, plan);
  const prompt = `Write a podcast script for: ${task.description}\n\n${depContext}\n\nWrite a natural, conversational script suitable for text-to-speech narration. 2-5 minutes length.`;
  const response = await generateWithModelFallback(executorModel, prompt, { temperature: 0.5 });

  try {
    const { generatePodcast } = await import('../tools/podcast-gen');
    const result = await generatePodcast({
      topic: task.target || `${plan.title} - Podcast`,
      content: response.content,
    });

    if (result.success && result.podcastHint) {
      callbacks?.onArtifact?.({ type: 'artifact', subtype: 'podcast', data: result.podcastHint });
      return {
        content: `Podcast generated: ${result.podcastHint.filename || 'podcast.mp3'}`,
        tokens_used: response.tokens_used,
        llm_calls: 1,
        model_used: response.model || executorModel.model,
      };
    }
    return {
      content: `Podcast generation failed: ${result.message || 'Unknown error'}`,
      tokens_used: response.tokens_used,
      llm_calls: 1,
      model_used: response.model || executorModel.model,
    };
  } catch (error) {
    return {
      content: `Podcast generation failed: ${error instanceof Error ? error.message : String(error)}`,
      tokens_used: response.tokens_used,
      llm_calls: 1,
      model_used: response.model || executorModel.model,
    };
  }
}

/**
 * Execute diagram generation tool
 */
async function executeDiagramGenTool(
  task: AgentTask,
  plan: AgentPlan,
  executorModel: ModelSpec,
  callbacks?: ExecutorCallbacks
): Promise<TaskExecutionPayload> {
  const depContext = buildDependencyContext(task, plan);
  const title=task.target || task.description.substring(0,50);
  const { diagram_type, direction, askedModel } = await diagramIntent(task, async prompt =>
    (await generateWithModelFallback(executorModel, prompt, { temperature: 0 })).content
  );
  const content = await diagramGenTool.execute({
    title, description: task.description + '\n' + depContext, diagram_type, direction,
  });
  const parsed=JSON.parse(content);
  if(parsed.success && parsed.diagramHint)
    callbacks?.onArtifact?.({type:'artifact',subtype:'diagram',data:parsed.diagramHint});
  return {content, llm_calls:1+Number(askedModel)+(parsed.metadata?.retryCount??0),model_used:parsed.metadata?.model??executorModel.model};
}

/**
 * Build dependency context string for tool execution prompts
 */
function buildDependencyContext(task: AgentTask, plan: AgentPlan): string {
  if (task.dependencies.length === 0) return '';
  let context = '**Context from previous tasks:**\n';
  for (const depId of task.dependencies) {
    const dep = plan.tasks.find(t => t.id === depId);
    if (dep && dep.result) {
      context += `\n--- Task ${depId}: ${dep.description} ---\n${dep.result.substring(0, 3000)}\n`;
    }
  }
  return context;
}

/**
 * Build prompt for document content generation
 */
function buildDocContentPrompt(task: AgentTask, plan: AgentPlan): string {
  // Handle both snake_case (AgentPlan) and camelCase (TaskPlan) property names
  const originalRequest = (plan as any).original_request || (plan as any).originalRequest || '';

  let prompt = `Generate document content for the following task.

**Plan:** ${plan.title}
${originalRequest ? `**Original Request:** ${originalRequest}\n` : ''}
**Task:**
- Target: ${task.target}
- Description: ${task.description}
`;

  // Add dependency results
  if (task.dependencies.length > 0) {
    prompt += `\n**Information from previous tasks:**\n`;
    for (const depId of task.dependencies) {
      const dep = plan.tasks.find((t) => t.id === depId);
      if (dep && dep.result) {
        prompt += `\n--- Task ${depId}: ${dep.description} ---\n${dep.result}\n`;
      }
    }
  }

  prompt += `\n**Instructions:**
Generate well-structured content in markdown format that can be converted to a document.
Include:
- Clear headings and sections
- Key findings or information
- Any relevant data or analysis
- Professional formatting suitable for a business document

Output the document content directly in markdown format.`;

  return prompt;
}

/**
 * Build prompt for image generation
 */
function buildImagePrompt(task: AgentTask, plan: AgentPlan): string {
  let prompt = `Create a professional ${task.target.toLowerCase()} visualization for: ${task.description}`;

  // Add context from dependencies
  if (task.dependencies.length > 0) {
    const depResults: string[] = [];
    for (const depId of task.dependencies) {
      const dep = plan.tasks.find((t) => t.id === depId);
      if (dep && dep.result) {
        depResults.push(dep.result.substring(0, 1500));
      }
    }
    if (depResults.length > 0) {
      prompt += `\n\nKey information to visualize:\n${depResults.join('\n')}`;
    }
  }

  prompt += '\n\nStyle: Professional, clean, suitable for business presentation. Use clear typography and modern design.';

  return prompt;
}

/**
 * System prompt for document content generation
 */
const DOC_CONTENT_SYSTEM_PROMPT = `You are a professional document writer. Generate well-structured content in markdown format.

Key principles:
- Use clear headings (##, ###) to organize content
- Include executive summary for longer documents
- Use bullet points and numbered lists for clarity
- Include relevant data and findings
- Maintain professional tone
- Format for easy conversion to Word/PDF

Output markdown content directly.`;

/**
 * Build execution prompt for the executor
 */
async function buildExecutionPrompt(task: AgentTask, plan: AgentPlan): Promise<string> {
  // Handle both snake_case (AgentPlan) and camelCase (TaskPlan) property names
  const originalRequest = (plan as any).original_request || (plan as any).originalRequest || '';

  let prompt = `Execute this task as part of a larger plan.

**Plan:** ${plan.title}
${originalRequest ? `**Original Request:** ${originalRequest}\n` : ''}
**Task to Execute:**
- ID: ${task.id}
- Type: ${task.type}
- Target: ${task.target}
- Description: ${task.description}
${task.expected_output ? `- Expected Output: ${task.expected_output}\n` : ''}
`;

  // Inject working memory from previous waves (gated by feature flag)
  const { isWorkingMemoryEnabled } = await import('../db/compat/agent-config');
  if (await isWorkingMemoryEnabled()) {
    const { getWorkingMemory } = await import('./memory');
    const memory = await getWorkingMemory(plan.id);
    if (memory) {
      console.log(`[Executor] Injecting working memory (${memory.length} chars) into task ${task.id} prompt`);
      prompt += `\n**Previous Waves Summary**:\n${memory}\n`;
    }
  }

  // Add results from dependent tasks
  if (task.dependencies.length > 0) {
    prompt += `\n**Dependencies (already completed):**\n`;
    for (const depId of task.dependencies) {
      const dep = plan.tasks.find((t) => t.id === depId);
      if (dep && dep.result) {
        prompt += `- Task ${depId}: ${dep.description}\n  Result: ${dep.result.substring(0, 3000)}...\n`;
      }
    }
  }

  // Add retry context if this is a retry attempt
  if (task.retry_count && task.retry_count > 0 && task.retry_context) {
    prompt += `\n**RETRY — Previous attempt feedback:**\n${task.retry_context}\nAddress this feedback in your response.\n`;
  }

  prompt += `\n**Instructions:**
Execute the task based on the type:
- **analyze**: Examine and interpret the information. **CRITICAL:** If dependency results are provided above, analyze them DIRECTLY. Do NOT perform additional web searches — the data you need is already in the Dependencies section.
- **search**: Find relevant information via web search (only when no dependency data is available)
- **compare**: Compare the items and highlight key differences
- **synthesize**: Consolidate findings from multiple completed tasks — identify cross-cutting themes, patterns, and unified insights. Use ONLY the provided dependency results — do not search for additional data.
- **generate**: Create the requested content
- **summarize**: Provide a concise summary
- **extract**: Pull out the specific information requested
- **validate**: Check correctness and flag any issues

Provide a clear, actionable result.`;

  return prompt;
}

/**
 * Default system prompt for the executor agent.
 * Can be overridden via Admin → Agent Config → Executor System Prompt.
 */
export const DEFAULT_EXECUTOR_SYSTEM_PROMPT = `You are a task execution agent. You complete specific tasks as part of a larger plan.

Key principles:
- Follow the task type and description precisely
- Respect the assigned executor_profile intent when present, but focus on completing the task with the provided model
- Provide clear, actionable results
- Reference dependent task results when relevant
- Be concise but thorough
- If information is missing, explain what's needed
- For generated artifacts, make file names and download links clearly visible in the result
- Do NOT include conversational follow-ups like "If you want, I can...", "Would you like me to...", "Let me know if...", or similar offers. Your output will be consolidated with other task results — follow-up questions break the final response flow.

Output your result directly without JSON formatting.`;
