import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { getThread } from '@/lib/threads';
import { updateThreadModel, getThreadById } from '@/lib/db/compat';
import { getChatModels, threadSelection } from '@/lib/chat-models';
import { supportsInternalCompletionModel } from '@/lib/llm-client';
import type { ApiError } from '@/types';

interface RouteParams {
  params: Promise<{ threadId: string }>;
}

/**
 * GET /api/threads/[threadId]/model
 *
 * Get current model configuration for a thread
 * Returns: current override, effective model, and available models
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json<ApiError>(
        { error: 'Unauthorized', code: 'AUTH_REQUIRED' },
        { status: 401 }
      );
    }

    const { threadId } = await params;

    // Use getThread which handles ownership verification internally
    const thread = await getThread(user.id, threadId);
    if (!thread) {
      return NextResponse.json<ApiError>(
        { error: 'Thread not found', code: 'NOT_FOUND' },
        { status: 404 }
      );
    }

    // Get the raw thread data for selected_model field
    const dbThread = await getThreadById(threadId);

    const availableModels = await getChatModels();
    const defaults=await (await import('@/lib/db/compat/threads')).projectDefaults(threadId);
    return NextResponse.json({
      threadId,
      ...threadSelection(dbThread?.selected_model || defaults?.model || null, availableModels),
      selectedModel: dbThread?.selected_model ?? null,
      projectDefaults: defaults,
      availableModels: availableModels.map(model => ({ ...model,
        strictSourceCompatible: supportsInternalCompletionModel(model.id) })),
    });
  } catch (error) {
    console.error('[API] Error getting thread model:', error);
    return NextResponse.json<ApiError>(
      { error: 'Failed to get thread model', code: 'SERVICE_ERROR' },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/threads/[threadId]/model
 *
 * Update thread's model selection
 * Body: { modelId: string | null }
 *   - NULL = reset to global default
 *   - string = set specific model override
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json<ApiError>(
        { error: 'Unauthorized', code: 'AUTH_REQUIRED' },
        { status: 401 }
      );
    }

    const { threadId } = await params;

    // Use getThread which handles ownership verification internally
    const thread = await getThread(user.id, threadId);
    if (!thread) {
      return NextResponse.json<ApiError>(
        { error: 'Thread not found', code: 'NOT_FOUND' },
        { status: 404 }
      );
    }

    const body = await request.json();
    const { modelId } = body;

    const choice = threadSelection(modelId || null, await getChatModels());
    if (!choice.effectiveModelValid || (modelId != null && typeof modelId !== 'string')) {
      return NextResponse.json<ApiError>(
        { error: 'Choose a model on an enabled route.', code: 'VALIDATION_ERROR' },
        { status: 400 }
      );
    }

    // Update thread model
    const success = await updateThreadModel(threadId, modelId || null);

    if (!success) {
      return NextResponse.json<ApiError>(
        { error: 'Failed to update thread model', code: 'SERVICE_ERROR' },
        { status: 500 }
      );
    }

    return NextResponse.json({ success: true, threadId, ...choice });
  } catch (error) {
    console.error('[API] Error updating thread model:', error);
    return NextResponse.json<ApiError>(
      { error: 'Failed to update thread model', code: 'SERVICE_ERROR' },
      { status: 500 }
    );
  }
}
