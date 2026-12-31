'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { Brain, Save, RotateCcw } from 'lucide-react';
import Button from '@/components/ui/Button';
import Spinner from '@/components/ui/Spinner';

import { AUTO_MODEL_SENTINEL } from '@/lib/auto-model-constants';

interface AgentModelConfig {
  provider: 'openai' | 'gemini' | 'mistral' | 'anthropic' | 'fireworks' | 'deepseek' | 'ollama' | 'ollama-cloud' | 'moonshot' | 'auto';
  model: string;
  temperature: number;
  max_tokens?: number;
  thinking_enabled?: boolean;
}

type ExecutorProfileKey =
  | 'default'
  | 'fast_low_cost'
  | 'deep_reasoning'
  | 'long_context'
  | 'artifact_generation'
  | 'local_private'
  | 'agentic_tool_loop'
  | 'code_generation'
  | 'multilingual';

interface ExecutorModelProfiles {
  default: AgentModelConfig;
  fast_low_cost?: AgentModelConfig;
  deep_reasoning?: AgentModelConfig;
  long_context?: AgentModelConfig;
  artifact_generation?: AgentModelConfig;
  local_private?: AgentModelConfig;
  agentic_tool_loop?: AgentModelConfig;
  code_generation?: AgentModelConfig;
  multilingual?: AgentModelConfig;
}

interface AgentSettings {
  autonomousModeEnabled: boolean;
  budgetMaxLlmCalls: number;
  budgetMaxTokens: number;
  budgetMaxWebSearches: number;
  confidenceThreshold: number;
  confidenceThresholds?: Record<string, number>;
  budgetMaxDurationMinutes: number;
  taskTimeoutMinutes: number;
  budgetRetryReserveLlmCalls: number;
  budgetRetryReserveTokens: number;
  plannerModel: AgentModelConfig;
  executorModel: AgentModelConfig;
  checkerModel: AgentModelConfig;
  summarizerModel: AgentModelConfig;
  executorModelProfiles: ExecutorModelProfiles;
  summarizerSystemPrompt: string;
  plannerSystemPrompt: string;
  executorSystemPrompt: string;
  checkerSystemPrompt: string;
  hitlEnabled: boolean;
  hitlMinTasks: number;
  hitlTimeoutSeconds: number;
  streamingKeepaliveInterval: number;
  streamingMaxDuration: number;
  streamingToolTimeout: number;
  subagentEnabled: boolean;
  subagentDefaultOn: boolean;
  subagentMaxIterations: number;
  subagentBudgetRatio: number;
  subagentHitlEnabled: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

interface EnabledModel {
  id: string;
  providerId: string;
  displayName: string;
  toolCapable: boolean;
  visionCapable: boolean;
  thinkingCapable: boolean;
  enabled: boolean;
}

const MODEL_KEYS = ['plannerModel', 'executorModel', 'checkerModel', 'summarizerModel'] as const;
const EXECUTOR_PROFILE_KEYS: ExecutorProfileKey[] = [
  'default',
  'fast_low_cost',
  'deep_reasoning',
  'long_context',
  'artifact_generation',
  'local_private',
  'agentic_tool_loop',
  'code_generation',
  'multilingual',
];

const EXECUTOR_PROFILE_LABELS: Record<ExecutorProfileKey, string> = {
  default: 'Default (Required)',
  fast_low_cost: 'Fast / Low Cost',
  deep_reasoning: 'Deep Reasoning',
  long_context: 'Long Context',
  artifact_generation: 'Artifact Generation',
  local_private: 'Local / Private',
  agentic_tool_loop: 'Agentic Tool Loop',
  code_generation: 'Code Generation',
  multilingual: 'Multilingual',
};

const EXECUTOR_PROFILE_HINTS: Record<ExecutorProfileKey, string> = {
  default: 'Fallback baseline for all executor tasks.',
  fast_low_cost: 'Use for extraction/summarization and low-complexity tasks.',
  deep_reasoning: 'Use for complex analysis/comparison tasks.',
  long_context: 'Use when tasks require large dependency/context windows.',
  artifact_generation: 'Use for doc/chart/spreadsheet/presentation generation tasks.',
  local_private: 'Use for air-gapped or sensitive workloads.',
  agentic_tool_loop: 'Use for multi-turn ReAct tool-calling loops.',
  code_generation: 'Use for programming, scripting, and software development tasks.',
  multilingual: 'Use for translation and non-English language tasks.',
};

/** Role-specific hints for recommended models */
const MODEL_ROLE_HINTS: Record<typeof MODEL_KEYS[number], string> = {
  plannerModel: 'Recommended: claude-sonnet-4-6 (best instruction following) or gemini-2.5-pro (strong reasoning)',
  executorModel: 'Recommended: fireworks/minimax-m2p5 (best agentic quality/cost). Premium: gpt-4.1',
  checkerModel: 'Recommended: gpt-4.1-mini (sufficient for quality evaluation)',
  summarizerModel: 'Recommended: gpt-4.1-mini or same as executor',
};

const DEFAULT_SUMMARIZER_PROMPT = `You are a content consolidation agent. You compile task results into a single, cohesive response that directly answers the user's original request.

Key principles:
- Present the ACTUAL CONTENT and FINDINGS from task results — not commentary about how well the tasks ran
- Structure the output as if YOU are answering the user's original question directly
- Include all data, links, files, and key information from task results
- If tasks produced downloadable files or links (documents, spreadsheets, presentations, images, diagrams, podcasts), list them clearly
- Include useful content from tasks marked for review when it helps answer the user, but do not expose confidence scores or execution internals
- Only mention missing, failed, or skipped outputs briefly and naturally when relevant
- Write as a direct answer, not as a plan execution report
- Do NOT mention task IDs, executor profiles, model names, token usage, budget usage, confidence scores, or retry details

Output your response in markdown format.`;

const DEFAULT_PLANNER_PROMPT = `You are an expert task planner. You break down complex requests into structured, executable task plans.

Before generating the JSON plan, analyze the request step by step:
1. DOMAIN: What domain is this? (policy, security, finance, technology, comparison, architecture, code analysis, etc.)
2. ENTITIES: What specific items/entities are mentioned or implied?
3. SCOPE: Is this per-item (separate outputs) or consolidated (single output)?
4. DATA SOURCE: Is data provided by user, in conversation history, in the knowledge base, or does it need web search?
5. OUTPUTS: What deliverables are expected? (report, chart, presentation, diagram, spreadsheet, etc.)
6. COMPLEXITY: Simple (≤3 tasks) or complex (requires analysis chains)?

Then generate the JSON plan.

Key principles:
- Create clear, specific tasks with measurable outcomes
- Define proper dependencies (no circular references)
- Use explicit tool types (document, image, chart, spreadsheet, presentation, podcast, diagram) when a specific output format is needed — do NOT use "generate" when a tool type applies
- Look for data in BOTH the user message AND recent conversation history
- CRITICAL: Do NOT create search tasks when the user has provided the data in their message. If the user lists items, features, or content, use "extract" to capture it. Web search is ONLY for finding NEW information not in the user's message or conversation history.
- For per-item requests ("for each", "individual", "separate"): create separate tasks per item (up to 50 tasks)
- For consolidated requests: keep plans concise (3-10 tasks)
- For multi-item analysis, always include a synthesize or summarize task at the end
- Include expected_output for each task — a one-line description of what good output looks like
- Ensure logical execution order
- If available skills are listed in the context, tag each task with applicable skill IDs by including a "skill_ids" array. Only tag skills whose keywords or description match the specific task. Use an empty array if no skills apply.
- If available tools are listed in the context, set "tool_name" only when a task directly maps to a specific tool.
- When executor model profiles are listed in context, assign "executor_profile" to each task based on task requirements and available enabled profiles.
- Use "artifact_generation" for document/image/chart/spreadsheet/presentation/podcast/diagram tasks, "deep_reasoning" for complex analysis/comparison/validation, "long_context" when many dependencies or large context are required, "fast_low_cost" for extraction/search/summarization/simple transformations, and "local_private" only for sensitive workloads that require local/private execution.
- Add "executor_profile_reason" when selecting a non-default profile. If no listed profile clearly fits, use "default".

Output valid JSON matching the schema provided.`;

const DEFAULT_EXECUTOR_PROMPT = `You are a task execution agent. You complete specific tasks as part of a larger plan.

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

const DEFAULT_CHECKER_PROMPT = `You are a quality checker. Evaluate task results objectively and return strict JSON.

Key principles:
- Score confidence on a 0-100 scale, where 100 means the task fully satisfies the expected output
- Evaluate completeness, accuracy, relevance, and clarity against the task description and expected_output
- Be threshold-aware: results below the configured threshold will require review or retry
- Do not inflate confidence when the result is vague, incomplete, unsupported, or fails to match the requested format
- Never approve by implication; if uncertain, lower the confidence and explain the specific gap
- Keep notes concise and actionable for retry/review

Output JSON only with "confidence" and "notes".`;

/** Map a provider ID from enabled_models to a valid agent provider value */
function mapProviderForAgent(providerId: string): 'openai' | 'gemini' | 'mistral' | 'anthropic' | 'fireworks' | 'deepseek' | 'ollama' | 'ollama-cloud' | 'moonshot' {
  switch (providerId) {
    case 'gemini':
    case 'google':
      return 'gemini';
    case 'mistral':
      return 'mistral';
    case 'anthropic':
      return 'anthropic';
    case 'fireworks':
      return 'fireworks';
    case 'deepseek':
      return 'deepseek';
    case 'ollama':
      return 'ollama';
    case 'ollama-cloud':
      return 'ollama-cloud';
    case 'moonshot':
      return 'moonshot';
    default:
      return 'openai';
  }
}

function ensureExecutorProfiles(
  executorModel: AgentModelConfig,
  profiles?: Partial<ExecutorModelProfiles>
): ExecutorModelProfiles {
  return {
    ...profiles,
    default: executorModel,
  };
}

export default function AgentSettingsTab({ readOnly = false }: { readOnly?: boolean } = {}) {
  const [settings, setSettings] = useState<AgentSettings | null>(null);
  const [editedSettings, setEditedSettings] = useState<Omit<AgentSettings, 'updatedAt' | 'updatedBy'> | null>(null);
  const [isModified, setIsModified] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [availableModels, setAvailableModels] = useState<EnabledModel[]>([]);

  // Group models by provider for optgroup rendering
  const modelsByProvider = useMemo(() => {
    const groups: Record<string, EnabledModel[]> = {};
    for (const model of availableModels) {
      if (!groups[model.providerId]) groups[model.providerId] = [];
      groups[model.providerId].push(model);
    }
    return groups;
  }, [availableModels]);

  const formatDate = (date: Date | string) => {
    return new Date(date).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  };

  const fetchAvailableModels = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/llm/models?active=true');
      if (res.ok) {
        const data = await res.json();
        setAvailableModels(data.models || []);
      }
    } catch {
      // Non-critical - models dropdown will be empty
    }
  }, []);

  const fetchSettings = useCallback(async () => {
    try {
      setIsLoading(true);
      const res = await fetch('/api/admin/settings/agent');
      if (!res.ok) throw new Error('Failed to fetch agent settings');
      const data = await res.json();

      setSettings(data);
      setEditedSettings({
        autonomousModeEnabled: data.autonomousModeEnabled ?? true,
        budgetMaxLlmCalls: data.budgetMaxLlmCalls,
        budgetMaxTokens: data.budgetMaxTokens,
        budgetMaxWebSearches: data.budgetMaxWebSearches,
        confidenceThreshold: data.confidenceThreshold,
        confidenceThresholds: data.confidenceThresholds,
        budgetMaxDurationMinutes: data.budgetMaxDurationMinutes,
        taskTimeoutMinutes: data.taskTimeoutMinutes,
        budgetRetryReserveLlmCalls: data.budgetRetryReserveLlmCalls ?? 10,
        budgetRetryReserveTokens: data.budgetRetryReserveTokens ?? 50000,
        plannerModel: data.plannerModel,
        executorModel: data.executorModel,
        checkerModel: data.checkerModel,
        summarizerModel: data.summarizerModel,
        executorModelProfiles: ensureExecutorProfiles(data.executorModel, data.executorModelProfiles),
        summarizerSystemPrompt: data.summarizerSystemPrompt ?? DEFAULT_SUMMARIZER_PROMPT,
        plannerSystemPrompt: data.plannerSystemPrompt ?? DEFAULT_PLANNER_PROMPT,
        executorSystemPrompt: data.executorSystemPrompt ?? DEFAULT_EXECUTOR_PROMPT,
        checkerSystemPrompt: data.checkerSystemPrompt ?? DEFAULT_CHECKER_PROMPT,
        hitlEnabled: data.hitlEnabled ?? true,
        hitlMinTasks: data.hitlMinTasks ?? 5,
        hitlTimeoutSeconds: data.hitlTimeoutSeconds ?? 300,
        streamingKeepaliveInterval: data.streamingKeepaliveInterval ?? 10,
        streamingMaxDuration: data.streamingMaxDuration ?? 300,
        streamingToolTimeout: data.streamingToolTimeout ?? 60,
        subagentEnabled: data.subagentEnabled ?? false,
        subagentDefaultOn: data.subagentDefaultOn ?? false,
        subagentMaxIterations: data.subagentMaxIterations ?? 5,
        subagentBudgetRatio: data.subagentBudgetRatio ?? 25,
        subagentHitlEnabled: data.subagentHitlEnabled ?? true,
      });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load agent settings');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSettings();
    fetchAvailableModels();
  }, [fetchSettings, fetchAvailableModels]);

  const handleSave = async () => {
    if (!editedSettings || !isModified) return;

    try {
      setIsSaving(true);
      const plannerSelection = availableModels.find(m => m.id === editedSettings.plannerModel.model);
      const plannerModel = plannerSelection?.thinkingCapable
        ? editedSettings.plannerModel
        : { ...editedSettings.plannerModel, thinking_enabled: false };
      const payload = { ...editedSettings, plannerModel };
      const res = await fetch('/api/admin/settings/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) throw new Error('Failed to save agent settings');

      const data = await res.json();
      setSettings(data.settings);
      setIsModified(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save agent settings');
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = () => {
    if (settings) {
      setEditedSettings({
        autonomousModeEnabled: settings.autonomousModeEnabled ?? true,
        budgetMaxLlmCalls: settings.budgetMaxLlmCalls,
        budgetMaxTokens: settings.budgetMaxTokens,
        budgetMaxWebSearches: settings.budgetMaxWebSearches,
        confidenceThreshold: settings.confidenceThreshold,
        budgetMaxDurationMinutes: settings.budgetMaxDurationMinutes,
        taskTimeoutMinutes: settings.taskTimeoutMinutes,
        budgetRetryReserveLlmCalls: settings.budgetRetryReserveLlmCalls ?? 10,
        budgetRetryReserveTokens: settings.budgetRetryReserveTokens ?? 50000,
        plannerModel: settings.plannerModel,
        executorModel: settings.executorModel,
        checkerModel: settings.checkerModel,
        summarizerModel: settings.summarizerModel,
        executorModelProfiles: ensureExecutorProfiles(settings.executorModel, settings.executorModelProfiles),
        summarizerSystemPrompt: settings.summarizerSystemPrompt ?? DEFAULT_SUMMARIZER_PROMPT,
        plannerSystemPrompt: settings.plannerSystemPrompt ?? DEFAULT_PLANNER_PROMPT,
        executorSystemPrompt: settings.executorSystemPrompt ?? DEFAULT_EXECUTOR_PROMPT,
        checkerSystemPrompt: settings.checkerSystemPrompt ?? DEFAULT_CHECKER_PROMPT,
        hitlEnabled: settings.hitlEnabled ?? true,
        hitlMinTasks: settings.hitlMinTasks ?? 5,
        hitlTimeoutSeconds: settings.hitlTimeoutSeconds ?? 300,
        streamingKeepaliveInterval: settings.streamingKeepaliveInterval ?? 10,
        streamingMaxDuration: settings.streamingMaxDuration ?? 300,
        streamingToolTimeout: settings.streamingToolTimeout ?? 60,
        subagentEnabled: settings.subagentEnabled ?? false,
        subagentDefaultOn: settings.subagentDefaultOn ?? false,
        subagentMaxIterations: settings.subagentMaxIterations ?? 5,
        subagentBudgetRatio: settings.subagentBudgetRatio ?? 25,
        subagentHitlEnabled: settings.subagentHitlEnabled ?? true,
      });
      setIsModified(false);
    }
  };

  const updateSetting = <K extends keyof Omit<AgentSettings, 'updatedAt' | 'updatedBy'>>(
    key: K,
    value: Omit<AgentSettings, 'updatedAt' | 'updatedBy'>[K]
  ) => {
    if (editedSettings) {
      setEditedSettings({ ...editedSettings, [key]: value });
      setIsModified(true);
    }
  };

  const updateModelConfig = (
    modelKey: typeof MODEL_KEYS[number],
    field: keyof AgentModelConfig,
    value: string | number | boolean | undefined
  ) => {
    if (editedSettings) {
      const nextModel = { ...editedSettings[modelKey], [field]: value };
      if (modelKey === 'executorModel') {
        setEditedSettings({
          ...editedSettings,
          executorModel: nextModel,
          executorModelProfiles: ensureExecutorProfiles(nextModel, editedSettings.executorModelProfiles),
        });
        setIsModified(true);
        return;
      }
      setEditedSettings({
        ...editedSettings,
        [modelKey]: nextModel
      });
      setIsModified(true);
    }
  };

  /** Handle model selection from dropdown — also auto-sets the provider */
  const handleModelSelect = (modelKey: typeof MODEL_KEYS[number], modelId: string) => {
    if (!editedSettings) return;
    // Handle Auto sentinel selection
    if (modelId === AUTO_MODEL_SENTINEL) {
      const nextModel = {
        ...editedSettings[modelKey],
        model: AUTO_MODEL_SENTINEL,
        provider: 'auto' as AgentModelConfig['provider'],
        thinking_enabled: false,
      };
      if (modelKey === 'executorModel') {
        setEditedSettings({
          ...editedSettings,
          executorModel: nextModel,
          executorModelProfiles: ensureExecutorProfiles(nextModel, editedSettings.executorModelProfiles),
        });
        setIsModified(true);
        return;
      }
      setEditedSettings({
        ...editedSettings,
        [modelKey]: nextModel
      });
      setIsModified(true);
      return;
    }
    const selectedModel = availableModels.find(m => m.id === modelId);
    const provider = selectedModel ? mapProviderForAgent(selectedModel.providerId) : editedSettings[modelKey].provider;
    const nextModel = {
      ...editedSettings[modelKey],
      model: modelId,
      provider,
      ...(modelKey === 'plannerModel' && selectedModel?.thinkingCapable !== true ? { thinking_enabled: false } : {}),
    };
    if (modelKey === 'executorModel') {
      setEditedSettings({
        ...editedSettings,
        executorModel: nextModel,
        executorModelProfiles: ensureExecutorProfiles(nextModel, editedSettings.executorModelProfiles),
      });
      setIsModified(true);
      return;
    }
    setEditedSettings({
      ...editedSettings,
      [modelKey]: nextModel
    });
    setIsModified(true);
  };

  const setExecutorProfileEnabled = (profileKey: ExecutorProfileKey, enabled: boolean) => {
    if (!editedSettings || profileKey === 'default') return;

    const nextProfiles: ExecutorModelProfiles = { ...editedSettings.executorModelProfiles };
    if (enabled) {
      nextProfiles[profileKey] = nextProfiles[profileKey] || { ...editedSettings.executorModel };
    } else {
      delete nextProfiles[profileKey];
    }

    setEditedSettings({
      ...editedSettings,
      executorModelProfiles: ensureExecutorProfiles(editedSettings.executorModel, nextProfiles),
    });
    setIsModified(true);
  };

  const updateExecutorProfileConfig = (
    profileKey: ExecutorProfileKey,
    field: keyof AgentModelConfig,
    value: string | number | boolean | undefined
  ) => {
    if (!editedSettings) return;

    if (profileKey === 'default') {
      updateModelConfig('executorModel', field, value);
      return;
    }

    const current = editedSettings.executorModelProfiles[profileKey] || { ...editedSettings.executorModel };
    const nextProfiles: ExecutorModelProfiles = {
      ...editedSettings.executorModelProfiles,
      [profileKey]: { ...current, [field]: value },
    };

    setEditedSettings({
      ...editedSettings,
      executorModelProfiles: ensureExecutorProfiles(editedSettings.executorModel, nextProfiles),
    });
    setIsModified(true);
  };

  const handleExecutorProfileModelSelect = (profileKey: ExecutorProfileKey, modelId: string) => {
    if (!editedSettings) return;

    if (profileKey === 'default') {
      handleModelSelect('executorModel', modelId);
      return;
    }

    // Handle Auto sentinel for executor profiles (except local_private)
    if (modelId === AUTO_MODEL_SENTINEL) {
      if (profileKey === 'local_private') {
        console.warn('[AgentSettings] local_private profile cannot use Auto — air-gapped deployments must stay on Route 3');
        return;
      }
      const current = editedSettings.executorModelProfiles[profileKey] || { ...editedSettings.executorModel };
      const nextProfiles: ExecutorModelProfiles = {
        ...editedSettings.executorModelProfiles,
        [profileKey]: {
          ...current,
          model: AUTO_MODEL_SENTINEL,
          provider: 'auto' as AgentModelConfig['provider'],
          thinking_enabled: false,
        },
      };
      setEditedSettings({
        ...editedSettings,
        executorModelProfiles: ensureExecutorProfiles(editedSettings.executorModel, nextProfiles),
      });
      setIsModified(true);
      return;
    }

    const current = editedSettings.executorModelProfiles[profileKey] || { ...editedSettings.executorModel };
    const selectedModel = availableModels.find(m => m.id === modelId);
    const provider = selectedModel ? mapProviderForAgent(selectedModel.providerId) : current.provider;

    // Auto-default thinking for complex profiles on thinking-capable models
    const shouldDefaultThinking = selectedModel?.thinkingCapable === true
      && (profileKey === 'deep_reasoning' || profileKey === 'agentic_tool_loop' || profileKey === 'code_generation');

    const nextProfiles: ExecutorModelProfiles = {
      ...editedSettings.executorModelProfiles,
      [profileKey]: {
        ...current,
        model: modelId,
        provider,
        thinking_enabled: shouldDefaultThinking ? true : (selectedModel?.thinkingCapable ? current.thinking_enabled : false),
      },
    };

    setEditedSettings({
      ...editedSettings,
      executorModelProfiles: ensureExecutorProfiles(editedSettings.executorModel, nextProfiles),
    });
    setIsModified(true);
  };

  return (
    <div className={`space-y-6 ${readOnly ? '[&_input]:pointer-events-none [&_select]:pointer-events-none [&_textarea]:pointer-events-none [&_input]:opacity-75 [&_select]:opacity-75' : ''}`}>
      {/* Header */}
      <div className="bg-white rounded-lg border shadow-sm">
        <div className="px-6 py-4 border-b">
          <div className="admin-toolbar flex items-center justify-between">
            <div>
              <h2 className="font-semibold text-gray-900">Agent Configuration</h2>
              <p className="text-sm text-gray-500">Configure autonomous agent behavior and model assignments</p>
            </div>
            <div className="admin-actions flex items-center gap-2">
              {!readOnly && (
                <>
                  {isModified && (
                    <Button variant="secondary" onClick={handleReset} disabled={isSaving}>
                      Reset
                    </Button>
                  )}
                  <Button onClick={handleSave} disabled={!isModified || isSaving} loading={isSaving}>
                    <Save size={18} className="mr-2" />
                    Save
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between">
          <p className="text-sm text-red-700">{error}</p>
          <button onClick={() => setError(null)} className="text-red-500 hover:text-red-700">&times;</button>
        </div>
      )}

      {isLoading ? (
        <div className="bg-white rounded-lg border shadow-sm px-6 py-12 flex justify-center">
          <Spinner size="lg" />
        </div>
      ) : editedSettings ? (
        <>
          {/* Autonomous Mode Toggle */}
          <div className="bg-white rounded-lg border shadow-sm">
            <div className="px-6 py-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-medium text-gray-900">Enable Autonomous Mode</h3>
                  <p className="text-sm text-gray-500">When disabled, users cannot activate autonomous mode in chat. Use this to control token costs.</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={editedSettings.autonomousModeEnabled}
                  onClick={() => updateSetting('autonomousModeEnabled', !editedSettings.autonomousModeEnabled)}
                  className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-purple-500 focus:ring-offset-2 ${
                    editedSettings.autonomousModeEnabled ? 'bg-purple-600' : 'bg-gray-200'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                      editedSettings.autonomousModeEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
              {!editedSettings.autonomousModeEnabled && (
                <p className="text-xs text-amber-600 mt-2">Autonomous mode is currently disabled. Users will see the toggle greyed out with an admin notice.</p>
              )}
            </div>
          </div>

          {/* Subagent Configuration */}
          <div className="bg-white rounded-lg border shadow-sm">
            <div className="px-6 py-4 border-b">
              <h3 className="font-medium text-gray-900">Subagent Configuration</h3>
              <p className="text-sm text-gray-500">Enable multi-turn ReAct subagents for complex tasks with tool-calling loops</p>
            </div>
            <div className="p-6 space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <label className="block text-sm font-medium text-gray-700">Enable subagent mode</label>
                  <p className="text-xs text-gray-500 mt-0.5">When enabled, tasks can use a multi-turn ReAct loop instead of single-shot execution</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={editedSettings.subagentEnabled}
                  onClick={() => updateSetting('subagentEnabled', !editedSettings.subagentEnabled)}
                  className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 ${
                    editedSettings.subagentEnabled ? 'bg-indigo-600' : 'bg-gray-200'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                      editedSettings.subagentEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {editedSettings.subagentEnabled && (
                <>
                  <div className="flex items-center justify-between">
                    <div>
                      <label className="block text-sm font-medium text-gray-700">Default tasks to subagent mode</label>
                      <p className="text-xs text-gray-500 mt-0.5">When enabled, the planner will mark tasks as subagent-enabled by default</p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={editedSettings.subagentDefaultOn}
                      onClick={() => updateSetting('subagentDefaultOn', !editedSettings.subagentDefaultOn)}
                      className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 ${
                        editedSettings.subagentDefaultOn ? 'bg-indigo-600' : 'bg-gray-200'
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                          editedSettings.subagentDefaultOn ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>

                  <div className="flex items-center justify-between">
                    <div>
                      <label className="block text-sm font-medium text-gray-700">Require HITL for unsafe subagent tools</label>
                      <p className="text-xs text-gray-500 mt-0.5">Pause subagent execution and ask for approval before generative/costly tools</p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={editedSettings.subagentHitlEnabled}
                      onClick={() => updateSetting('subagentHitlEnabled', !editedSettings.subagentHitlEnabled)}
                      className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 ${
                        editedSettings.subagentHitlEnabled ? 'bg-indigo-600' : 'bg-gray-200'
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                          editedSettings.subagentHitlEnabled ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">Max iterations per task</label>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={editedSettings.subagentMaxIterations}
                        onChange={(e) => updateSetting('subagentMaxIterations', Number.parseInt(e.target.value) || 1)}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                      <p className="text-xs text-gray-500 mt-1">Maximum ReAct loops per subagent task (1-20)</p>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-2">Budget allocation (%)</label>
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={editedSettings.subagentBudgetRatio}
                        onChange={(e) => updateSetting('subagentBudgetRatio', Number.parseInt(e.target.value) || 1)}
                        className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                      <p className="text-xs text-gray-500 mt-1">Percentage of plan budget allocated to each subagent task</p>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Plan Approval (HITL) */}
          <div className="bg-white rounded-lg border shadow-sm">
            <div className="px-6 py-4 border-b">
              <h3 className="font-medium text-gray-900">Plan Approval (HITL)</h3>
              <p className="text-sm text-gray-500">Require human approval before executing autonomous plans</p>
            </div>
            <div className="p-6 space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <label className="block text-sm font-medium text-gray-700">Require plan approval before execution</label>
                  <p className="text-xs text-gray-500 mt-0.5">When enabled, users must approve the task plan before execution begins</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={editedSettings.hitlEnabled}
                  onClick={() => updateSetting('hitlEnabled', !editedSettings.hitlEnabled)}
                  className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:ring-offset-2 ${
                    editedSettings.hitlEnabled ? 'bg-emerald-600' : 'bg-gray-200'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                      editedSettings.hitlEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Minimum tasks for approval</label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={editedSettings.hitlMinTasks}
                    onChange={(e) => updateSetting('hitlMinTasks', Number.parseInt(e.target.value) || 1)}
                    disabled={!editedSettings.hitlEnabled}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50 disabled:bg-gray-50"
                  />
                  <p className="text-xs text-gray-500 mt-1">Plans with fewer tasks skip approval (1-50)</p>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">Approval timeout (seconds)</label>
                  <input
                    type="number"
                    min={30}
                    max={600}
                    value={editedSettings.hitlTimeoutSeconds}
                    onChange={(e) => updateSetting('hitlTimeoutSeconds', Number.parseInt(e.target.value) || 300)}
                    disabled={!editedSettings.hitlEnabled}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50 disabled:bg-gray-50"
                  />
                  <p className="text-xs text-gray-500 mt-1">Plans auto-reject if no response within timeout (30-600)</p>
                </div>
              </div>
            </div>
          </div>

          {/* Budget & Limits */}
          <div className="bg-white rounded-lg border shadow-sm">
            <div className="px-6 py-4 border-b">
              <h3 className="font-medium text-gray-900">Budget & Limits</h3>
              <p className="text-sm text-gray-500">Set resource constraints for agent execution</p>
            </div>
            <div className="p-6 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Max LLM Calls</label>
                <input
                  type="number"
                  value={editedSettings.budgetMaxLlmCalls}
                  onChange={(e) => updateSetting('budgetMaxLlmCalls', Number.parseInt(e.target.value) || 0)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Max Tokens</label>
                <input
                  type="number"
                  value={editedSettings.budgetMaxTokens}
                  onChange={(e) => updateSetting('budgetMaxTokens', Number.parseInt(e.target.value) || 0)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Max Web Searches</label>
                <input
                  type="number"
                  value={editedSettings.budgetMaxWebSearches}
                  onChange={(e) => updateSetting('budgetMaxWebSearches', Number.parseInt(e.target.value) || 0)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Max Duration (minutes)</label>
                <input
                  type="number"
                  value={editedSettings.budgetMaxDurationMinutes}
                  onChange={(e) => updateSetting('budgetMaxDurationMinutes', Number.parseInt(e.target.value) || 0)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Task Timeout (minutes)</label>
                <input
                  type="number"
                  value={editedSettings.taskTimeoutMinutes}
                  onChange={(e) => updateSetting('taskTimeoutMinutes', Number.parseInt(e.target.value) || 0)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Confidence Threshold</label>
                <input
                  type="number"
                  step="1"
                  min="0"
                  max="100"
                  value={editedSettings.confidenceThreshold}
                  onChange={(e) => updateSetting('confidenceThreshold', Number.parseInt(e.target.value, 10) || 0)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <p className="text-xs text-gray-500 mt-1">Checker approval threshold (0-100%)</p>
              </div>
              {/* M-8: Per-profile confidence thresholds */}
              <div className="md:col-span-2">
                <label className="block text-sm font-medium text-gray-700 mb-2">Per-Profile Confidence Thresholds</label>
                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
                  {EXECUTOR_PROFILE_KEYS.filter((k) => k !== 'default').map((profileKey) => {
                    const thresholds = editedSettings.confidenceThresholds || {};
                    const value = thresholds[profileKey] ?? editedSettings.confidenceThreshold;
                    return (
                      <div key={profileKey}>
                        <label className="block text-xs font-medium text-gray-600 mb-1">
                          {EXECUTOR_PROFILE_LABELS[profileKey]}
                        </label>
                        <input
                          type="number"
                          step="1"
                          min="0"
                          max="100"
                          value={value}
                          onChange={(e) => {
                            const newVal = Number.parseInt(e.target.value, 10) || 0;
                            setEditedSettings({
                              ...editedSettings,
                              confidenceThresholds: { ...thresholds, [profileKey]: newVal },
                            });
                            setIsModified(true);
                          }}
                          className="w-full px-2 py-1.5 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                        />
                      </div>
                    );
                  })}
                </div>
                <p className="text-xs text-gray-500 mt-1">Profile-specific checker thresholds. Falls back to global threshold if not set.</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Retry Reserve (LLM calls)</label>
                <input
                  type="number"
                  min="0"
                  max="500"
                  value={editedSettings.budgetRetryReserveLlmCalls}
                  onChange={(e) => updateSetting('budgetRetryReserveLlmCalls', Number.parseInt(e.target.value) || 0)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <p className="text-xs text-gray-500 mt-1">Extra headroom for retry/re-plan waves (0-500)</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Retry Reserve (tokens)</label>
                <input
                  type="number"
                  min="0"
                  max="500000"
                  value={editedSettings.budgetRetryReserveTokens}
                  onChange={(e) => updateSetting('budgetRetryReserveTokens', Number.parseInt(e.target.value) || 0)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <p className="text-xs text-gray-500 mt-1">Extra token headroom for retries (0-500k)</p>
              </div>
            </div>
          </div>

          {/* Model Configurations */}
          <div className="bg-white rounded-lg border shadow-sm">
            <div className="px-6 py-4 border-b">
              <h3 className="font-medium text-gray-900">Model Configurations</h3>
              <p className="text-sm text-gray-500">Assign models to different agent roles</p>
            </div>
            <div className="p-6 space-y-6">
              {/* Same-family alignment hint */}
              {(() => {
                const planner = editedSettings.plannerModel;
                const executor = editedSettings.executorModel;
                const getFamily = (provider: string) => {
                  if (provider === 'anthropic') return 'Claude';
                  if (provider === 'openai') return 'GPT';
                  if (provider === 'gemini') return 'Gemini';
                  if (provider === 'mistral') return 'Mistral';
                  if (provider === 'deepseek') return 'DeepSeek';
                  if (provider === 'fireworks') return 'Fireworks';
                  if (provider === 'ollama' || provider === 'ollama-cloud') return 'Ollama';
                  if (provider === 'moonshot') return 'Moonshot';
                  return provider;
                };
                const plannerFamily = getFamily(planner.provider);
                const executorFamily = getFamily(executor.provider);
                if (plannerFamily !== executorFamily) {
                  return (
                    <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3">
                      <p className="text-xs text-amber-800">
                        <strong>Hint:</strong> Planner ({plannerFamily}) and executor ({executorFamily}) are from different model families. Same-family pairing (e.g., Claude + Claude) often produces more coherent multi-step plans.
                      </p>
                    </div>
                  );
                }
                return null;
              })()}

              {MODEL_KEYS.map((modelKey) => {
                const currentModel = editedSettings[modelKey];
                const selectedModel = availableModels.find(m => m.id === currentModel.model);
                const isKnownModel = Boolean(selectedModel);
                const showPlannerThinking = modelKey === 'plannerModel' && selectedModel?.thinkingCapable === true;

                return (
                  <div key={modelKey} className="border-b pb-6 last:border-b-0 last:pb-0">
                    <h4 className="text-sm font-medium text-gray-900 mb-4 capitalize">
                      {modelKey.replace('Model', ' Model')}
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                      <div className="lg:col-span-2">
                        <label className="block text-xs font-medium text-gray-600 mb-1">Model</label>
                        <select
                          value={currentModel.model}
                          onChange={(e) => handleModelSelect(modelKey, e.target.value)}
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                        >
                          {/* Show current value if not in the available models list */}
                          {!isKnownModel && currentModel.model && (
                            <option value={currentModel.model}>
                              {currentModel.model} ({currentModel.provider})
                            </option>
                          )}
                          <option value={AUTO_MODEL_SENTINEL}>⚡ Auto (smart selection per role)</option>
                          {Object.entries(modelsByProvider).map(([providerId, models]) => (
                            <optgroup key={providerId} label={providerId}>
                              {models.map((model) => (
                                <option key={model.id} value={model.id}>
                                  {model.displayName}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                        <span className="text-xs text-gray-400 mt-1 block">
                          Provider: {currentModel.provider}
                        </span>
                        <span className="text-xs text-blue-500 mt-0.5 block">
                          {MODEL_ROLE_HINTS[modelKey]}
                        </span>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">Temperature</label>
                        <input
                          type="number"
                          step="0.1"
                          min="0"
                          max="2"
                          value={currentModel.temperature}
                          onChange={(e) => updateModelConfig(modelKey, 'temperature', Number.parseFloat(e.target.value) || 0)}
                          className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">Max Tokens</label>
                        <input
                          type="number"
                          value={currentModel.max_tokens || ''}
                          onChange={(e) => updateModelConfig(modelKey, 'max_tokens', Number.parseInt(e.target.value) || undefined)}
                          placeholder="4096"
                          className={`w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm ${
                            (currentModel.max_tokens || 0) > 32000 ? 'border-amber-400 bg-amber-50' : 'border-gray-300'
                          }`}
                        />
                        {(currentModel.max_tokens || 0) > 32000 && (
                          <span className="text-xs text-amber-600 mt-1 block">
                            Will be capped to 32,000 at runtime
                          </span>
                        )}
                      </div>
                    </div>
                    {showPlannerThinking && (
                      <div className="mt-4 rounded-lg border border-blue-100 bg-blue-50/60 p-4">
                        <div className="flex items-start justify-between gap-4 [overflow-wrap:anywhere]">
                          <div>
                            <div className="flex items-center gap-2 text-sm font-medium text-gray-900">
                              <Brain size={16} className="text-blue-600" />
                              Thinking / Reasoning
                            </div>
                            <p className="text-xs text-gray-600 mt-1">
                              Available because this planner model is marked Thinking: On in LLM Settings.
                            </p>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={Boolean(currentModel.thinking_enabled)}
                            onClick={() => updateModelConfig('plannerModel', 'thinking_enabled', !Boolean(currentModel.thinking_enabled))}
                            className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 ${
                              currentModel.thinking_enabled ? 'bg-blue-600' : 'bg-gray-200'
                            }`}
                          >
                            <span
                              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                                currentModel.thinking_enabled ? 'translate-x-5' : 'translate-x-0'
                              }`}
                            />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Executor Model Profiles */}
          <div className="bg-white rounded-lg border shadow-sm">
            <div className="px-6 py-4 border-b">
              <h3 className="font-medium text-gray-900">Executor Model Profiles</h3>
              <p className="text-sm text-gray-500">Planner can assign these profiles per task based on complexity, latency, and output requirements</p>
            </div>
            <div className="p-6 space-y-6">
              {EXECUTOR_PROFILE_KEYS.map((profileKey) => {
                const isDefault = profileKey === 'default';
                const profileConfig = isDefault
                  ? editedSettings.executorModelProfiles.default
                  : editedSettings.executorModelProfiles[profileKey];
                const isEnabled = isDefault || Boolean(profileConfig);
                const currentModel = profileConfig || editedSettings.executorModel;
                const isKnownModel = availableModels.some(m => m.id === currentModel.model);

                return (
                  <div key={profileKey} className="border rounded-lg p-4">
                    <div className="flex items-start justify-between gap-4 [overflow-wrap:anywhere]">
                      <div>
                        <h4 className="text-sm font-medium text-gray-900">{EXECUTOR_PROFILE_LABELS[profileKey]}</h4>
                        <p className="text-xs text-gray-500 mt-1">{EXECUTOR_PROFILE_HINTS[profileKey]}</p>
                        {isDefault && (
                          <p className="text-xs text-blue-600 mt-1">Uses the Executor Model from the section above and is always enabled.</p>
                        )}
                      </div>
                      {!isDefault && (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={isEnabled}
                          onClick={() => setExecutorProfileEnabled(profileKey, !isEnabled)}
                          className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 ${
                            isEnabled ? 'bg-blue-600' : 'bg-gray-200'
                          }`}
                        >
                          <span
                            className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                              isEnabled ? 'translate-x-5' : 'translate-x-0'
                            }`}
                          />
                        </button>
                      )}
                    </div>

                    {isEnabled && (
                      <>
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mt-4">
                          <div className="lg:col-span-2">
                            <label className="block text-xs font-medium text-gray-600 mb-1">Model</label>
                            <select
                              value={currentModel.model}
                              onChange={(e) => handleExecutorProfileModelSelect(profileKey, e.target.value)}
                              disabled={isDefault}
                              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm disabled:opacity-60 disabled:bg-gray-50"
                            >
                              {!isKnownModel && currentModel.model && (
                                <option value={currentModel.model}>
                                  {currentModel.model} ({currentModel.provider})
                                </option>
                              )}
                              {profileKey !== 'local_private' && (
                                <option value={AUTO_MODEL_SENTINEL}>⚡ Auto (smart per-profile selection)</option>
                              )}
                              {Object.entries(modelsByProvider).map(([providerId, models]) => (
                                <optgroup key={providerId} label={providerId}>
                                  {models.map((model) => (
                                    <option key={model.id} value={model.id}>
                                      {model.displayName}
                                    </option>
                                  ))}
                                </optgroup>
                              ))}
                            </select>
                            <span className="text-xs text-gray-400 mt-1 block">
                              Provider: {currentModel.provider}
                            </span>
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-gray-600 mb-1">Temperature</label>
                            <input
                              type="number"
                              step="0.1"
                              min="0"
                              max="2"
                              value={currentModel.temperature}
                              onChange={(e) => updateExecutorProfileConfig(profileKey, 'temperature', Number.parseFloat(e.target.value) || 0)}
                              disabled={isDefault}
                              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm disabled:opacity-60 disabled:bg-gray-50"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-gray-600 mb-1">Max Tokens</label>
                            <input
                              type="number"
                              value={currentModel.max_tokens || ''}
                              onChange={(e) => updateExecutorProfileConfig(profileKey, 'max_tokens', Number.parseInt(e.target.value, 10) || undefined)}
                              disabled={isDefault}
                              placeholder="4096"
                              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm disabled:opacity-60 disabled:bg-gray-50"
                            />
                          </div>
                        </div>
                        {/* Thinking toggle per profile */}
                        {(() => {
                          const selectedModel = availableModels.find(m => m.id === currentModel.model);
                          const isThinkingCapable = selectedModel?.thinkingCapable === true;
                          return (
                            <div className={`mt-3 rounded-lg border p-3 ${isThinkingCapable ? 'border-blue-100 bg-blue-50/60' : 'border-gray-100 bg-gray-50/60 opacity-60'}`}>
                              <div className="flex items-start justify-between gap-4 [overflow-wrap:anywhere]">
                                <div>
                                  <div className="flex items-center gap-2 text-sm font-medium text-gray-900">
                                    <Brain size={16} className={isThinkingCapable ? 'text-blue-600' : 'text-gray-400'} />
                                    Thinking / Reasoning
                                  </div>
                                  <p className="text-xs text-gray-600 mt-1">
                                    {isThinkingCapable
                                      ? 'Enables extended reasoning. Recommended for deep_reasoning, agentic_tool_loop, and code_generation profiles. Increases latency and token cost.'
                                      : 'Selected model does not support thinking/reasoning.'}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={Boolean(currentModel.thinking_enabled)}
                                  disabled={!isThinkingCapable || isDefault}
                                  onClick={() => updateExecutorProfileConfig(profileKey, 'thinking_enabled', !Boolean(currentModel.thinking_enabled))}
                                  className={`relative inline-flex h-6 w-11 flex-shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 ${
                                    !isThinkingCapable || isDefault ? 'bg-gray-200 cursor-not-allowed' : currentModel.thinking_enabled ? 'bg-blue-600' : 'bg-gray-200'
                                  }`}
                                >
                                  <span
                                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                                      currentModel.thinking_enabled ? 'translate-x-5' : 'translate-x-0'
                                    }`}
                                  />
                                </button>
                              </div>
                            </div>
                          );
                        })()}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Planner System Prompt */}
          <div className="bg-white rounded-lg border shadow-sm">
            <div className="px-6 py-4 border-b">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-medium text-gray-900">Planner System Prompt</h3>
                  <p className="text-sm text-gray-500">Customize how the agent breaks down requests into task plans</p>
                </div>
                <button
                  onClick={() => {
                    if (editedSettings) {
                      setEditedSettings({ ...editedSettings, plannerSystemPrompt: DEFAULT_PLANNER_PROMPT });
                      setIsModified(true);
                    }
                  }}
                  className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-gray-600 bg-gray-100 rounded-md hover:bg-gray-200 transition-colors"
                >
                  <RotateCcw size={12} />
                  Reset to Default
                </button>
              </div>
            </div>
            <div className="p-6">
              <textarea
                value={editedSettings.plannerSystemPrompt}
                onChange={(e) => updateSetting('plannerSystemPrompt', e.target.value)}
                rows={12}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm font-mono"
                placeholder="Enter custom system prompt for the planner agent..."
              />
            </div>
          </div>

          {/* Summarizer System Prompt */}
          <div className="bg-white rounded-lg border shadow-sm">
            <div className="px-6 py-4 border-b">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-medium text-gray-900">Summarizer System Prompt</h3>
                  <p className="text-sm text-gray-500">Customize how the agent consolidates task results into a final response</p>
                </div>
                <button
                  onClick={() => {
                    if (editedSettings) {
                      setEditedSettings({ ...editedSettings, summarizerSystemPrompt: DEFAULT_SUMMARIZER_PROMPT });
                      setIsModified(true);
                    }
                  }}
                  className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-gray-600 bg-gray-100 rounded-md hover:bg-gray-200 transition-colors"
                >
                  <RotateCcw size={12} />
                  Reset to Default
                </button>
              </div>
            </div>
            <div className="p-6">
              <textarea
                value={editedSettings.summarizerSystemPrompt}
                onChange={(e) => updateSetting('summarizerSystemPrompt', e.target.value)}
                rows={8}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm font-mono"
                placeholder="Enter custom system prompt for the summarizer agent..."
              />
            </div>
          </div>

          {/* Executor System Prompt */}
          <div className="bg-white rounded-lg border shadow-sm">
            <div className="px-6 py-4 border-b">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-medium text-gray-900">Executor System Prompt</h3>
                  <p className="text-sm text-gray-500">Customize how the agent executes individual tasks</p>
                </div>
                <button
                  onClick={() => {
                    if (editedSettings) {
                      setEditedSettings({ ...editedSettings, executorSystemPrompt: DEFAULT_EXECUTOR_PROMPT });
                      setIsModified(true);
                    }
                  }}
                  className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-gray-600 bg-gray-100 rounded-md hover:bg-gray-200 transition-colors"
                >
                  <RotateCcw size={12} />
                  Reset to Default
                </button>
              </div>
            </div>
            <div className="p-6">
              <textarea
                value={editedSettings.executorSystemPrompt}
                onChange={(e) => updateSetting('executorSystemPrompt', e.target.value)}
                rows={8}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm font-mono"
                placeholder="Enter custom system prompt for the executor agent..."
              />
            </div>
          </div>

          {/* Checker System Prompt */}
          <div className="bg-white rounded-lg border shadow-sm">
            <div className="px-6 py-4 border-b">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-medium text-gray-900">Checker System Prompt</h3>
                  <p className="text-sm text-gray-500">Customize how the agent evaluates task quality</p>
                </div>
                <button
                  onClick={() => {
                    if (editedSettings) {
                      setEditedSettings({ ...editedSettings, checkerSystemPrompt: DEFAULT_CHECKER_PROMPT });
                      setIsModified(true);
                    }
                  }}
                  className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-gray-600 bg-gray-100 rounded-md hover:bg-gray-200 transition-colors"
                >
                  <RotateCcw size={12} />
                  Reset to Default
                </button>
              </div>
            </div>
            <div className="p-6">
              <textarea
                value={editedSettings.checkerSystemPrompt}
                onChange={(e) => updateSetting('checkerSystemPrompt', e.target.value)}
                rows={4}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm font-mono"
                placeholder="Enter custom system prompt for the checker agent..."
              />
            </div>
          </div>

          {/* Streaming Configuration */}
          <div className="bg-white rounded-lg border shadow-sm">
            <div className="px-6 py-4 border-b">
              <h3 className="font-medium text-gray-900">Streaming Configuration</h3>
              <p className="text-sm text-gray-500">Configure streaming behavior for real-time responses</p>
            </div>
            <div className="p-6 grid grid-cols-1 md:grid-cols-3 gap-6">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Keepalive Interval (s)</label>
                <input
                  type="number"
                  value={editedSettings.streamingKeepaliveInterval}
                  onChange={(e) => updateSetting('streamingKeepaliveInterval', Number.parseInt(e.target.value) || 0)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Max Duration (s)</label>
                <input
                  type="number"
                  value={editedSettings.streamingMaxDuration}
                  onChange={(e) => updateSetting('streamingMaxDuration', Number.parseInt(e.target.value) || 0)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Tool Timeout (s)</label>
                <input
                  type="number"
                  value={editedSettings.streamingToolTimeout}
                  onChange={(e) => updateSetting('streamingToolTimeout', Number.parseInt(e.target.value) || 0)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>
          </div>

          {/* Last Updated */}
          {settings?.updatedAt && (
            <p className="text-xs text-gray-400">
              Last updated: {formatDate(settings.updatedAt)}
              {settings.updatedBy && ` by ${settings.updatedBy}`}
            </p>
          )}
        </>
      ) : (
        <div className="bg-white rounded-lg border shadow-sm px-6 py-12 text-center text-gray-500">
          No agent settings available
        </div>
      )}
    </div>
  );
}
