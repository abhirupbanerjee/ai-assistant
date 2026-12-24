import { runWithContextAsync } from '../request-context';
/**
 * Agent Bot Executor
 *
 * Execution pipeline for agent bot invocations:
 * - Version resolution (default, specific, latest)
 * - Context building (skills, system prompt, RAG)
 * - LLM execution with tools
 * - Output generation (text, json, documents)
 */

import { v4 as uuidv4 } from 'uuid';
import * as fs from 'fs';
import {
  getDefaultVersion,
  getVersionByNumber,
  getVersionWithRelations,
  createJob,
  startJob,
  completeJob,
  failJob,
  addJobOutput,
  addJobFile,
  updateJobInputFiles,
  updateFileExtractionStatus,
  getDisplaySettings,
} from '@/lib/db/compat';
import { generateResponseWithTools } from '@/lib/openai';
import { performRAGRetrieval } from '@/lib/streaming';
import { selectBestModel, isAutoSentinel } from '@/lib/auto-model-selector';
import { getSkillById, skillInScope } from '@/lib/db/compat/skills';
import { getToolDefinitions, AVAILABLE_TOOLS, isToolEnabled } from '@/lib/tools';
import { generateOutput as generateOutputFile } from './output-generator';
import { getUploadedFile, removeUploadedFile, moveUploadedFileToPermanent } from './uploaded-files';
import { extractText } from '@/lib/document-extractor';
import type {
  AgentBot,
  AgentBotApiKey,
  AgentBotVersionWithRelations,
  AgentBotJob,
  InvokeRequest,
  InvokeResponse,
  InvokeOutputItem,
  OutputType,
  TokenUsage,
} from '@/types/agent-bot';
import type { Message, Source } from '@/types';

// ============================================================================
// Types
// ============================================================================

export interface ExecutionContext {
  agentBot: AgentBot;
  apiKey: AgentBotApiKey;
  version: AgentBotVersionWithRelations;
  request: InvokeRequest;
  outputType: OutputType;
  job: AgentBotJob;
}

export interface ExecutionResult {
  success: boolean;
  job: AgentBotJob;
  outputs: InvokeOutputItem[];
  sources?: Source[];
  tokenUsage?: TokenUsage;
  processingTimeMs: number;
  error?: {
    message: string;
    code: string;
  };
}

// ============================================================================
// Version Resolution
// ============================================================================

/**
 * Resolve which version to use for execution
 */
export async function resolveVersion(
  agentBotId: string,
  versionSpec?: number | 'latest' | 'default'
): Promise<AgentBotVersionWithRelations | null> {
  // Default behavior: use default version
  if (!versionSpec || versionSpec === 'default') {
    return await getDefaultVersion(agentBotId);
  }

  // Latest: get the highest version number
  if (versionSpec === 'latest') {
    const defaultVersion = await getDefaultVersion(agentBotId);
    // Default version lookup already falls back to highest version number
    return defaultVersion;
  }

  // Specific version number
  if (typeof versionSpec === 'number') {
    return await getVersionByNumber(agentBotId, versionSpec);
  }

  return null;
}

// ============================================================================
// Context Building
// ============================================================================

/**
 * Build system prompt from version config and skills
 */
export async function buildSystemPrompt(version: AgentBotVersionWithRelations): Promise<string> {
  // Surface scoping: Agent Bots (like workspaces) receive NO personal style
  // context. The `<response_style>` block is intentionally not assembled here
  // because this is a workspace/agent-bot surface, not main-chat, and the
  // system prompt below comes exclusively from the bot version's own
  // system_prompt + linked skill prompts. See plans/user-tone-updates.md §11.
  const parts: string[] = [];

  // Add version's custom system prompt if set
  if (version.system_prompt) {
    parts.push(version.system_prompt);
  }

  // Add prompts from linked skills
  for (const skillId of version.skill_ids) {
    const skill = await getSkillById(skillId);
    if (skill?.is_active && skill.prompt_content && await skillInScope(skill, version.category_ids ?? [])) {
      parts.push(skill.prompt_content);
    }
  }

  // Default prompt if none configured
  if (parts.length === 0) {
    parts.push(
      'You are a helpful assistant. Answer the user\'s questions accurately and concisely.'
    );
  }

  return parts.join('\n\n');
}

/**
 * Build RAG context from linked categories
 */
export async function buildRagContext(
  version: AgentBotVersionWithRelations,
  userQuery: string
): Promise<{ context: string; sources: Source[] }> {
  // Use category names as slugs for RAG retrieval
  const categorySlugs = version.category_names || [];

  if (categorySlugs.length === 0) {
    return { context: '', sources: [] };
  }

  try {
    // Perform RAG retrieval with category filtering
    const ragResult = await performRAGRetrieval(
      userQuery,
      categorySlugs,
      [], // No user document paths for agent bot API
      undefined, // No memory context
      undefined, // No summary context
      undefined, // No streaming callback
      [] // Empty conversation history for single-turn API
    );

    return {
      context: ragResult.context,
      sources: ragResult.sources,
    };
  } catch (error) {
    console.error('[Executor] RAG query failed:', error);
    return { context: '', sources: [] };
  }
}

/**
 * Get enabled tool names for the version
 */
export async function getEnabledTools(version: AgentBotVersionWithRelations): Promise<string[]> {
  const enabledTools: string[] = [];

  for (const tool of version.tools) {
    // Check if tool is enabled in version config AND globally enabled
    if (tool.is_enabled && (await isToolEnabled(tool.tool_name))) {
      enabledTools.push(tool.tool_name);
    }
  }

  return enabledTools;
}

/**
 * Get tools to exclude (all tools not in enabled list)
 */
export function getExcludedTools(enabledTools: string[]): string[] {
  const allTools = Object.keys(AVAILABLE_TOOLS);
  return allTools.filter((tool) => !enabledTools.includes(tool));
}

// ============================================================================
// Execution
// ============================================================================

/**
 * Execute the agent bot and get LLM response
 */
async function executeLlm(
  ctx: ExecutionContext,
  systemPrompt: string,
  ragContext: string,
  ragSources: Source[],
  userMessage: string
): Promise<{
  content: string;
  tokenUsage?: TokenUsage;
  author?: string;
  sources: Source[];
}> {
  const { version } = ctx;

  // Empty conversation history for single-turn API calls
  const conversationHistory: Message[] = [];

  // Resolve Auto sentinel for agent bot model override
  let effectiveModel: string | undefined = version.llm_model || undefined;
  if (effectiveModel && isAutoSentinel(effectiveModel)) {
    try {
      const estimatedTokens = Math.ceil(userMessage.length / 4);
      const picked = await selectBestModel({
        userMessage,
        categoryIds: version.category_ids || undefined,
        hasImages: false,
        estimatedTokens,
      });
      effectiveModel = picked.modelId;
      console.log(`[AgentBot Auto] ${version.agent_bot_id} v${version.version_number}: selected ${picked.modelId} (reason: ${picked.reason}, factor: ${picked.dominantFactor || 'N/A'})`);
    } catch (err) {
      console.error('[AgentBot Auto] selection failed, using default:', err);
      const { getDefaultModel } = await import('@/lib/db/compat/enabled-models');
      const defaultModel = await getDefaultModel();
      effectiveModel = defaultModel?.id || undefined;
    }
  }

  // Get excluded tools (inverse of enabled tools)
  const enabledTools = await getEnabledTools(version);
  const excludedTools = getExcludedTools(enabledTools);

  // If output type is already a document format, exclude doc_gen tool
  // because the output generator will handle document generation post-LLM
  const documentOutputTypes: OutputType[] = ['pdf', 'docx', 'md'];
  if (documentOutputTypes.includes(ctx.outputType) && !excludedTools.includes('doc_gen')) {
    excludedTools.push('doc_gen');
  }

  // The output generator owns the single PowerPoint attachment and review.
  if (ctx.outputType === 'pptx' && !excludedTools.includes('pptx_gen')) excludedTools.push('pptx_gen');

  if (ctx.outputType === 'pptx') {
    const { defaultPresentationAuthor } = await import('../pptxgen/author-model');
    effectiveModel = await defaultPresentationAuthor(version.category_ids, false) ?? effectiveModel;
    if (!effectiveModel) {
      const { getLlmSettings } = await import('../db/compat/config');
      effectiveModel = (await getLlmSettings()).model;
    }
  }

  // Execute LLM with tools
  const result = await generateResponseWithTools(
    systemPrompt,
    conversationHistory,
    ragContext,
    userMessage,
    enabledTools.length > 0, // enableTools
    version.category_ids,
    undefined, // No streaming callbacks for API
    undefined, // No images yet
    undefined, // No summary context
    undefined, // No memory context
    version.category_names, // categorySlugs
    excludedTools,
    undefined, // No image capabilities
    effectiveModel // Model override (resolved from Auto if needed)
  );

  // Estimate token usage (actual tracking would require OpenAI response)
  // This is a rough estimate - actual would come from response.usage
  const promptTokens = Math.ceil((systemPrompt.length + ragContext.length + userMessage.length) / 4);
  const completionTokens = Math.ceil((result.content || '').length / 4);

  return {
    content: result.content,
    author: effectiveModel,
    sources: ragSources,
    tokenUsage: {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
    },
  };
}

/**
 * Format user input for LLM
 */
function formatUserInput(input: Record<string, unknown>): string {
  // If there's a single 'query' or 'message' field, use it directly
  if (typeof input.query === 'string') {
    return input.query;
  }
  if (typeof input.message === 'string') {
    return input.message;
  }
  if (typeof input.prompt === 'string') {
    return input.prompt;
  }

  // Otherwise, format all input as structured text
  const parts: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string') {
      parts.push(`${key}: ${value}`);
    } else {
      parts.push(`${key}: ${JSON.stringify(value)}`);
    }
  }
  return parts.join('\n');
}

// ============================================================================
// Main Execution Entry Point
// ============================================================================

/**
 * Execute an agent bot invocation (sync mode)
 */
export async function executeInvocation(
  agentBot: AgentBot,
  apiKey: AgentBotApiKey,
  request: InvokeRequest,
  existingJob?: AgentBotJob
): Promise<ExecutionResult> {
  const startTime = Date.now();

  // 1. Resolve version
  const version = await resolveVersion(agentBot.id, request.version);
  if (!version) {
    return {
      success: false,
      job: null as unknown as AgentBotJob,
      outputs: [],
      processingTimeMs: Date.now() - startTime,
      error: {
        message: 'Version not found',
        code: 'VERSION_NOT_FOUND',
      },
    };
  }

  if (!version.is_active) {
    return {
      success: false,
      job: null as unknown as AgentBotJob,
      outputs: [],
      processingTimeMs: Date.now() - startTime,
      error: {
        message: 'Version is not active',
        code: 'VERSION_NOT_FOUND',
      },
    };
  }

  // 2. Determine output type
  const outputType = request.outputType || version.output_config.defaultType;

  // 3. Use existing job (async mode) or create new job record (sync mode)
  const job = existingJob || await createJob({
    agentBotId: agentBot.id,
    versionId: version.id,
    apiKeyId: apiKey.id,
    inputJson: request.input,
    outputType: outputType,
    webhookUrl: request.webhookUrl,
    webhookSecret: request.webhookSecret,
  });

  // 4. Start job
  await startJob(job.id);

  let userMessage = formatUserInput(request.input);

  try {
    // Process uploaded files
    if (request.files && request.files.length > 0) {
      let fileContext = '';
      for (const fileId of request.files) {
        const fileInfo = getUploadedFile(fileId);
        if (!fileInfo) {
          throw new Error(`Uploaded file '${fileId}' not found or expired`);
        }

        const buffer = fs.readFileSync(fileInfo.filepath);
        const extraction = await extractText(buffer, fileInfo.mimeType, fileInfo.originalFilename);

        const permanent = await moveUploadedFileToPermanent(fileId, job.id);
        if (!permanent) {
          throw new Error(`Failed to persist uploaded file '${fileId}'`);
        }

        const jobFile = await addJobFile({
          jobId: job.id,
          originalFilename: permanent.originalFilename,
          storedFilepath: permanent.filepath,
          fileSize: permanent.fileSize,
          mimeType: permanent.mimeType,
        });

        await updateFileExtractionStatus(jobFile.id, 'ready', extraction.text);

        fileContext += `\n\n--- Content from ${permanent.originalFilename} ---\n${extraction.text}`;
      }

      await updateJobInputFiles(job.id, request.files);

      if (fileContext) {
        userMessage = `${fileContext.trim()}\n\n${userMessage}`;
      }
    }

    // 5. Build execution context
    const ctx: ExecutionContext = {
      agentBot,
      apiKey,
      version,
      request,
      outputType,
      job,
    };

    // 6. Build system prompt
    const systemPrompt = await buildSystemPrompt(version);

    // 7. Build RAG context from categories
    const ragResult = await buildRagContext(version, userMessage);

    // 8. Execute LLM
    const llmResult = await executeLlm(ctx, systemPrompt, ragResult.context, ragResult.sources, userMessage);

    // 9. Generate output using the output generator module
    const generate = () => generateOutputFile({
      outputType,
      content: llmResult.content || '',
      jobId: job.id,
      version,
      title: request.input.title as string | undefined,
    });

    const generatedOutput = outputType === 'pptx'
      ? await runWithContextAsync({ browserModel: llmResult.author }, generate)
      : await generate();

    // 10. Save output to database
    const savedOutput = await addJobOutput({
      jobId: job.id,
      outputType: outputType,
      content: generatedOutput.content,
      filename: generatedOutput.filename,
      filepath: generatedOutput.filepath,
      fileSize: generatedOutput.fileSize,
      mimeType: generatedOutput.mimeType,
    });

    // 11. Complete job
    const processingTimeMs = Date.now() - startTime;
    const globalDisplaySettings = await getDisplaySettings();
    const effectiveIncludeSources = globalDisplaySettings.sourcesEnabled && version.include_sources;
    const sourcesToStore = effectiveIncludeSources ? llmResult.sources : undefined;
    const completedJob = await completeJob(job.id, llmResult.tokenUsage, processingTimeMs, sourcesToStore);

    // 12. Format output for response
    const outputs: InvokeOutputItem[] = [
      {
        type: generatedOutput.type,
        content: generatedOutput.filepath ? undefined : generatedOutput.content,
        filename: generatedOutput.filename,
        mimeType: generatedOutput.mimeType,
        downloadUrl: generatedOutput.filepath
          ? `/api/agent-bots/${agentBot.slug}/jobs/${job.id}/outputs/${savedOutput.id}/download`
          : undefined,
      },
    ];

    return {
      success: true,
      job: completedJob || job,
      outputs,
      sources: sourcesToStore,
      tokenUsage: llmResult.tokenUsage,
      processingTimeMs,
    };
  } catch (error) {
    const processingTimeMs = Date.now() - startTime;
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';

    console.error('[AgentBot] executeInvocation error:', error);

    // Mark job as failed
    await failJob(job.id, errorMessage, 'PROCESSING_ERROR');

    return {
      success: false,
      job,
      outputs: [],
      processingTimeMs,
      error: {
        message: errorMessage,
        code: 'PROCESSING_ERROR',
      },
    };
  } finally {
    // Clean up any remaining temp files
    if (request.files && request.files.length > 0) {
      for (const fileId of request.files) {
        removeUploadedFile(fileId);
      }
    }
  }
}

/**
 * Create async job for background processing
 */
export async function createAsyncJob(
  agentBot: AgentBot,
  apiKey: AgentBotApiKey,
  request: InvokeRequest,
  version: AgentBotVersionWithRelations
): Promise<AgentBotJob> {
  const outputType = request.outputType || version.output_config.defaultType;

  const job = await createJob({
    agentBotId: agentBot.id,
    versionId: version.id,
    apiKeyId: apiKey.id,
    inputJson: request.input,
    outputType: outputType,
    webhookUrl: request.webhookUrl,
    webhookSecret: request.webhookSecret,
  });

  if (request.files && request.files.length > 0) {
    await updateJobInputFiles(job.id, request.files);
  }

  return job;
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Get MIME type for output type
 */
function getMimeType(outputType: OutputType): string {
  const mimeTypes: Record<OutputType, string> = {
    text: 'text/plain',
    json: 'application/json',
    md: 'text/markdown',
    pdf: 'application/pdf',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    image: 'image/png',
    podcast: 'audio/mpeg',
    chart: 'image/png',
    diagram: 'image/svg+xml',
  };
  return mimeTypes[outputType] || 'application/octet-stream';
}
