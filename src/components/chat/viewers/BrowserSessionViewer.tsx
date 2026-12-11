'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { X, Globe, Hand, RotateCcw, ShieldAlert, Loader2, Keyboard, AlertCircle } from 'lucide-react';
import { useBrowserSessionStream } from '@/hooks/useBrowserSessionStream';
import type { BrowserInputEvent, BrowserSessionState } from '@/types/browser';

interface BrowserSessionViewerProps {
  sessionId: string;
  onClose: () => void;
}

const STATE_STYLES: Record<BrowserSessionState, string> = {
  created: 'bg-gray-600',
  observing: 'bg-emerald-600',
  needs_form_input: 'bg-amber-500',
  takeover: 'bg-blue-600',
  final_confirm: 'bg-orange-600',
  completed: 'bg-emerald-600',
  expired: 'bg-gray-500',
  terminated: 'bg-gray-500',
  error: 'bg-red-600',
};

/** Batching window (ms) for coalescing rapid keystrokes into one dispatch. */
const INPUT_FLUSH_MS = 120;
/** Max events per dispatch (matches the route + worker validation). */
const MAX_EVENTS = 50;

export default function BrowserSessionViewer({ sessionId, onClose }: BrowserSessionViewerProps) {
  const { state, url, title, checkpoint, frameDataUrl, connected } = useBrowserSessionStream(sessionId);
  const [busy, setBusy] = useState<'takeover' | 'resume' | null>(null);
  const [task, setTask] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [frameFocused, setFrameFocused] = useState(false);

  // Takeover epoch: tracked from takeover/resume responses; input dispatches
  // carry it so the worker can reject events from a stale takeover period.
  const epochRef = useRef<number | null>(null);
  const queueRef = useRef<BrowserInputEvent[]>([]);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const frameWrapRef = useRef<HTMLDivElement | null>(null);

  const isTakeover = state === 'takeover';
  const isFinalConfirm = checkpoint === 'final_confirm' || state === 'final_confirm';
  const displayState = state ?? 'created';

  const hostname = (() => {
    try {
      return url ? new URL(url).hostname : null;
    } catch {
      return null;
    }
  })();

  useEffect(() => {
    if (!sessionId) return;
    fetch(`/api/browser-sessions/${encodeURIComponent(sessionId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.session?.task && typeof d.session.task === 'string') setTask(d.session.task);
      })
      .catch(() => {
        /* task is optional display */
      });
  }, [sessionId]);

  const post = async (path: string, action: 'takeover' | 'resume') => {
    setBusy(action);
    setInputError(null);
    try {
      const res = await fetch(`/api/browser-sessions/${encodeURIComponent(sessionId)}${path}`, {
        method: 'POST',
      });
      if (res.ok) {
        const d = (await res.json()) as { state?: string; checkpoint?: string | null };
        if (action === 'takeover' && d.state === 'takeover') {
          // The takeover response does not carry the epoch; fetch the session
          // snapshot state via the next input dispatch rejection if needed.
          // Epoch starts unknown; the first dispatch validates it server-side.
          epochRef.current = null;
        }
        if (action === 'resume') {
          epochRef.current = null;
        }
      }
    } catch {
      /* the SSE stream will reconcile state */
    } finally {
      setBusy(null);
    }
  };

  /** Map a viewer click to page-image coordinates, ignoring letterbox space. */
  const mapClickToPage = useCallback((clientX: number, clientY: number): { x: number; y: number } | null => {
    const img = imgRef.current;
    if (!img) return null;
    const rect = img.getBoundingClientRect();
    // object-contain letterboxes inside the rect; compute the actual rendered
    // image box from the natural aspect ratio and ignore clicks outside it.
    const natural = img.naturalWidth;
    const naturalH = img.naturalHeight;
    if (!natural || !naturalH) return null;
    const scale = Math.min(rect.width / natural, rect.height / naturalH);
    const renderedW = natural * scale;
    const renderedH = naturalH * scale;
    const offsetX = (rect.width - renderedW) / 2;
    const offsetY = (rect.height - renderedH) / 2;
    const xInImage = clientX - rect.left - offsetX;
    const yInImage = clientY - rect.top - offsetY;
    if (xInImage < 0 || yInImage < 0 || xInImage > renderedW || yInImage > renderedH) {
      return null; // clicked in letterbox black space — ignore
    }
    return {
      x: Math.round((xInImage / renderedW) * natural),
      y: Math.round((yInImage / renderedH) * naturalH),
    };
  }, []);

  const flush = useCallback(async () => {
    flushTimerRef.current = null;
    const events = queueRef.current.splice(0, MAX_EVENTS);
    if (events.length === 0 || !isTakeover) return;

    // Discover the epoch lazily: takeover snapshots are fetched via GET.
    try {
      let epoch = epochRef.current;
      if (epoch === null) {
        const snapRes = await fetch(`/api/browser-sessions/${encodeURIComponent(sessionId)}/snapshot`);
        if (snapRes.ok) {
          const snap = (await snapRes.json()) as { takeoverEpoch?: number };
          if (typeof snap.takeoverEpoch === 'number') epoch = snap.takeoverEpoch;
        }
        if (epoch === null) {
          setInputError('Input is not synced with the session. Toggle Take over again.');
          return;
        }
        epochRef.current = epoch;
      }

      const res = await fetch(`/api/browser-sessions/${encodeURIComponent(sessionId)}/input`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ events, epoch }),
      });
      if (res.ok) {
        const d = (await res.json()) as BrowserInputResponse;
        epochRef.current = d.epoch;
        if (!d.success && d.message) setInputError(d.message);
        else setInputError(null);
      } else if (res.status === 403 || res.status === 404) {
        setInputError('Input stopped working. Reopen the panel and take over again.');
      } else {
        setInputError('Input could not be delivered. Check your connection.');
      }
    } catch {
      setInputError('Input could not be delivered. Check your connection.');
    }
  }, [isTakeover, sessionId]);

  const enqueue = useCallback(
    (event: BrowserInputEvent) => {
      if (!isTakeover || !frameFocused) return;
      if (queueRef.current.length >= MAX_EVENTS) return;
      queueRef.current.push(event);
      if (flushTimerRef.current === null) {
        flushTimerRef.current = setTimeout(() => void flush(), INPUT_FLUSH_MS);
      }
    },
    [isTakeover, frameFocused, flush]
  );

  // Keyboard capture: only when the frame wrapper has focus and takeover is
  // active — typing in chat never reaches the remote page.
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isTakeover || !frameFocused) return;
    if (e.key === 'Backspace') {
      e.preventDefault();
      enqueue({ type: 'key', key: 'Backspace' });
    } else if (e.key === 'Tab') {
      e.preventDefault();
      enqueue({ type: 'key', key: e.shiftKey ? 'Shift+Tab' : 'Tab' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      enqueue({ type: 'key', key: 'Enter' });
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      enqueue({ type: 'type', text: e.key });
    }
  };

  const onPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (!isTakeover || !frameFocused) return;
    e.preventDefault();
    const text = e.clipboardData.getData('text');
    if (text) enqueue({ type: 'paste', text });
  };

  // Clear any queued input and the stale epoch when takeover ends, whatever the
  // cause (button, SSE state change, session expiry) — the next takeover period
  // is a fresh epoch discovered lazily on the first dispatch.
  useEffect(() => {
    if (!isTakeover) {
      queueRef.current = [];
      epochRef.current = null;
      if (flushTimerRef.current !== null) {
        clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      setInputError(null);
      setFrameFocused(false);
    }
  }, [isTakeover]);

  useEffect(
    () => () => {
      if (flushTimerRef.current !== null) clearTimeout(flushTimerRef.current);
    },
    []
  );

  return (
    <div className="flex h-full flex-col bg-gray-900 text-gray-100">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-gray-700 px-4 py-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-medium">
            <Globe className="h-4 w-4 shrink-0 text-gray-400" />
            <span className="truncate">{title || task || 'Browser session'}</span>
          </div>
          {task && <div className="truncate text-xs text-gray-300">{task}</div>}
          <div className="truncate text-xs text-gray-500">
            {hostname ? `Signed in page: ${hostname}` : url || 'connecting…'}
          </div>
        </div>
        <button
          onClick={onClose}
          className="rounded p-1 text-gray-400 hover:bg-gray-700 hover:text-white"
          aria-label="Close browser panel"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Status bar */}
      <div className="flex items-center gap-2 border-b border-gray-700 px-4 py-1.5 text-xs">
        <span className={`rounded px-1.5 py-0.5 font-medium text-white ${STATE_STYLES[displayState]}`}>
          {displayState.replace(/_/g, ' ')}
        </span>
        {checkpoint && (
          <span className="rounded bg-amber-600/80 px-1.5 py-0.5 text-white">
            checkpoint: {checkpoint.replace(/_/g, ' ')}
          </span>
        )}
        {isTakeover && (
          <span className="flex items-center gap-1 text-blue-300">
            <Keyboard className="h-3 w-3" />
            {frameFocused ? 'input live — click the page, type, paste' : 'click the page to capture input'}
          </span>
        )}
        {!connected && (
          <span className="flex items-center gap-1 text-red-400">
            <Loader2 className="h-3 w-3 animate-spin" /> reconnecting…
          </span>
        )}
      </div>

      {/* Passkey notice: the worker is headless and cannot use local authenticators */}
      {isTakeover && url && /passkey|webauthn|security key/i.test(title || '') && (
        <div className="border-b border-amber-700/50 bg-amber-900/30 px-4 py-2 text-xs text-amber-300">
          Passkeys / security keys are not supported in this release. If the site offers another sign-in
          method (password, email code), use it here. Otherwise this site cannot be signed in from the panel.
        </div>
      )}

      {/* Input error banner */}
      {inputError && (
        <div className="flex items-center gap-2 border-b border-red-700/50 bg-red-900/40 px-4 py-2 text-xs text-red-300">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          {inputError}
        </div>
      )}

      {/* Screenshot viewport — interactive only during takeover */}
      <div
        ref={frameWrapRef}
        tabIndex={0}
        role={isTakeover ? 'application' : undefined}
        aria-label={isTakeover ? 'Remote browser view — input captured' : 'Remote browser view'}
        className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black outline-none ${
          isTakeover ? 'cursor-text ring-inset' : ''
        } ${isTakeover && frameFocused ? 'ring-2 ring-blue-500' : ''}`}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onFocus={() => setFrameFocused(true)}
        onBlur={() => setFrameFocused(false)}
      >
        {frameDataUrl ? (
          <img
            ref={imgRef}
            src={frameDataUrl}
            alt="Live browser view"
            className="max-h-full max-w-full object-contain select-none"
            draggable={false}
            onClick={(e) => {
              if (!isTakeover) return;
              e.preventDefault();
              const page = mapClickToPage(e.clientX, e.clientY);
              if (page) enqueue({ type: 'click', x: page.x, y: page.y });
            }}
            onWheel={(e) => {
              if (!isTakeover) return;
              e.preventDefault();
              const page = mapClickToPage(e.clientX, e.clientY);
              if (page) {
                enqueue({
                  type: 'scroll',
                  x: page.x,
                  y: page.y,
                  deltaX: Math.round(e.deltaX),
                  deltaY: Math.round(e.deltaY),
                });
              }
            }}
          />
        ) : (
          <span className="px-4 text-sm text-gray-500">Waiting for first frame…</span>
        )}
        {isTakeover && !frameFocused && (
          <div className="pointer-events-none absolute inset-x-0 top-2 flex justify-center">
            <span className="rounded bg-blue-600/90 px-3 py-1 text-xs font-medium text-white shadow">
              Click the page to capture keyboard input
            </span>
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="flex items-center gap-2 border-t border-gray-700 px-4 py-3">
        {isFinalConfirm ? (
          <div className="flex flex-1 items-center justify-center gap-2 rounded-md bg-orange-600/20 px-3 py-2 text-sm font-medium text-orange-300">
            <ShieldAlert className="h-4 w-4" />
            Final action requires you — review the summary in chat
          </div>
        ) : isTakeover ? (
          <button
            onClick={() => post('/resume', 'resume')}
            disabled={busy !== null}
            className="flex flex-1 items-center justify-center gap-2 rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <RotateCcw className="h-4 w-4" />
            {busy === 'resume' ? 'Returning control…' : 'Return control to agent'}
          </button>
        ) : (
          <button
            onClick={() => post('/takeover', 'takeover')}
            disabled={busy !== null}
            className="flex flex-1 items-center justify-center gap-2 rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Hand className="h-4 w-4" />
            {busy === 'takeover' ? 'Taking over…' : 'Take over'}
          </button>
        )}
      </div>
    </div>
  );
}

interface BrowserInputResponse {
  success: boolean;
  accepted: number;
  epoch: number;
  state: BrowserSessionState;
  checkpoint: string | null;
  message?: string;
}
