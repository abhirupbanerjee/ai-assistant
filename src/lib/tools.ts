import { sourceGuide, flowGuide } from './diagram-gen/catalog';
import { budgetInstructions } from './pptxgen/budget';
import type { OpenAI } from 'openai';
import { repairTruncatedJson } from './json-repair';
import { tavilyWebSearch, tavilyWebExtract, tavilyWebCrawl, tavilyWebMap } from './tools/tavily';
import { desktopTools, webAccess } from './browser/routing';
import { getRequestContext } from './request-context';
import { documentGenerationTool } from './tools/docgen';
import { dataSourceTool } from './tools/data-source';
import { aggregateDataTool } from './tools/aggregate-data';
import { functionApiTool, getDynamicFunctionDefinitions, isFunctionAPIFunction } from './tools/function-api';
import { youtubeToolDefinition } from './tools/youtube';
import { chartGenTool } from './tools/chart-gen';
import { browserTaskStartTool, browserTaskContinueTool } from './tools/browser';

import { imageGenTool } from './tools/image-gen';
import { translationTool } from './tools/translation';
import { shareThreadTool } from './tools/share-thread';
import { sendEmailTool } from './tools/send-email';
import { diagramGenTool } from './tools/diagram-gen';
import { complianceCheckerTool } from './tools/compliance-checker';
import { xlsxGenTool } from './tools/xlsx-gen';
import { pptxGenTool } from './tools/pptx-gen';
import { diagramInstructions, figureInstructions } from './pptxgen/editorial';
import { podcastGenTool } from './tools/podcast-gen';
import { websiteAnalysisTool } from './tools/pagespeed';
import { codeAnalysisTool } from './tools/sonarcloud';
import { loadTestingTool } from './tools/loadtest';
import { fileToHtmlTool } from './tools/file-to-html';
import { htmlGenTool, getHtmlGenDescriptionWithDate } from './tools/html-gen';
import { siteGenTool } from './tools/site-gen';
import { siteProjectTool } from './tools/site-project';
import { kbSummaryTool } from './tools/kb-summary';
import { kbSearchTool } from './tools/kb-search';
import { kbReadTool } from './tools/kb-read';
import { knowledgeExtractTool } from './tools/knowledge-extract';
import { handoffToCategoryTool } from './tools/handoff-category';
import { isToolEnabled as isToolEnabledDb, migrateTavilySettingsIfNeeded, ensureToolConfigsExist, getDescriptionOverride, getToolConfig } from './db/compat/tool-config';
import { getCategoryToolConfigs } from './db/compat/category-tool-config';
import { toolsLogger as logger } from './logger';
import { isAgentTool, executeAgentTool, getAgentToolDefinitions } from './agent-registry/agent-tools';
import { isMcpEnabled } from './mcp/config';
import { isMcpTool, executeMcpTool, getMcpToolDefinitions, refreshMcpTools } from './mcp/mcp-tools';

// ============ Types ============

/**
 * Tool category determines how the tool is invoked
 * - autonomous: LLM-triggered via OpenAI function calling (e.g., web_search)
 * - processor: Post-response output processor (e.g., data_viz, doc_gen)
 */
export type ToolCategory = 'autonomous' | 'processor';

/**
 * Validation result for tool configuration
 */
export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export { numInRange } from './tool-number';

/**
 * Coerce a config value to a finite number, or return undefined if not coercible.
 */
export function coerceNum(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Options for tool execution
 */
export interface ToolExecutionOptions {
  /** Function name for dynamic tools (e.g., function_api) */
  functionName?: string;
  /** Config override from skill-level tool_config_override (merged with global config) */
  configOverride?: Record<string, unknown>;
  /** Thread ID for artifact persistence (image_gen, doc_gen, pptx_gen, etc.) */
  threadId?: string;
}

/**
 * Extended tool interface for the unified Tools system
 * Each tool has a definition, execution logic, validation, and configuration
 */
export interface ToolDefinition {
  /** Unique tool identifier (e.g., 'web_search') */
  name: string;
  /** Human-readable display name */
  displayName: string;
  /** Description of what the tool does */
  description: string;
  /** Tool category - how it's invoked */
  category: ToolCategory;
  /** OpenAI function definition (only for autonomous tools with static definitions) */
  definition?: OpenAI.Chat.ChatCompletionFunctionTool;
  /** Execute the tool with arguments. Options include functionName for dynamic tools and configOverride for skill-level config. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  execute: (args: any, options?: ToolExecutionOptions) => Promise<string>;
  /** Validate tool configuration */
  validateConfig: (config: Record<string, unknown>) => ValidationResult;
  /** Default configuration values */
  defaultConfig: Record<string, unknown>;
  /** JSON Schema for configuration (for admin UI generation) */
  configSchema: Record<string, unknown>;
  /** Whether this tool is safe to invoke automatically in subagent mode without HITL approval */
  subagentSafe?: boolean;
  /** Model capability requirements for auto-selection when this tool is matched */
  modelRequirements?: ModelRequirements;
  /** Optional group name for admin UI grouping (e.g., 'tavily' groups web_search, web_extract, web_crawl, web_map) */
  group?: string;
  /** Slash command auto-registration metadata. When present, the tool auto-generates
   *  a / command in the chat input. Like agent @ mentions — fully dynamic, no hardcoded list. */
  slashCommand?: SlashCommandMeta;
  /** Functional category tags for admin UI filtering and grouping (e.g., ['web-search'], ['pdf', 'docx', 'markdown']).
   *  The first tag is treated as the primary category and used for default A-Z sort ordering. */
  tags?: string[];
}

/**
 * Auto-registration metadata for the slash command menu.
 * Tools declare this to auto-generate a / command entry.
 */
export interface SlashCommandMeta {
  /** Command key typed after / (e.g., 'code-review' → /code-review) */
  commandKey: string;
  /** Display label in the menu */
  label: string;
  /** Description shown in the menu */
  description: string;
  /** Search aliases (e.g., ['review', 'code']) */
  aliases: string[];
  /** Lucide icon name (e.g., 'Code', 'Search', 'Globe') */
  icon?: string;
}

/**
 * Model capability requirements that tools declare for auto-selection.
 * When tool routing matches a prompt to a tool, these requirements
 * are applied as hard filters and weight boosts in selectBestModel().
 */
export interface ModelRequirements {
  /** Hard filter: model MUST support tool/function calling */
  requiresToolCalling?: boolean;
  /** Hard filter: model MUST support vision (for tools that process images) */
  requiresVision?: boolean;
  /** Hard filter: minimum context window in tokens */
  minimumContextTokens?: number;
  /** Weight boost: increase contextFit weight (for tools with large outputs) */
  prefersLargeContext?: boolean;
  /** Weight boost: increase reasoning weight (for tools needing instruction following) */
  prefersInstructionFollowing?: boolean;
  /** Weight boost: increase code_quality weight (for code-generation tools) */
  prefersCodeQuality?: boolean;
}

/**
 * Legacy tool interface for backward compatibility
 * @deprecated Use ToolDefinition instead
 */
export interface LegacyToolDefinition {
  definition: OpenAI.Chat.ChatCompletionFunctionTool;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  execute: (args: any) => Promise<string>;
}

// ============ Tool Registry ============

/**
 * Hybrid tools that function both as autonomous tools (LLM can call them)
 * AND as processors (system auto-applies based on settings).
 * Example: Translation can be explicitly requested OR auto-applied for non-English responses.
 */
export const HYBRID_TOOLS = new Set(['translation']);

/**
 * Tool registry - maps tool names to their definitions
 * Import tool implementations from separate files for modularity
 */
export const AVAILABLE_TOOLS: Record<string, ToolDefinition> = {
  // ── Search & Research ──
  web_search: { ...tavilyWebSearch, group: 'tavily', subagentSafe: true, tags: ['web', 'web-search'],
    modelRequirements: { requiresToolCalling: true, prefersLargeContext: true },
    slashCommand: { commandKey: 'search', label: 'Search Web', description: 'Search the web for current information', aliases: ['search', 'web'], icon: 'Search' } },
  web_extract: { ...tavilyWebExtract, group: 'tavily', subagentSafe: true, tags: ['web', 'web-extract'],
    modelRequirements: { requiresToolCalling: true, prefersLargeContext: true },
    slashCommand: { commandKey: 'extract', label: 'Extract Content', description: 'Extract and read content from a URL', aliases: ['extract', 'scrape'], icon: 'FileText' } },
  web_crawl: { ...tavilyWebCrawl, group: 'tavily', subagentSafe: true, tags: ['web', 'web-crawl'],
    modelRequirements: { requiresToolCalling: true, prefersLargeContext: true },
    slashCommand: { commandKey: 'crawl', label: 'Crawl Website', description: 'Crawl a website and extract its pages', aliases: ['crawl', 'spider'], icon: 'Globe' } },
  web_map: { ...tavilyWebMap, group: 'tavily', subagentSafe: true, tags: ['web', 'web-map'],
    modelRequirements: { requiresToolCalling: true },
    slashCommand: { commandKey: 'sitemap', label: 'Map Website', description: 'Map a website structure and list URLs', aliases: ['sitemap', 'map'], icon: 'Globe' } },
  website_analysis: { ...websiteAnalysisTool, subagentSafe: true, tags: ['web', 'web-analysis'],
    modelRequirements: { requiresToolCalling: true, prefersLargeContext: true },
    slashCommand: { commandKey: 'audit', label: 'Audit Website', description: 'Analyze website performance and SEO', aliases: ['audit', 'pagespeed'], icon: 'BarChart3' } },
  load_testing: { ...loadTestingTool, subagentSafe: true, tags: ['code-testing', 'load-test'],
    modelRequirements: { requiresToolCalling: true },
    slashCommand: { commandKey: 'loadtest', label: 'Load Test', description: 'Run load/stress tests on a URL', aliases: ['loadtest', 'stress'], icon: 'Workflow' } },
  youtube: { ...youtubeToolDefinition, tags: ['utility', 'youtube'],
    modelRequirements: { requiresToolCalling: true },
    slashCommand: { commandKey: 'youtube', label: 'YouTube', description: 'Extract and analyze YouTube video content', aliases: ['youtube', 'yt'], icon: 'Image' } },

  // ── Generative (documents, images, media) ──
  doc_gen: { ...documentGenerationTool, subagentSafe: false, tags: ['documents', 'pdf', 'docx', 'markdown'],
    modelRequirements: { requiresToolCalling: true, prefersLargeContext: true, prefersInstructionFollowing: true },
    slashCommand: { commandKey: 'document', label: 'Generate Document', description: 'Create a formatted document (PDF or Word)', aliases: ['doc', 'document', 'pdf', 'docx'], icon: 'FileText' } },
  pptx_gen: { ...pptxGenTool, subagentSafe: false, tags: ['documents', 'pptx'],
    modelRequirements: { requiresToolCalling: true, prefersLargeContext: true, prefersInstructionFollowing: true },
    slashCommand: { commandKey: 'slide', label: 'Generate Presentation', description: 'Create an editable PowerPoint with diagrams, charts, tables and layouts', aliases: ['slide', 'pptx', 'ppt'], icon: 'Presentation' } },
  html_gen: { ...htmlGenTool, subagentSafe: false, tags: ['documents', 'html'],
    modelRequirements: { requiresToolCalling: true, prefersLargeContext: true, prefersCodeQuality: true },
    slashCommand: { commandKey: 'html', label: 'Generate HTML', description: 'Create an HTML page or report', aliases: ['html'], icon: 'Code' } },
  site_project: { ...siteProjectTool, subagentSafe: false, tags: ['documents', 'html', 'site'],
    modelRequirements: { requiresToolCalling: true, prefersLargeContext: true, prefersCodeQuality: true },
    slashCommand: { commandKey: 'website', label: 'Website Project', description: 'Plan, design, build and preview a hosted website', aliases: ['website-project', 'build-site'], icon: 'Globe' } },
  site_gen: { ...siteGenTool, subagentSafe: false, tags: ['documents', 'html', 'site'],
    modelRequirements: { requiresToolCalling: true, prefersLargeContext: true, prefersCodeQuality: true },
    slashCommand: { commandKey: 'site', label: 'Generate Website', description: 'Create a multi-page themed website', aliases: ['site', 'website', 'web'], icon: 'Globe' } },
  file_to_html: { ...fileToHtmlTool, subagentSafe: false, tags: ['documents', 'html', 'conversion'],
    modelRequirements: { requiresToolCalling: true, prefersLargeContext: true },
    slashCommand: { commandKey: 'convert', label: 'Convert to HTML', description: 'Convert a file to HTML format', aliases: ['convert', 'tohtml'], icon: 'Code' } },
  image_gen: { ...imageGenTool, subagentSafe: false, tags: ['media', 'image'],
    modelRequirements: { requiresToolCalling: true },
    slashCommand: { commandKey: 'image', label: 'Generate Image', description: 'Create an AI-generated image', aliases: ['image', 'img'], icon: 'Image' } },
  podcast_gen: { ...podcastGenTool, subagentSafe: false, tags: ['media', 'audio'],
    modelRequirements: { requiresToolCalling: true },
    slashCommand: { commandKey: 'podcast', label: 'Generate Podcast', description: 'Create an AI-generated podcast audio', aliases: ['podcast', 'audio'], icon: 'Image' } },
  diagram_gen: { ...diagramGenTool, subagentSafe: true, tags: ['media', 'diagram'],
    modelRequirements: { requiresToolCalling: true, prefersCodeQuality: true },
    slashCommand: { commandKey: 'diagram', label: 'Generate Diagram', description: 'Create a technical diagram', aliases: ['diagram', 'diag'], icon: 'Workflow' } },

  // ── Data & Code ──
  chart_gen: { ...chartGenTool, subagentSafe: true, tags: ['media', 'chart'],
    modelRequirements: { requiresToolCalling: true },
    slashCommand: { commandKey: 'chart', label: 'Generate Chart', description: 'Create a data visualization chart', aliases: ['chart'], icon: 'BarChart3' } },
  xlsx_gen: { ...xlsxGenTool, subagentSafe: false, tags: ['data', 'xlsx'],
    modelRequirements: { requiresToolCalling: true, prefersCodeQuality: true },
    slashCommand: { commandKey: 'sheet', label: 'Generate Spreadsheet', description: 'Create an Excel spreadsheet', aliases: ['sheet', 'xlsx', 'excel'], icon: 'Sheet' } },
  data_source: { ...dataSourceTool, subagentSafe: false, tags: ['data', 'data-source'],
    modelRequirements: { requiresToolCalling: true },
    slashCommand: { commandKey: 'datasource', label: 'Query Data Source', description: 'Query a configured data source', aliases: ['datasource', 'query'], icon: 'Sheet' } },
  aggregate_data: { ...aggregateDataTool, subagentSafe: false, tags: ['data', 'aggregation'],
    modelRequirements: { requiresToolCalling: true },
    slashCommand: { commandKey: 'aggregate', label: 'Aggregate Data', description: 'Combine and aggregate multiple datasets', aliases: ['aggregate', 'combine'], icon: 'BarChart3' } },
  code_analysis: { ...codeAnalysisTool, subagentSafe: true, tags: ['code-testing', 'code-analysis'],
    modelRequirements: { requiresToolCalling: true, prefersCodeQuality: true, minimumContextTokens: 32000 },
    slashCommand: { commandKey: 'code-review', label: 'Analyze Code', description: 'Run code quality and security analysis', aliases: ['code-review', 'sonar', 'review'], icon: 'Code' } },
  function_api: { ...functionApiTool, subagentSafe: false, tags: ['utility', 'function-api'],
    modelRequirements: { requiresToolCalling: true } },

  // ── Utility (lightweight or processor tools — no special model requirements) ──
  translation: { ...translationTool, subagentSafe: true, tags: ['utility', 'translation'],
    slashCommand: { commandKey: 'translate', label: 'Translate', description: 'Translate text to another language', aliases: ['translate', 'tr'], icon: 'FileText' } },
  share_thread: { ...shareThreadTool, tags: ['utility', 'sharing'] },
  send_email: { ...sendEmailTool, tags: ['utility', 'email'] },
  compliance_checker: { ...complianceCheckerTool, tags: ['utility', 'compliance'],
    slashCommand: { commandKey: 'compliance', label: 'Compliance Check', description: 'Check content for regulatory compliance', aliases: ['compliance', 'check'], icon: 'CheckCircle' } },

  // ── Knowledge Base ──
  kb_summary: { ...kbSummaryTool, subagentSafe: true, tags: ['knowledge-base', 'kb-summary'],
    modelRequirements: { requiresToolCalling: true },
    slashCommand: { commandKey: 'kb-summary', label: 'Summarize KB', description: 'Summarize knowledge base documents', aliases: ['kb-summary', 'summary'], icon: 'FileText' } },
  kb_search: { ...kbSearchTool, subagentSafe: true, tags: ['knowledge-base', 'kb-search'],
    modelRequirements: { requiresToolCalling: true, prefersLargeContext: true },
    slashCommand: { commandKey: 'kb-search', label: 'Search KB', description: 'Search knowledge base documents', aliases: ['kb-search', 'find'], icon: 'Search' } },
  kb_read: { ...kbReadTool, subagentSafe: true, tags: ['knowledge-base', 'kb-read'],
    modelRequirements: { requiresToolCalling: true, prefersLargeContext: true },
    slashCommand: { commandKey: 'kb-read', label: 'Read KB Document', description: 'Read a specific knowledge base document', aliases: ['kb-read', 'open'], icon: 'FileText' } },
  knowledge_extract: { ...knowledgeExtractTool, subagentSafe: false, tags: ['knowledge-base', 'knowledge-extract'],
    modelRequirements: { requiresToolCalling: true, prefersLargeContext: true } },

  // ── Agent System (Phase 2.2) — single-agent routing ──
  // LLM-driven category handoff. The executor resolves the target category
  // and returns a handoff-request envelope; the stream route performs the
  // actual transferThreadCategory + emits the handoff SSE event + ends the
  // turn. See plans/phase_2_2_implementation_plan.md §1 decision (c).
  handoff_to_category: { ...handoffToCategoryTool, subagentSafe: true, tags: ['system', 'handoff'],
    modelRequirements: { requiresToolCalling: true } },

  // ── Browser Automation (remote browser sidecar) ──
  browser_task_start: { ...browserTaskStartTool, group: 'browser', subagentSafe: false, tags: ['web', 'browser'],
    modelRequirements: { requiresToolCalling: true, requiresVision: true, prefersLargeContext: true } },
  browser_task_continue: { ...browserTaskContinueTool, group: 'browser', subagentSafe: false, tags: ['web', 'browser'],
    modelRequirements: { requiresToolCalling: true, requiresVision: true, prefersLargeContext: true } },
};

/**
 * Return the names of all registered tools in a given group.
 * Used by the chat-input "Web search" toggle as a category-wide kill switch
 * (e.g., disabling every Tavily-backed tool, not just web_search).
 */
export function getToolNamesByGroup(group: string): string[] {
  return Object.values(AVAILABLE_TOOLS)
    .filter((tool) => tool.group === group)
    .map((tool) => tool.name);
}

/**
 * Canonical set of Tavily-backed web tools (api.tavily.com). Derived from the
 * `group: 'tavily'` metadata so any future Tavily tool is automatically
 * included in the web-search kill switch.
 */
export const TAVILY_TOOL_NAMES: string[] = getToolNamesByGroup('tavily');

/**
 * Meta-tool injected when preflight clarification is enabled.
 * NOT in AVAILABLE_TOOLS — not DB-managed, not exposed to regular tool routing.
 * Injected by generateResponseWithTools when enableClarification=true.
 */
export const REQUEST_CLARIFICATION_TOOL: OpenAI.Chat.ChatCompletionFunctionTool = {
  type: 'function',
  function: {
    name: 'request_clarification',
    description: 'Ask the user a clarification question before generating your response. ONLY call this if the request is genuinely ambiguous after reviewing all documents, conversation history, and available context. Do NOT call this if the documents or prior conversation already address the topic.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The clarification question to ask the user' },
        options: {
          type: 'array',
          items: { type: 'string' },
          description: '2-4 specific, mutually exclusive answer options',
        },
        allowFreeText: {
          type: 'boolean',
          description: 'Set to true to also allow a free-text answer in addition to the options',
        },
      },
      required: ['question', 'options'],
    },
  },
};

// ============ Initialization ============

let toolsInitialized = false;

/**
 * Initialize the tools system
 * - Migrates legacy Tavily settings to tool_configs table
 * - Ensures all registered tools have configurations
 */
export async function initializeTools(): Promise<void> {
  if (toolsInitialized) return;

  try {
    // Migrate existing Tavily settings if needed
    await migrateTavilySettingsIfNeeded();

    // Ensure all registered tools have configs
    await ensureToolConfigsExist();

    // Sync connector tools on startup
    try {
      const { syncConnectorTools } = await import('./connectors/connector-registry');
      await syncConnectorTools();
    } catch (error) {
      logger.error('Failed to sync connector tools', { error: String(error) });
    }

    // Discover MCP tools from enabled servers when MCP is enabled
    if (isMcpEnabled()) {
      try {
        await refreshMcpTools();
      } catch (error) {
        logger.error('Failed to discover MCP tools during initialization', { error: String(error) });
      }
    }

    toolsInitialized = true;
    logger.info('Tools system initialized');
  } catch (error) {
    logger.error('Failed to initialize tools system', error);
  }
}

// ============ Tool Access ============

/**
 * Check if a tool is enabled
 * Uses database configuration
 */
export async function isToolEnabled(name: string): Promise<boolean> {
  await initializeTools();
  return await isToolEnabledDb(name);
}

// These built-ins have short registry descriptions and detailed execution guides.
// Preserve the full text for search, browser, access, agent and dynamic tools.
const PLANNER_SUMMARIES = new Set([
  'pptx_gen', 'html_gen', 'site_gen', 'site_project', 'image_gen', 'diagram_gen',
  'data_source', 'aggregate_data',
]);

/**
 * Get all tool definitions for OpenAI API
 * Only returns definitions for enabled autonomous tools
 * Applies admin-configured description overrides when available
 * @param categoryIds - Optional category IDs to include dynamic function definitions
 * @param audience - Planners choose capabilities. Execution always gets the full instructions.
 */
export async function getToolDefinitions(
  categoryIds?: number[],
  audience: 'execution' | 'planner' = 'execution',
): Promise<OpenAI.Chat.ChatCompletionFunctionTool[]> {
  await initializeTools();

  const tools: OpenAI.Chat.ChatCompletionFunctionTool[] = [];

  // Batch preload category tool configs to avoid N+1 queries per tool
  let disabledCategoryTools: Set<string> | undefined;
  if (categoryIds && categoryIds.length > 0) {
    try {
      const configs = await getCategoryToolConfigs(categoryIds[0]);
      disabledCategoryTools = new Set(
        configs.filter(c => c.isEnabled === false).map(c => c.toolName)
      );
    } catch (error) {
      logger.warn('Failed to load category tool configs, skipping category-level filtering', {
        categoryId: categoryIds[0],
        error: String(error),
      });
    }
  }

  // Add static tool definitions
  for (const tool of Object.values(AVAILABLE_TOOLS)) {
    if (tool.category !== 'autonomous' || !(await isToolEnabled(tool.name))) continue;

    // Category-level filter: skip tools explicitly disabled for this category
    if (disabledCategoryTools && disabledCategoryTools.has(tool.name)) continue;

    // Skip function_api here - its definitions are added dynamically below
    if (tool.name === 'function_api') continue;

    if (tool.definition) {
      // Check for admin-configured description override
      const presentation = tool.name === 'pptx_gen' ? await getToolConfig(tool.name) : undefined;
      const descriptionOverride = tool.name === 'pptx_gen' ? presentation?.descriptionOverride : await getDescriptionOverride(tool.name);

      // For html_gen: inject today's date into the description so the LLM
      // always knows the current date when generating gantt/project_plan content.
      const baseDescription = tool.name === 'html_gen'
        ? getHtmlGenDescriptionWithDate()
        : tool.definition.function.description;

      if (descriptionOverride) {
        // Admin override takes precedence; still append date note for html_gen
        const finalDescription = tool.name === 'html_gen'
          ? descriptionOverride + '\n' + sourceGuide + '\n' + flowGuide + `\n\nToday's date is ${new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })} (${new Date().toISOString().slice(0, 10)}).`
          : tool.name === 'pptx_gen' && !descriptionOverride.includes('{{fact:')
            ? descriptionOverride + '\n' + figureInstructions
            : descriptionOverride;
        const overriddenTool: OpenAI.Chat.ChatCompletionFunctionTool = {
          ...tool.definition,
          function: {
            ...tool.definition.function,
            description: finalDescription,
          },
        };
        tools.push(overriddenTool);
        logger.debug('Applied description override', { tool: tool.name });
      } else if (audience === 'planner' && PLANNER_SUMMARIES.has(tool.name) &&
          tool.description?.trim() && tool.description.length < (baseDescription?.length ?? 0)) {
        // Use the registry's routing summary only. Do not mutate shared definitions,
        // truncate administrator overrides or change tools offered to the executor.
        tools.push({
          ...tool.definition,
          function: { ...tool.definition.function, description: tool.description },
        });
      } else if (baseDescription !== tool.definition.function.description) {
        // Date-injected description (html_gen)
        tools.push({
          ...tool.definition,
          function: { ...tool.definition.function, description: baseDescription },
        });
      } else {
        tools.push(tool.definition);
      }
      if (tool.name === 'pptx_gen' && audience === 'execution') {
        // Include the current limit even for a persisted description override.
        // Never modify the shared definition across requests.
        const last = tools[tools.length - 1];
        tools[tools.length - 1] = { ...last, function: { ...last.function,
          description: budgetInstructions(presentation?.config.maxSlides) + '\n' +
            (descriptionOverride && !descriptionOverride.includes(diagramInstructions) ? diagramInstructions + '\n' : '') +
            (last.function.description ?? ''),
        } };
      }
    }
  }

  // Add dynamic function definitions from Function APIs
  if (categoryIds && categoryIds.length > 0 && (await isToolEnabled('function_api'))) {
    const functionDefinitions = await getDynamicFunctionDefinitions(categoryIds);
    tools.push(...functionDefinitions);
  }

  // Add agent-as-tool definitions (Phase 2.1). When categoryIds are provided,
  // scope agents to the first category (matching the swarm pool rule: global
  // templates + category-scoped agents). When omitted, expose all enabled
  // agents. These dispatch through executeTool via the isAgentTool branch.
  const agentCategoryId = categoryIds && categoryIds.length > 0 ? categoryIds[0] : undefined;
  const agentToolDefinitions = await getAgentToolDefinitions(agentCategoryId);
  // Category-level filter for agent-as-tool definitions
  if (disabledCategoryTools) {
    const filteredAgentDefs = agentToolDefinitions.filter(
      def => {
        if (!def.function?.name) {
          logger.debug('Agent tool definition missing function.name, bypassing category filter');
          return true;
        }
        return !disabledCategoryTools.has(def.function.name);
      }
    );
    tools.push(...filteredAgentDefs);
  } else {
    tools.push(...agentToolDefinitions);
  }

  // Add MCP tool definitions when MCP is enabled
  if (isMcpEnabled()) {
    try {
      const mcpToolDefinitions = await getMcpToolDefinitions();
      // Category-level filter for MCP tool definitions
      if (disabledCategoryTools) {
        const filteredMcpDefs = mcpToolDefinitions.filter(
          def => {
            if (!def.function?.name) {
              logger.debug('MCP tool definition missing function.name, bypassing category filter');
              return true;
            }
            return !disabledCategoryTools.has(def.function.name);
          }
        );
        tools.push(...filteredMcpDefs);
      } else {
        tools.push(...mcpToolDefinitions);
      }
    } catch (error) {
      logger.error('Failed to load MCP tool definitions', { error: String(error) });
    }
  }

  // Deduplicate by function name. Built-in tools, function APIs, agent tools,
  // and MCP tools are assembled from independent sources that may define
  // overlapping names (e.g., a connector's toolsSchema and a manually
  // registered function API config both expose "search_repos"). DeepSeek and
  // other strict providers reject duplicate tool names with HTTP 400.
  const seen = new Set<string>();
  const deduped = tools.filter(t => {
    const name = t.function?.name;
    if (!name) return true; // keep malformed defs (let the API reject them)
    if (seen.has(name)) {
      logger.warn('Dropping duplicate tool definition', { tool: name });
      return false;
    }
    seen.add(name);
    return true;
  });

  return deduped;
}

/**
 * Get all enabled autonomous tool definitions (alias for getToolDefinitions)
 * @param categoryIds - Optional category IDs to include dynamic function definitions
 */
export async function getEnabledAutonomousTools(categoryIds?: number[]): Promise<OpenAI.Chat.ChatCompletionFunctionTool[]> {
  return getToolDefinitions(categoryIds);
}

/**
 * Get all processor tools (for post-response processing)
 */
export async function getProcessorTools(): Promise<ToolDefinition[]> {
  await initializeTools();
  const results: ToolDefinition[] = [];
  for (const tool of Object.values(AVAILABLE_TOOLS)) {
    if (tool.category === 'processor' && (await isToolEnabled(tool.name))) {
      results.push(tool);
    }
  }
  return results;
}

/**
 * Get a tool by name
 */
export function getTool(name: string): ToolDefinition | undefined {
  return AVAILABLE_TOOLS[name];
}

/**
 * Get all registered tools (for admin panel)
 */
export function getAllTools(): ToolDefinition[] {
  return Object.values(AVAILABLE_TOOLS);
}

// ============ Tool Execution ============

/**
 * Execute a tool by name with arguments
 *
 * Handles both standard registered tools and dynamic function API tools.
 * Returns JSON-formatted results or error objects. Never throws exceptions.
 *
 * @param name - Tool name (e.g., 'web_search') or dynamic function name from function_api
 * @param args - JSON string of tool arguments matching the tool's parameter schema
 * @param configOverride - Optional config override from skill-level tool_config_override
 * @returns JSON string result - either success data or error object with errorCode
 *
 * @example
 * ```typescript
 * // Execute web search
 * const result = await executeTool('web_search', JSON.stringify({
 *   query: 'latest news',
 *   max_results: 5
 * }));
 *
 * // Execute with skill-level config override (e.g., domain filtering)
 * const result = await executeTool('web_search', JSON.stringify({
 *   query: 'latest news'
 * }), { includeDomains: ['example.com'] });
 *
 * // Parse result
 * const data = JSON.parse(result);
 * if (data.error) {
 *   console.error(data.errorCode, data.error);
 * } else {
 *   console.log(data.results);
 * }
 * ```
 */

/**
 * Attempt to repair truncated JSON from streaming issues.
 * Structural repair (rewind to last complete element, close bracket stack) —
 * supersedes the old blind close-quote + bracket-count approach, which could
 * not recover mid-element truncation (the pptx_gen slide-array failure).
 */
const attemptJsonRepair = repairTruncatedJson;

export async function executeTool(
  name: string,
  args: string,
  configOverride?: Record<string, unknown>,
  threadId?: string,
): Promise<string> {
  await initializeTools();

  const browser = getRequestContext();
  const access = webAccess(browser);
  if ((browser.desktopGrant || (browser.browserMode === 'desktop' && !access.search)) &&
      !desktopTools.has(name)) {
    return JSON.stringify({ success:false, error:'External tools unavailable while reading a desktop snapshot.' });
  }
  if (TAVILY_TOOL_NAMES.includes(name) && !access.search) {
    return JSON.stringify({success:false, errorCode:'SEARCH_DISABLED', error:'Public search is unavailable for this request.'});
  }
  if ((name === 'browser_task_start' || name === 'browser_task_continue') && !access.browser) {
    return JSON.stringify({success:false, errorCode:'BROWSER_DISABLED', error:'Interactive browsing is unavailable for this request.'});
  }
  // Agent-as-tool dispatch (Phase 2.1): names prefixed with `agent__` route
  // to the registry agent invoker, not the static tool registry. This must
  // run before the AVAILABLE_TOOLS lookup so agent tool calls never fall
  // through to the "Unknown tool" branch.
  if (isAgentTool(name)) {
    try {
      return await executeAgentTool(name, args, undefined, threadId);
    } catch (error) {
      logger.error(`Agent tool execution error [${name}]`, error);
      return JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        errorCode: 'EXECUTION_ERROR',
      });
    }
  }

  // MCP tool dispatch: names prefixed with `mcp_` route to the MCP client.
  // This runs before the standard tool lookup and after the agent-as-tool
  // check so MCP tool calls never fall through to built-in or function_api.
  if (isMcpTool(name)) {
    return await executeMcpTool(name, args);
  }

  // Check standard tools first
  let tool = AVAILABLE_TOOLS[name];

  // If not found, check if it's a dynamic function from function_api
  if (!tool && await isFunctionAPIFunction(name)) {
    tool = AVAILABLE_TOOLS['function_api'];

    // Check if function_api tool is enabled
    if (!(await isToolEnabled('function_api'))) {
      return JSON.stringify({
        success: false,
        error: `Function APIs are currently disabled`,
        errorCode: 'TOOL_DISABLED',
      });
    }

    try {
      let parsedArgs;
      try {
        parsedArgs = JSON.parse(args);
      } catch (parseError) {
        // Try JSON repair first (handles truncated arguments from streaming issues)
        const repaired = attemptJsonRepair(args);
        if (repaired) {
          logger.warn(`JSON repair succeeded for function [${name}]`, { originalLen: args.length });
          parsedArgs = JSON.parse(repaired);
        } else {
          // Repair failed — provide detailed error to help LLM fix it
          const syntaxError = parseError as SyntaxError;
          const positionMatch = syntaxError.message?.match(/position (\d+)/i);
          const position = positionMatch ? parseInt(positionMatch[1], 10) : undefined;

          logger.error(`Function API JSON parse error [${name}]`, {
            position,
          });

          return JSON.stringify({
            success: false,
            error: `Invalid JSON in function arguments.`,
            errorCode: 'INVALID_JSON_ARGUMENTS',
            details: {
              position: position ?? 'unknown',
              hint: 'Check for unescaped quotes, missing commas, or special characters in string values.',
            },
          });
        }
      }
      // Pass the function name to the function_api tool
      return await tool.execute(parsedArgs, { functionName: name, configOverride, threadId });
    } catch (error) {
      logger.error(`Function API execution error [${name}]`, error);
      return JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        errorCode: 'EXECUTION_ERROR',
      });
    }
  }

  if (!tool) {
    return JSON.stringify({
      success: false,
      error: `Unknown tool: ${name}`,
      errorCode: 'UNKNOWN_TOOL',
    });
  }

  // Check if tool is enabled
  if (!(await isToolEnabled(name))) {
    return JSON.stringify({
      success: false,
      error: `Tool '${name}' is currently disabled`,
      errorCode: 'TOOL_DISABLED',
    });
  }

  try {
    let parsedArgs;
    try {
      parsedArgs = JSON.parse(args);
    } catch (parseError) {
      // Try JSON repair first (handles truncated arguments from streaming issues)
      const repaired = name === 'pptx_gen' ? null : attemptJsonRepair(args);
      if (repaired) {
        logger.warn(`JSON repair succeeded for tool [${name}]`, { originalLen: args.length });
        parsedArgs = JSON.parse(repaired);
      } else {
        // Repair failed — provide detailed error to help LLM fix it
        const syntaxError = parseError as SyntaxError;
        const positionMatch = syntaxError.message?.match(/position (\d+)/i);
        const position = positionMatch ? parseInt(positionMatch[1], 10) : undefined;

        logger.error(`Tool JSON parse error [${name}]`, {
          position,
        });

        return JSON.stringify({
          success: false,
          error: `Invalid JSON in tool arguments.`,
          errorCode: 'INVALID_JSON_ARGUMENTS',
          details: {
            position: position ?? 'unknown',
            hint: 'Check for unescaped quotes, missing commas, or special characters in string values. Ensure all strings are properly JSON-escaped.',
          },
        });
      }
    }
    return await tool.execute(parsedArgs, { configOverride, threadId });
  } catch (error) {
    logger.error(`Tool execution error [${name}]`, error);
    return JSON.stringify({
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
      errorCode: 'EXECUTION_ERROR',
    });
  }
}

// ============ Utility Functions ============

/**
 * Get tool metadata for display
 */
export async function getToolMetadata(name: string): Promise<{
  name: string;
  displayName: string;
  description: string;
  category: ToolCategory;
  enabled: boolean;
} | undefined> {
  const tool = AVAILABLE_TOOLS[name];
  if (!tool) return undefined;

  return {
    name: tool.name,
    displayName: tool.displayName,
    description: tool.description,
    category: tool.category,
    enabled: await isToolEnabled(name),
  };
}

/**
 * Validate a tool's configuration
 */
export function validateToolConfig(
  name: string,
  config: Record<string, unknown>
): ValidationResult {
  const tool = AVAILABLE_TOOLS[name];
  if (!tool) {
    return { valid: false, errors: [`Unknown tool: ${name}`] };
  }
  return tool.validateConfig(config);
}
