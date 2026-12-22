/**
 * Single Enabled Model API
 *
 * GET    - Get model details
 * PUT    - Update model (display name, default, enabled)
 * DELETE - Remove model
 *
 * Uses [...id] catch-all to handle model IDs that contain slashes
 * (e.g. fireworks/minimax-m2p5 → params.id = ['fireworks', 'minimax-m2p5'])
 */

import { ClaudeCompatibilityError } from '@/lib/services/claude-compatibility';
import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import {
  getEnabledModel,
  updateEnabledModel,
  deleteEnabledModel,
  type UpdateEnabledModelInput,
} from '@/lib/db/compat/enabled-models';
import { getChatModels } from '@/lib/chat-models';
import { setLlmSettings, getLlmSettings, getLlmFallbackSettings } from '@/lib/db/compat/config';
import type { ApiError } from '@/types';

interface RouteParams {
  params: Promise<{ id: string[] }>;
}

function resolveId(idParts: string[]): string {
  return idParts.join('/');
}

// GET /api/admin/llm/models/[...id]
export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const user = await getCurrentUser();
    if (!user?.isAdmin) {
      return NextResponse.json<ApiError>(
        { error: 'Admin access required', code: 'ADMIN_REQUIRED' },
        { status: 403 }
      );
    }

    const { id: idParts } = await params;
    const id = resolveId(idParts);
    const model = await getEnabledModel(id);

    if (!model) {
      return NextResponse.json<ApiError>(
        { error: 'Model not found', code: 'NOT_FOUND' },
        { status: 404 }
      );
    }

    return NextResponse.json({ model });
  } catch (error) {
    console.error('[Enabled Model] GET error:', error);
    return NextResponse.json<ApiError>(
      {
        error: 'Failed to fetch model',
        code: 'SERVICE_ERROR',
        details: error instanceof Error ? error.message : undefined,
      },
      { status: 500 }
    );
  }
}

// PUT /api/admin/llm/models/[...id]
export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const user = await getCurrentUser();
    if (!user?.isAdmin) {
      return NextResponse.json<ApiError>(
        { error: 'Admin access required', code: 'ADMIN_REQUIRED' },
        { status: 403 }
      );
    }

    const { id: idParts } = await params;
    const id = resolveId(idParts);
    const body = await request.json() as UpdateEnabledModelInput;

    if (body.isDefault && (body.enabled === false || !(await getChatModels()).some(m => m.id === id))) {
      return NextResponse.json({ error: 'Choose an active default on an enabled route.' }, { status: 400 });
    }
    if (body.enabled === false || body.toolCapable === false || body.visionCapable === false) {
      if ((await getLlmFallbackSettings()).universalFallback === id ||
          (body.enabled === false && (await getEnabledModel(id))?.isDefault)) {
        return NextResponse.json({ error: 'Select a replacement default or fallback first.' }, { status: 409 });
      }
    }
    const model = await updateEnabledModel(id, body);

    if (!model) {
      return NextResponse.json<ApiError>(
        { error: 'Model not found', code: 'NOT_FOUND' },
        { status: 404 }
      );
    }

    // Sync llm-settings.model when a new default is set
    if (body.isDefault) {
      try {
        const current = await getLlmSettings();
        if (current.model !== id) {
          await setLlmSettings({ model: id }, user.email);
        }
      } catch (err) {
        console.warn('[Enabled Model] Failed to sync llm-settings.model:', err);
      }
    }

    return NextResponse.json({ model });
  } catch (error) {
    if (error instanceof ClaudeCompatibilityError) {
      const rejected = error.check.status === 'rejected';
      return NextResponse.json<ApiError>(
        { error: error.message, code: rejected ? 'VALIDATION_ERROR' : 'SERVICE_ERROR' },
        { status: rejected ? 422 : 503 },
      );
    }
    console.error('[Enabled Model] PUT error:', error);
    return NextResponse.json<ApiError>(
      {
        error: 'Failed to update model',
        code: 'SERVICE_ERROR',
        details: error instanceof Error ? error.message : undefined,
      },
      { status: 500 }
    );
  }
}

// DELETE /api/admin/llm/models/[...id]
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const user = await getCurrentUser();
    if (!user?.isAdmin) {
      return NextResponse.json<ApiError>(
        { error: 'Admin access required', code: 'ADMIN_REQUIRED' },
        { status: 403 }
      );
    }

    const { id: idParts } = await params;
    const id = resolveId(idParts);
    if ((await getEnabledModel(id))?.isDefault || (await getLlmFallbackSettings()).universalFallback === id) {
      return NextResponse.json({ error: 'Select a replacement default or fallback first.' }, { status: 409 });
    }
    const deleted = await deleteEnabledModel(id);

    if (!deleted) {
      return NextResponse.json<ApiError>(
        { error: 'Model not found', code: 'NOT_FOUND' },
        { status: 404 }
      );
    }

    return NextResponse.json({ message: 'Model removed successfully' });
  } catch (error) {
    console.error('[Enabled Model] DELETE error:', error);
    return NextResponse.json<ApiError>(
      {
        error: 'Failed to remove model',
        code: 'SERVICE_ERROR',
        details: error instanceof Error ? error.message : undefined,
      },
      { status: 500 }
    );
  }
}
