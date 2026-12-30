import {validAttempt} from '@/lib/chat-stop';
import {claimChatRun, type ChatRun} from '@/lib/chat-runs/store';
import {getReadyDb} from '@/lib/db/kysely';
import { presentationAuthorForTurn } from '@/lib/pptxgen/author-model';
import {deckTask} from '@/lib/pptxgen/turn';
import { readEffort } from '@/lib/effort';
import { NextRequest, NextResponse } from 'next/server';
import { strictChatGate } from '@/lib/connectors/strict-chat';
import { v4 as uuidv4 } from 'uuid';
import { getCurrentUser } from '@/lib/auth';
import { getUserByEmail, getThreadModelChoice, getProcessingDocumentsByCategory } from '@/lib/db/compat';
import { rateLimitMiddleware } from '@/lib/rate-limiter';
import { ragQuery } from '@/lib/rag';
import { getThread, addMessage, getMessages, getUploadPaths, getThreadCategorySlugsForQuery } from '@/lib/threads';
import {
  assemblePersonalMemoryContext,
  processConversationForMemory,
} from '@/lib/memory';
import { retrieveCategoryMemory } from '@/lib/category-memory';
import { runCategoryMemoryCandidateLearning } from '@/lib/category-memory-learning';
import {
  countTokens,
  updateThreadTokenCount,
  shouldSummarize,
  summarizeThread,
  getThreadSummary,
  formatSummaryForContext,
} from '@/lib/summarization';
import { getMemorySettings, getSummarizationSettings } from '@/lib/db/compat';
import { chatBrowser } from '@/lib/browser/policy';
import { ResearchTurn } from '@/lib/tools/research-turn';
import { publicResearch } from '@/lib/browser/routing';
import { runWithContextAsync } from '@/lib/request-context';
import { resolveUserOrganizationId } from '@/lib/org-membership';
import {
  buildModelsToTry,
  withModelFallback,
  LlmFallbackError,
} from '@/lib/llm-fallback';
import { AUTO_MODEL_SENTINEL } from '@/lib/constants';
import { selectBestModel, isAutoSentinel } from '@/lib/auto-model-selector';
import type { Message, ChatRequest, ChatResponse, ApiError } from '@/types';

export async function POST(request: NextRequest) {
  let run:ChatRun | undefined;
  try {
    // Rate limit: 30 requests per 60 seconds per IP
    const rateLimitResponse = rateLimitMiddleware(request, { maxRequests: 30, windowMs: 60_000 });
    if (rateLimitResponse) {
      return rateLimitResponse;
    }

    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json<ApiError>(
        { error: 'Unauthorized', code: 'AUTH_REQUIRED' },
        { status: 401 }
      );
    }

    const body = await request.json() as ChatRequest;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'INVALID_JSON', code: 'INVALID_JSON' }, { status: 400 });
    const strictResponse = await strictChatGate(request, body as unknown as Record<string, unknown>, false, {}, true);
    if (strictResponse) return strictResponse;
    const { message, threadId, activeCategoryId } = body;
    const {webSearchEnabled, selectedBrowser, desktopGrant, browserSessionId, error: browserError} = await chatBrowser(body);
    if (browserError) return NextResponse.json({error:browserError,code:'FEATURE_DISABLED'}, {status:403});

    if (!message || typeof message !== 'string') {
      return NextResponse.json<ApiError>(
        { error: 'Message is required', code: 'VALIDATION_ERROR' },
        { status: 400 }
      );
    }

    if (!threadId || typeof threadId !== 'string') {
      return NextResponse.json<ApiError>(
        { error: 'Thread ID is required', code: 'VALIDATION_ERROR' },
        { status: 400 }
      );
    }

    // Verify thread ownership
    const thread = await getThread(user.id, threadId);
    if (!thread) {
      return NextResponse.json<ApiError>(
        { error: 'Thread not found', code: 'NOT_FOUND' },
        { status: 404 }
      );
    }

    // Get user from database for memory
    const dbUser = await getUserByEmail(user.email);
    // Resolve the session user's organization server-side for tenancy.
    const organizationId = await resolveUserOrganizationId(user);
    if (!dbUser) return new Response(null,{status:403});
    const claimed = await claimChatRun(await getReadyDb(),{
      thread:threadId,user:dbUser.id,org:organizationId,submission:validAttempt(body.submissionId) ? body.submissionId : uuidv4(),
    },body);
    if (!claimed) return new Response(null,{status:409});
    run=claimed;
    const memorySettings = await getMemorySettings();
    const summarizationSettings = await getSummarizationSettings();

    // Create user message
    const userMessage: Message = {
      id: uuidv4(),
      role: 'user',
      content: message,
      timestamp: new Date(),
    };

    // Save user message
    await addMessage(user.id, threadId, userMessage, run.accept);

    // Track user message tokens
    const userTokens = countTokens(message);
    await updateThreadTokenCount(threadId, userTokens);

    // Get conversation history (dynamic based on settings)
    // Get more messages than needed to allow for dynamic context management
    const conversationHistory = await getMessages(user.id, threadId, 50);

    // Get thread categories for category-based search
    const categorySlugs = await getThreadCategorySlugsForQuery(threadId);
    console.log('[Chat API] Thread categories:', { threadId, categorySlugs });

    // Thread category IDs are server-derived. Never retrieve category memory
    // from an unverified client activeCategoryId. Fall back to the thread's
    // first category when the client did not send one.
    const categoryIds = thread.categories?.map(c => c.id) || [];
    const verifiedCategoryId = activeCategoryId && categoryIds.includes(activeCategoryId)
      ? activeCategoryId
      : (categoryIds[0] ?? null);

    const personalMemory = await assemblePersonalMemoryContext({
      surface: 'main-chat',
      userId: dbUser?.id ?? null,
      query: message,
    });
    const categoryMemory = verifiedCategoryId && dbUser
      ? await retrieveCategoryMemory({ userId: dbUser.id, role: dbUser.role, categoryId: verifiedCategoryId, query: message })
      : { promptContext: '' };
    const memoryContext = [personalMemory.promptContext, categoryMemory.promptContext].filter(Boolean).join('\n\n');

    // Get thread summary context if available
    let summaryContext = '';
    const existingSummary = await getThreadSummary(threadId);
    if (existingSummary) {
      summaryContext = formatSummaryForContext(existingSummary.summary);
    }

    // Get user uploaded documents
    const uploadPaths = await getUploadPaths(user.id, threadId);

    // Create message ID for context (used by autonomous tools)
    const assistantMessageId = uuidv4();

    // Resolve effective model for this thread (may be AUTO_MODEL_SENTINEL)
    const modelChoice = await getThreadModelChoice(threadId);
    let effectiveModel = modelChoice?.effectiveModel ?? null;

    // ── Resolve Auto model selection ──
    // Non-streaming route doesn't handle images, so hasImages is always false.
    const autoDeckModel=isAutoSentinel(effectiveModel);
    if (autoDeckModel) {
      try {
        const estimatedTokens = countTokens(message)
          + conversationHistory.reduce((sum, m) => sum + countTokens(m.content || ''), 0);
        const picked = await runWithContextAsync({ organizationId: organizationId ?? undefined }, () => selectBestModel({
          userMessage: message,
          categoryIds,
          hasImages: false,
          estimatedTokens,
        }));
        effectiveModel = picked.modelId;
        const autoMsg = picked.reason === 'best_score' && picked.dominantFactor
          ? `Auto-selected ${picked.displayName} (best ${picked.dominantFactor})`
          : `Auto-selected ${picked.displayName} (${picked.reason.replace(/_/g, ' ')})`;
        console.log(`[Chat API] ${autoMsg}`);
      } catch (err) {
        // Auto selection failed — fall back to global default
        console.error('[Chat API] Auto model selection failed, falling back to default:', err);
        const { getChatModels } = await import('@/lib/chat-models');
        const defaultModel = (await getChatModels()).find(m => m.isDefault);
        effectiveModel = defaultModel?.id || null;
      }
    }

    if (!effectiveModel) {
      return NextResponse.json({ error: 'Choose a model on an enabled route.' }, { status: 503 });
    }

    // Build models to try based on capabilities
    // Non-streaming route doesn't handle images, so no vision requirement
    const researchTurn = new ResearchTurn(message, { chat: true });
    if (webSearchEnabled && publicResearch(message)) {
      const { getWebSearchConfig } = await import('@/lib/db/compat/tool-config');
      researchTurn.configure((await getWebSearchConfig()).config);
    }
    const scope = { userMessage: message, researchTurn, organizationId: organizationId ?? undefined, modelCredentialTags: new Map<string, string>() };
    const deckAuthor = await runWithContextAsync(scope,
      () => presentationAuthorForTurn(message, conversationHistory.slice(0, -1), categoryIds,
        !!modelChoice?.selectedModel && !autoDeckModel));
    if(deckTask(message))console.info('[Presentation] selection',{entry:'chat',auto:autoDeckModel,model:deckAuthor ?? effectiveModel});
    const { models: modelsToTry, capabilitySwitch } = await runWithContextAsync(scope, () => buildModelsToTry(
      deckAuthor ?? effectiveModel,
      false,           // No vision requirement (images handled by streaming route)
      true             // Tools are enabled
    ));

    // Handle edge case: no models available
    if (modelsToTry.length === 0) {
      return NextResponse.json<ApiError>(
        {
          error: 'No LLM models available. Please contact your administrator.',
          code: 'NO_MODELS_AVAILABLE',
        },
        { status: 503 }
      );
    }

    // Track which model was used
    let usedModel: string = modelsToTry[0];
    const modelSwitches = capabilitySwitch ? [capabilitySwitch] : [];

    // Run RAG query with context for autonomous tools and automatic fallback
    // Context allows tools like doc_gen to know the threadId/categoryId
    let ragResult: Awaited<ReturnType<typeof ragQuery>>;
    let fallbackSafe = true;

    try {
      const fallbackResult = await runWithContextAsync(scope, () => withModelFallback({
        modelsToTry, refreshBackups: true,
        canFallback: () => fallbackSafe && !run?.signal.aborted,
        execute: (model) =>
          runWithContextAsync(
            {
              threadId,
              messageId: assistantMessageId,
              generation: run,
              effort: { mode: readEffort('effortMode' in body ? body.effortMode : undefined, 'thinkingEnabled' in body ? body.thinkingEnabled : undefined), task: message },
              browserMode: selectedBrowser,
              webSearchEnabled,
              browserSessionId,
              projectOwner: dbUser?.id,
              browserUserId: dbUser?.id,
              browserEvidence: new Map(),
              userMessage: message,
              desktopGrant,
              categoryIds: categoryIds,
              userId: user.id,
              organizationId: organizationId ?? undefined,
            },
            () =>
              ragQuery(
                message,
                conversationHistory.slice(0, -1), // Exclude the message we just added
                uploadPaths,
                categorySlugs.length > 0 ? categorySlugs : undefined,
                memoryContext,
                summaryContext,
                model, // Pass model for fallback support
                () => { fallbackSafe = false; }
              )
          ),
        context: { threadId, userId: user.id },
      }));
      modelSwitches.push(...fallbackResult.switches);
      ragResult = fallbackResult.result;
      usedModel = fallbackResult.usedModel;
    } catch (error) {
      if (error instanceof LlmFallbackError) {
        return NextResponse.json<ApiError>(
          {
            error: error.message,
            code: error.code,
          },
          { status: error.recoverable ? 503 : 500 }
        );
      }
      throw error;
    }

    const { answer, sources, generatedDocuments, generatedImages, visualizations, userDocErrors } = ragResult;

    // BUG FIX (#2 — Async Processing Race): Check if any documents in the thread's
    // categories (or global docs) are still being processed. If so, include their
    // filenames in the response so the frontend can warn the user that their
    // document isn't ready yet.
    let processingDocuments: string[] = [];
    try {
      processingDocuments = await getProcessingDocumentsByCategory(categoryIds);
      if (processingDocuments.length > 0) {
        console.log('[Chat API] Documents still processing:', processingDocuments);
      }
    } catch (err) {
      console.error('[Chat API] Failed to check processing documents:', err);
    }

    // Create assistant message
    const assistantMessage: Message = {
      id: assistantMessageId,
      role: 'assistant',
      content: answer,
      metadata: { model: usedModel, requestedModel: effectiveModel, modelSwitches },
      sources,
      generatedDocuments,
      generatedImages,
      visualizations,
      timestamp: new Date(),
    };

    // Save assistant message
    await addMessage(user.id, threadId, assistantMessage, run.publish);

    // Track assistant message tokens
    const assistantTokens = countTokens(answer);
    await updateThreadTokenCount(threadId, assistantTokens);

    // Check if summarization is needed (async, non-blocking)
    if (summarizationSettings.enabled && await shouldSummarize(threadId)) {
      // Trigger summarization in background
      summarizeThread(threadId).catch(err => {
        console.error('[Chat API] Background summarization failed:', err);
      });
    }

    // Explicit awaited post-response write-back for durable Personal Memory.
    if (memorySettings.enabled && memorySettings.autoExtractOnThreadEnd && dbUser) {
      // Process with recent conversation
      const recentMessages = conversationHistory.slice(-10).map(m => ({
        role: m.role,
        content: m.content,
      }));
      await processConversationForMemory(dbUser.id, verifiedCategoryId, recentMessages);
    }

    // Explicit awaited Phase 5 post-response hook. This authenticated main-chat
    // route is the only eligible surface; the hook independently re-verifies
    // ownership, exact thread category, and current category access.
    if (dbUser) {
      await runCategoryMemoryCandidateLearning({
        surface: 'main-chat',
        userId: dbUser.id,
        role: dbUser.role,
        threadId,
        categoryId: verifiedCategoryId,
        sourceMessageId: userMessage.id,
        recentMessages: [
          ...conversationHistory.slice(-9).map((item) => ({ role: item.role, content: item.content })),
          { role: 'assistant', content: answer },
        ],
      });
    }

    return NextResponse.json<ChatResponse>({
      message: assistantMessage,
      threadId,
      model: usedModel,
      processingDocuments: processingDocuments.length > 0 ? processingDocuments : undefined,
      userDocErrors,
    });
  } catch (error) {
    console.error('Chat error:', error);
    return NextResponse.json<ApiError>(
      {
        error: 'Failed to process message',
        code: 'SERVICE_ERROR',
        details: error instanceof Error ? error.message : undefined,
      },
      { status: 500 }
    );
  } finally {
    await run?.close().catch(()=>console.warn('[Chat] Could not release turn.'));
  }
}
