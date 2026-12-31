import { clientCredentialId } from '../../provider-client-factory';
import { getRequestContext } from '../../request-context';
import { geminiDeckSchema, decodeGeminiDeck } from './gemini-schema';
/**
 * Google Gemini Direct Provider (Route 2)
 *
 * Handles chat completion (streaming + non-streaming), embeddings, and
 * model prefix detection for the @google/genai SDK.
 *
 * Used by: openai.ts (chat streaming + tool completion), llm-client.ts (internal services),
 *          agent/llm-router.ts (autonomous agent — already direct, optional refactor)
 */

import { GoogleGenAI } from '@google/genai';
import { resolveProviderCredentialForRequest, sharedProviderClientFactory } from '../../provider-credential';

// ============ Client (ProviderClientFactory, keyed by credential) ============

export function resetGeminiClient(): void {
  sharedProviderClientFactory.clear();
}

async function getGeminiClient(): Promise<GoogleGenAI> {
  const cred = await resolveProviderCredentialForRequest('gemini');
  if (!cred.apiKey) {
    throw new Error('Gemini API key not configured. Set GEMINI_API_KEY or configure in Admin > LLM > Providers.');
  }
  const built = sharedProviderClientFactory.getClient({
    providerId: 'gemini',
    credentialId: cred.credentialId,
    credentialVersion: cred.credentialVersion,
    apiKey: cred.apiKey,
    apiBase: null,
  });
  if (built.kind !== 'google-genai') {
    throw new Error('ProviderClientFactory returned a non-GoogleGenAI client for gemini');
  }
  return built.client;
}

// ============ Model Detection ============

/**
 * Check if a model ID belongs to Gemini (Route 2 direct).
 * Matches: gemini/, gemini- prefixes.
 */
export function isGeminiModel(model: string): boolean {
  return model.startsWith('gemini/') || model.startsWith('gemini-');
}

/**
 * Strip provider prefix for SDK calls.
 * "gemini/gemini-2.5-flash" → "gemini-2.5-flash"
 * "gemini-2.5-flash" → "gemini-2.5-flash" (already clean)
 */
export function stripGeminiPrefix(model: string): string {
  if (model.startsWith('gemini/')) return model.slice('gemini/'.length);
  return model;
}

// ============ Message Format Translation ============

// Only the original live call objects can retrieve provider signatures.
// No signature or private reasoning is serialized into chat history.
const nativeParts = new WeakMap<object, GeminiPart[]>();

interface GeminiPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
  functionCall?: { id?: string; name: string; args: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

/**
 * Convert OpenAI-format messages to Gemini contents array.
 * System messages are extracted and returned separately for systemInstruction config.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function convertMessagesToGemini(messages: any[]): { systemInstruction?: string; contents: GeminiContent[] } {
  let systemInstruction: string | undefined;
  const contents: GeminiContent[] = [];
  const pending = new Map<string, { name: string; id?: string }>();

  for (const msg of messages) {
    const role = msg.role;

    if (role === 'system') {
      const content = typeof msg.content === 'string' ? msg.content : '';
      systemInstruction = systemInstruction
        ? `${systemInstruction}\n\n${content}`
        : content;
      continue;
    }

    if (role === 'user') {
      const parts = buildUserParts(msg.content);
      contents.push({ role: 'user', parts });
      continue;
    }

    if (role === 'assistant') {
      const replay = nativeParts.get(msg.tool_calls?.[0]);
      const nativeCalls = replay?.flatMap(part => part.functionCall ? [part.functionCall] : []);
      if (Array.isArray(msg.tool_calls)) {
        for (const [i, call] of msg.tool_calls.entries()) {
          pending.set(call.id, { name: call.function.name, id: nativeCalls ? nativeCalls[i]?.id : call.id });
        }
      }
      if (replay) {
        contents.push({ role: 'model', parts: replay });
        continue;
      }
      const parts: GeminiPart[] = [];

      if (msg.content && typeof msg.content === 'string') {
        parts.push({ text: msg.content });
      }

      if (msg.tool_calls && Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          let args: Record<string, unknown> = {};
          if (tc.function?.arguments) {
            try {
              args = typeof tc.function.arguments === 'string'
                ? JSON.parse(tc.function.arguments)
                : tc.function.arguments;
            } catch {
              args = {};
            }
          }
          parts.push({
            functionCall: {
              id: tc.id,
              name: tc.function?.name || '',
              args,
            },
          });
        }
      }

      contents.push({ role: 'model', parts });
      continue;
    }

    if (role === 'tool') {
      let responseData: Record<string, unknown> = {};
      try {
        responseData = typeof msg.content === 'string'
          ? JSON.parse(msg.content)
          : msg.content;
      } catch {
        responseData = { content: msg.content };
      }

      const call = pending.get(msg.tool_call_id);
      const name = call?.name || msg.name || msg._geminiFunctionName;
      if (!name) throw new Error('Missing Gemini function call for tool result.');
      pending.delete(msg.tool_call_id);
      const part = { functionResponse: {
        id: call ? call.id : msg.tool_call_id, name,
        response: responseData && typeof responseData === 'object' && !Array.isArray(responseData)
          ? responseData : { result: responseData },
      } };
      const previous = contents.at(-1);
      if (previous?.parts[0]?.functionResponse) previous.parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
      continue;
    }
  }

  return { systemInstruction, contents };
}

/**
 * Build Gemini parts from user message content.
 * Handles text, image (inlineData), and mixed content arrays.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildUserParts(content: string | any[]): GeminiPart[] {
  if (typeof content === 'string') {
    return [{ text: content }];
  }

  if (Array.isArray(content)) {
    const parts: GeminiPart[] = [];
    for (const item of content) {
      if (item.type === 'text') {
        parts.push({ text: item.text });
      } else if (item.type === 'image_url' && item.image_url?.url) {
        const url = item.image_url.url as string;
        const match = url.match(/^data:([^;]+);base64,(.+)$/);
        if (match) {
          parts.push({
            inlineData: {
              mimeType: match[1],
              data: match[2],
            },
          });
        }
      }
    }
    return parts;
  }

  return [{ text: String(content) }];
}

/**
 * Convert OpenAI tool definitions to Gemini function declarations.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function convertToolsToGemini(tools: any[] | undefined): any[] | undefined {
  if (!tools || tools.length === 0) return undefined;

  const functionDeclarations: any[] = [];
  for (const tool of tools) {
    if (tool.type === 'function' && tool.function) {
      functionDeclarations.push({
        name: tool.function.name,
        ...(tool.function.name === 'pptx_gen'
          ? { parametersJsonSchema: geminiDeckSchema,
              description: (tool.function.description || '') +
                '\nSend slidesJson as an array of JSON strings and optional optionsJson as one JSON string. Use the slide fields described above inside each string.' }
          : { description: tool.function.description || '', parameters: tool.function.parameters }),
      });
    }
  }

  return functionDeclarations.length > 0 ? [{ functionDeclarations }] : undefined;
}

/**
 * Convert OpenAI tool_choice to Gemini toolConfig.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function convertToolChoiceToGemini(toolChoice: any): any | undefined {
  if (!toolChoice) return undefined;

  if (toolChoice === 'auto') {
    return { functionCallingConfig: { mode: 'AUTO' } };
  }
  if (toolChoice === 'required') {
    return { functionCallingConfig: { mode: 'ANY' } };
  }
  if (typeof toolChoice === 'object' && toolChoice.function?.name) {
    return {
      functionCallingConfig: {
        mode: 'ANY',
        allowedFunctionNames: [toolChoice.function.name],
      },
    };
  }

  return undefined;
}

// ============ Non-Streaming Chat ============

export interface GeminiChatResult {
  usage?: unknown;
  credentialId?: string | null;
  content: string;
  totalTokens: number;
}

/**
 * Non-streaming chat completion via Gemini SDK.
 * Used by: llm-client.ts (internal services), llm-utils.ts (callLLMForJson)
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function callGeminiChat(
  model: string,
  messages: any[],
  options?: {
    temperature?: number;
    maxTokens?: number;
    responseSchema?: object;
    systemPrompt?: string;
    /** Thinking config for Gemini 2.5 reasoning models. thinkingBudget: -1 = auto. */
    thinkingConfig?: { thinkingBudget?: number; thinkingLevel?: string };
  },
): Promise<GeminiChatResult> {
  const client = await getGeminiClient();
  const cleanModel = stripGeminiPrefix(model);

  const { systemInstruction, contents } = convertMessagesToGemini(messages);
  const effectiveSystemInstruction = options?.systemPrompt || systemInstruction;

  const config: Record<string, unknown> = {
    maxOutputTokens: options?.maxTokens ?? 4096,
  };

  if (options?.temperature !== undefined) {
    config.temperature = options.temperature;
  }

  if (options?.responseSchema) {
    config.responseSchema = options.responseSchema;
  }

  // Gemini 2.5 thinking models: enable thinking with auto budget.
  if (options?.thinkingConfig) {
    config.thinkingConfig = options.thinkingConfig;
  }

  const response = await client.models.generateContent({
    model: cleanModel,
    contents,
    config: {
      abortSignal: getRequestContext().generation?.signal,
      ...config,
      ...(effectiveSystemInstruction ? { systemInstruction: { parts: [{ text: effectiveSystemInstruction }] } } : {}),
    } as any,
  });

  const finish = response.candidates?.[0]?.finishReason;
  if (finish !== 'STOP' || !response.text?.trim()) {
    throw Object.assign(new Error('Gemini did not return a complete text response.'), {
      code: 'INCOMPLETE_OUTPUT', finishReason: finish, recoverable: false, usage: response.usageMetadata,
    });
  }
  const text = response.text;
  const totalTokens = response.usageMetadata?.totalTokenCount || 0;

  return { content: text, totalTokens, usage: response.usageMetadata, credentialId: clientCredentialId(client) };
}

// ============ Streaming Chat ============

const FIRST_CHUNK_TIMEOUT_MS = 120_000;

export interface GeminiStreamResult {
  finishReason: string;
  content: string | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tool_calls: { id: string; type: 'function'; function: { name: string; arguments: string } }[] | undefined;
  thinkingContent: string | null;
  usage?: unknown;
  totalTokens: number;
}

/**
 * Streaming chat completion via Gemini SDK.
 * Returns the same shape as streamOneCompletion() for compatibility
 * with the generateResponseWithTools() tool call loop.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function streamGeminiCompletion(
  model: string,
  messages: any[],
  options?: {
    temperature?: number;
    maxTokens?: number;
    tools?: any[];
    toolChoice?: any;
    systemPrompt?: string;
    thinkingConfig?: { thinkingBudget?: number; thinkingLevel?: string };
    responseSchema?: object;
    onChunk?: (text: string) => void;
    onThinkingChunk?: (text: string) => void;
    interChunkTimeoutMsOverride?: number;
    firstChunkTimeoutMsOverride?: number;
  },
): Promise<GeminiStreamResult> {
  const client = await getGeminiClient();
  const cleanModel = stripGeminiPrefix(model);

  const { systemInstruction, contents } = convertMessagesToGemini(messages);
  const effectiveSystemInstruction = options?.systemPrompt || systemInstruction;

  const geminiTools = convertToolsToGemini(options?.tools);
  const geminiToolConfig = convertToolChoiceToGemini(options?.toolChoice);

  // Import streaming config lazily to avoid circular deps
  const { getStreamingConfigMs } = await import('@/lib/streaming/utils');
  const streamingConfig = await getStreamingConfigMs();
  const interChunkTimeoutMs = options?.interChunkTimeoutMsOverride ?? streamingConfig.TOOL_TIMEOUT_MS;
  const firstChunkTimeoutMs = options?.firstChunkTimeoutMsOverride ?? FIRST_CHUNK_TIMEOUT_MS;

  const controller = new AbortController();
  const stop = getRequestContext().generation?.signal;
  stop?.throwIfAborted();
  const signal = stop ? AbortSignal.any([controller.signal, stop]) : controller.signal;
  const replay: GeminiPart[] = [];
  let finishReason = '';
  let wasAborted = false;

  let timeoutId: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    console.warn(`[Gemini] Streaming timed out waiting for first chunk`, { model: cleanModel });
    wasAborted = true;
    controller.abort();
  }, firstChunkTimeoutMs);

  const resetTimeout = () => {
    if (timeoutId) clearTimeout(timeoutId);
    timeoutId = setTimeout(() => {
      console.warn(`[Gemini] Streaming timed out between chunks`, { model: cleanModel });
      wasAborted = true;
      controller.abort();
    }, interChunkTimeoutMs);
  };

  let content = '';
  let thinkingContent = '';
  let streamUsage: unknown;
  let streamTotalTokens = 0;
  const toolCallMap = new Map<number, { id: string; name: string; arguments: string }>();

  // Build generation config
  const config: Record<string, unknown> = {
    ...(options?.temperature !== undefined && { temperature: options.temperature }),
    maxOutputTokens: options?.maxTokens ?? 4096,
  };

  if (effectiveSystemInstruction) {
    config.systemInstruction = { parts: [{ text: effectiveSystemInstruction }] } as any;
  }

  if (options?.thinkingConfig) {
    config.thinkingConfig = options.thinkingConfig;
  }

  if (options?.responseSchema) {
    config.responseSchema = options.responseSchema;
  }

  try {
    const stream = await client.models.generateContentStream({
      model: cleanModel,
      contents,
      config: {
        ...config,
        abortSignal: signal,
        ...(geminiTools ? { tools: geminiTools } : {}),
        ...(geminiToolConfig ? { toolConfig: geminiToolConfig } : {}),
      } as any,
    });

    for await (const chunk of stream) {
      resetTimeout();

      if (chunk.usageMetadata?.totalTokenCount) {
        streamUsage = chunk.usageMetadata;
        streamTotalTokens = chunk.usageMetadata.totalTokenCount;
      }

      if (chunk.promptFeedback?.blockReason) finishReason = 'BLOCKED';
      const candidates = chunk.candidates;
      if (!candidates || candidates.length === 0) continue;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const candidate of candidates as any[]) {
        if (candidate.finishReason && (!finishReason || finishReason === 'STOP')) finishReason = candidate.finishReason;
        const parts = candidate.content?.parts;
        if (!parts) continue;

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        for (const part of parts as any[]) {
          replay.push(part);
          if (part.thought) {
            const text = typeof part.thought === 'string' ? part.thought : part.text;
            if (text) {
              thinkingContent += text;
              options?.onThinkingChunk?.(text);
            }
          } else if (part.text) {
            content += part.text;
            options?.onChunk?.(part.text);
          }

          if (part.functionCall) {
            const fc = part.functionCall;
            if (!fc.name?.trim() || (fc.args != null && (typeof fc.args !== 'object' || Array.isArray(fc.args))) ||
                (fc.id && [...toolCallMap.values()].some(call => call.id === fc.id))) {
              throw Object.assign(new Error('Invalid Gemini tool call. No tool in this batch ran.'),
                { code: 'INVALID_TOOL_STREAM', recoverable: false, usage: streamUsage });
            }
            const idx = toolCallMap.size;
            toolCallMap.set(idx, {
              id: fc.id || 'call_' + crypto.randomUUID(),
              name: fc.name || '',
              arguments: JSON.stringify(fc.name === 'pptx_gen' ? decodeGeminiDeck(fc.args ?? {}) : fc.args ?? {}),
            });
          }
        }
      }
    }

    if (wasAborted) {
      throw new Error(
        `Gemini streaming timeout (model: ${cleanModel}). The model may be unresponsive.`
      );
    }
    if (finishReason !== 'STOP' || (!content.trim() && !toolCallMap.size)) {
      const reason = finishReason === 'STOP' ? 'EMPTY' : finishReason || 'INCOMPLETE';
      console.warn('[Gemini] Incomplete response', { model: cleanModel, reason, totalTokens: streamTotalTokens });
      throw Object.assign(new Error('Gemini response was incomplete (' + reason + '). No tool in this batch ran.'), {
        code: 'INCOMPLETE_OUTPUT', finishReason: reason, usage: streamUsage, recoverable: false,
      });
    }
  } catch (error) {
    const failure = wasAborted ? new Error('Gemini streaming timeout.', { cause: error }) : error;
    if (replay.length) throw Object.assign(new Error(failure instanceof Error ? failure.message : 'Gemini stream interrupted',
      { cause: failure }), { outputStarted: true, usage: streamUsage, finishReason });
    throw failure;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }

  const tool_calls = toolCallMap.size > 0
    ? [...toolCallMap.values()].map(tc => ({
        id: tc.id,
        type: 'function' as const,
        function: { name: tc.name, arguments: tc.arguments },
      }))
    : undefined;

  if (tool_calls) nativeParts.set(tool_calls[0], replay);
  return {
    finishReason,
    content: content || null,
    tool_calls,
    thinkingContent: thinkingContent || null,
    usage: streamUsage, totalTokens: streamTotalTokens,
  };
}

// ============ Embeddings ============

/**
 * Create embeddings directly via Gemini SDK.
 * Returns 768-dimensional vectors.
 *
 * IMPORTANT: Gemini embeddings (768d) are incompatible with existing
 * Qdrant collections (3072d). Use dimension-suffixed collections
 * (policy_{slug}_768) or keep OpenAI as primary embedding provider.
 */
export async function createGeminiEmbedding(text: string): Promise<number[]> {
  const client = await getGeminiClient();

  const response = await client.models.embedContent({
    model: 'text-embedding-004',
    contents: [{ parts: [{ text }] }],
  });

  return response.embeddings?.[0]?.values ?? [];
}

export async function createGeminiEmbeddings(texts: string[]): Promise<number[][]> {
  const client = await getGeminiClient();

  const response = await client.models.embedContent({
    model: 'text-embedding-004',
    contents: texts.map(text => ({ parts: [{ text }] })),
  });

  return (response.embeddings?.map(e => e.values ?? []).filter(v => v.length > 0) ?? []);
}

/**
 * Check if an embedding model ID belongs to Gemini.
 */
export function isGeminiEmbeddingModel(model: string): boolean {
  return model === 'text-embedding-004'
    || model === 'gemini-embedding'
    || (model.startsWith('gemini') && model.includes('embed'));
}
