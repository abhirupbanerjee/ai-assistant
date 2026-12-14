/**
 * POST /api/browser-sessions/[id]/input — forward human input events to the
 * worker during an active takeover.
 *
 * Owner-only (requireOwnedSession), same-origin only. The event set is a small
 * validated whitelist; the worker re-verifies takeover state + epoch at
 * dispatch time and rejects late events after handback. Input payloads are
 * never logged or persisted.
 */

import { updateBrowserSession } from '@/lib/db/compat';
import { NextRequest, NextResponse } from 'next/server';
import { getBrowserWorkerClient } from '@/lib/browser/client';
import type { BrowserInputEvent } from '@/types/browser';
import { isSameOrigin, requireOwnedSession, toErrorResponse } from '../../_helpers';

interface RouteParams {
  params: Promise<{ id: string }>;
}

const INPUT_KEYS = new Set(['Backspace', 'Tab', 'Enter', 'Shift+Tab']);
const MAX_EVENTS = 50;
const MAX_TEXT = 4096;

function num(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isValidInputEvent(e: unknown): e is BrowserInputEvent {
  if (!e || typeof e !== 'object') return false;
  const ev = e as Record<string, unknown>;
  switch (ev.type) {
    case 'click':
      return num(ev.x) && num(ev.y);
    case 'scroll':
      return num(ev.x) && num(ev.y) && num(ev.deltaX) && num(ev.deltaY);
    case 'type':
    case 'paste':
      return typeof ev.text === 'string' && ev.text.length <= MAX_TEXT;
    case 'key':
      return INPUT_KEYS.has(ev.key as string);
    default:
      return false;
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const { id } = await params;
    await requireOwnedSession(id, 'input');

    if (!isSameOrigin(request)) {
      return NextResponse.json(
        { error: 'Cross-origin input is not allowed', code: 'ORIGIN_MISMATCH' },
        { status: 403 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const events = Array.isArray(body.events) ? body.events : null;
    const epoch = typeof body.epoch === 'number' ? body.epoch : null;

    if (!events || epoch === null || events.length === 0 || events.length > MAX_EVENTS) {
      return NextResponse.json(
        { error: `events (1..${MAX_EVENTS}) and epoch are required`, code: 'VALIDATION_ERROR' },
        { status: 400 }
      );
    }
    if (!events.every(isValidInputEvent)) {
      return NextResponse.json(
        { error: 'Malformed input event', code: 'VALIDATION_ERROR' },
        { status: 400 }
      );
    }

    const result = await getBrowserWorkerClient().sendInput(id, events as BrowserInputEvent[], epoch);
    if (result.accepted) await updateBrowserSession(id, { expiresAt: result.expiresAt });
    return NextResponse.json(result);
  } catch (err) {
    const { status, body } = toErrorResponse(err);
    return NextResponse.json(body, { status });
  }
}
