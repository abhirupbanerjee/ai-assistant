import { NextRequest, NextResponse } from 'next/server';
import {readChatRun} from '@/lib/chat-runs/store';
import {getReadyDb} from '@/lib/db/kysely';
import {getUserId} from '@/lib/users';
import { pendingHtml } from '@/lib/docgen/html/recovery';
import { resolveUserOrganizationId } from '@/lib/org-membership';
import { getCurrentUser } from '@/lib/auth';
import { getThread, deleteThread } from '@/lib/threads';
import { getTaskPlansByThread } from '@/lib/db/compat/task-plans';
import type { DeleteThreadResponse, ApiError } from '@/types';
import { editThread, parseThreadEdit, threadEditor, ThreadEditError } from '@/lib/db/compat/thread-edit';

interface RouteParams {
  params: Promise<{ threadId: string }>;
}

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
    if (request.nextUrl.searchParams.get('edit') === '1') {
      const owner = await getUserId(user.id);
      if (!owner) return NextResponse.json({ error: 'Chat not found.' }, { status: 404 });
      const data = await threadEditor(await getReadyDb(), owner, threadId);
      return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    const thread = await getThread(user.id, threadId);

    if (!thread) {
      return NextResponse.json<ApiError>(
        { error: 'Thread not found', code: 'NOT_FOUND' },
        { status: 404 }
      );
    }

    // Get task plans for this thread (most recent completed/active plan for autonomous mode)
    const taskPlans = await getTaskPlansByThread(threadId);
    const completedPlan = taskPlans.find(p =>
      p.status === 'completed' || p.status === 'failed' || p.status === 'active'
    );

    const last = thread.messages.at(-1);
    const org = await resolveUserOrganizationId(user);
    const owner = await getUserId(user.id);
    const chatRun = owner ? await readChatRun(await getReadyDb(), {thread:threadId,user:owner,org},
      undefined,last?.role==='user'?last.id:undefined) : null;
    const htmlResume = last?.role === 'user'
      ? await pendingHtml(threadId,last.id,org) : null;
    return NextResponse.json({
      ...thread,
      htmlResume,
      chatRun,
      taskPlan: completedPlan || null,
    }, {headers:{'Cache-Control':'private, no-store'}});
  } catch (error) {
    if (error instanceof ThreadEditError) return editError(error);
    console.error('Get thread error:', error);
    return NextResponse.json<ApiError>(
      { error: 'Failed to get thread', code: 'SERVICE_ERROR' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json<ApiError>(
        { error: 'Unauthorized', code: 'AUTH_REQUIRED' },
        { status: 401 }
      );
    }

    const { threadId } = await params;

    const result = await deleteThread(user.id, threadId);

    if (!result) {
      return NextResponse.json<ApiError>(
        { error: 'Thread not found', code: 'NOT_FOUND' },
        { status: 404 }
      );
    }

    return NextResponse.json<DeleteThreadResponse>({
      success: true,
      deleted: {
        threadId,
        messageCount: result.messageCount,
        uploadCount: result.uploadCount,
      },
    });
  } catch (error) {
    console.error('Delete thread error:', error);
    return NextResponse.json<ApiError>(
      { error: 'Failed to delete thread', code: 'SERVICE_ERROR' },
      { status: 500 }
    );
  }
}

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
    const input = parseThreadEdit(await request.json().catch(() => null));
    const owner = await getUserId(user.id);
    if (!owner) return NextResponse.json({ error: 'Chat not found.' }, { status: 404 });
    return NextResponse.json(await editThread(await getReadyDb(), owner, threadId, input));
  } catch (error) {
    if (error instanceof ThreadEditError) return editError(error);
    console.error('Update thread error:', error);
    return NextResponse.json<ApiError>(
      { error: 'Failed to update thread', code: 'SERVICE_ERROR' },
      { status: 500 }
    );
  }
}

function editError(error: ThreadEditError) {
  const codes = { 400: 'VALIDATION_ERROR', 403: 'ACCESS_DENIED', 404: 'NOT_FOUND', 409: 'CONFLICT' };
  return NextResponse.json({ error: error.message, code: codes[error.status] }, { status: error.status });
}
