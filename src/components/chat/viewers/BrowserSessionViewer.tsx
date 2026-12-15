'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { X, Globe, Hand, RotateCcw, ShieldAlert, Loader2, Keyboard, AlertCircle } from 'lucide-react';
import { useBrowserSessionStream } from '@/hooks/useBrowserSessionStream';
import { profileRequest } from '../CloudSignIns';
import BrowserToolbar from './BrowserToolbar';
import type { ViewerControl, BrowserInputEvent, BrowserSessionState } from '@/types/browser';

interface BrowserSessionViewerProps {
  sessionId: string;
  onClose: () => void;
  onResume: (threadId: string, sessionId: string) => boolean;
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

export default function BrowserSessionViewer({ sessionId, onClose, onResume }: BrowserSessionViewerProps) {
  const { state, url, title, checkpoint, frameDataUrl, connected, epoch, viewer } = useBrowserSessionStream(sessionId);
  const [busy, setBusy] = useState<'takeover' | 'resume' | 'control' | null>(null);
  const [zoom,setZoom] = useState(1);
  const [expanded,setExpanded] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const changed = () => setExpanded(document.fullscreenElement === panel.current);
    document.addEventListener('fullscreenchange',changed);
    return ()=>document.removeEventListener('fullscreenchange',changed);
  },[]);
  const [profile,setProfile]=useState<{origin:string;saved:boolean;until:number}>();
  const [desktop, setDesktop] = useState<{threadId:string;id:string}>();
  const [shareEnded,setShareEnded] = useState(false);
  const [reason, setReason] = useState('');
  const [task, setTask] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [frameFocused, setFrameFocused] = useState(false);

  const inputTail = useRef(Promise.resolve(true));
  const ended = state === 'expired' || state === 'terminated';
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
    let active=true;
    setProfile(undefined);
    fetch(`/api/browser-sessions/${encodeURIComponent(sessionId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!active) return;
        setProfile(d?.profile);
        if (d?.session?.provider === 'desktop') {
          setDesktop({threadId:d.session.threadId,id:d.session.grantId});
        }
        setReason(d?.session?.routeReason ?? '');
        if (d?.session?.task && typeof d.session.task === 'string') setTask(d.session.task);
      })
      .catch(() => {
        /* task is optional display */
      });
    return ()=>{active=false;};
  }, [sessionId]);

  useEffect(()=>{
    if (!desktop) return;
    const timer = setInterval(async()=>{
      try {
        const res = await fetch('/api/browser-sessions/desktop',{method:'POST',
          headers:{'Content-Type':'application/json'},body:JSON.stringify({...desktop,action:'status'})});
        if (!res.ok) { setShareEnded(true); clearInterval(timer); }
      } catch { setInputError('Could not verify the shared tab.'); }
    },6000);
    return ()=>clearInterval(timer);
  },[desktop]);

  async function saveProfile() {
    if (!profile || !isTakeover || profile.saved || busy || !window.confirm(
      'Remember eligible sign-in cookies for '+profile.origin+' until '+new Date(profile.until).toLocaleString()+
      '? They will be encrypted for this account and organization. Clear them under Cloud sign-ins.')) return;
    setBusy('control');
    setInputError(null);
    try {
      if (!await flush()) throw Error('Check the page before saving your sign-in.');
      await profileRequest({action:'remember',sessionId,epoch,consent:true,origin:profile.origin,until:profile.until});
      setProfile(current=>current && {...current,saved:true});
      window.dispatchEvent(new Event('cloud-sign-ins'));
    } catch (error) { setInputError(error instanceof Error?error.message:'Could not remember sign-in.'); }
    finally { setBusy(null); }
  }

  const post = async (path: string, action: 'takeover' | 'resume') => {
    setBusy(action);
    setInputError(null);
    try {
      if (action === 'resume' && !(await flush())) {
        setInputError('Some input was lost. Check the page before returning control.');
        inputTail.current = Promise.resolve(true);
        return;
      }
      const res = await fetch(`/api/browser-sessions/${encodeURIComponent(sessionId)}${path}`, { method: 'POST' });
      if (!res.ok) throw new Error();
      const d = await res.json();
      if (action === 'resume') {
        if (d.state === 'takeover') {
          setInputError('Finish the private step in the browser before returning control.');
        } else if (d.state === 'observing' && (!d.threadId || !onResume(d.threadId, sessionId))) {
          setInputError('Control returned. Ask the agent to continue in the original conversation.');
        }
      }
    } catch {
      setInputError('Could not change browser control. Check your connection and try again.');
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

  const flush = useCallback(() => {
    if (flushTimerRef.current !== null) clearTimeout(flushTimerRef.current);
    flushTimerRef.current = null;
    const events = queueRef.current.splice(0);
    if (!events.length || !isTakeover || epoch === null) return inputTail.current;
    // Capture the epoch before waiting so old keystrokes never enter a new takeover.
    inputTail.current = inputTail.current.then(async (previousOk) => {
      if (!previousOk) return false;
      try {
        const res = await fetch(`/api/browser-sessions/${encodeURIComponent(sessionId)}/input`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ events, epoch }),
        });
        if (!res.ok) throw new Error();
        const d: BrowserInputResponse = await res.json();
        if (!d.success || d.accepted !== events.length) throw new Error();
        return true;
      } catch {
        setInputError('Input stopped. Check the page and press Return control to reset input.');
        return false;
      }
    });
    return inputTail.current;
  }, [isTakeover, epoch, sessionId]);

  const enqueue = useCallback(
    (event: BrowserInputEvent) => {
      if (!isTakeover || busy || !connected || epoch === null || (!frameFocused && event.type !== 'click')) return;
      if (queueRef.current.length >= MAX_EVENTS) void flush();
      queueRef.current.push(event);
      if (flushTimerRef.current === null) {
        flushTimerRef.current = setTimeout(() => void flush(), INPUT_FLUSH_MS);
      }
    },
    [isTakeover, frameFocused, flush, busy, connected, epoch]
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

  useEffect(() => {
    queueRef.current = [];
    inputTail.current = Promise.resolve(true);
    if (flushTimerRef.current !== null) clearTimeout(flushTimerRef.current);
    flushTimerRef.current = null;
    if (!isTakeover) setFrameFocused(false);
  }, [isTakeover, epoch]);

  useEffect(
    () => () => {
      if (flushTimerRef.current !== null) clearTimeout(flushTimerRef.current);
    },
    []
  );

  async function endSession() {
    setBusy('control');
    try {
      const response = await fetch('/api/browser-sessions/'+encodeURIComponent(sessionId),{method:'DELETE'});
      if (!response.ok) throw Error();
      onClose();
    } catch { setInputError('Could not confirm the session ended.'); }
    finally { setBusy(null); }
  }

  async function run(control:ViewerControl) {
    const dialog = control.type === 'acceptDialog' || control.type === 'dismissDialog';
    if (busy && !dialog) return;
    setBusy('control');
    setInputError(null);
    try {
      if (!dialog && isTakeover && !await flush()) throw Error();
      const response = await fetch('/api/browser-sessions/'+encodeURIComponent(sessionId)+'/control',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(control),
      });
      const data = await response.json();
      if (!response.ok) {
        setInputError(data.error || 'Control unavailable. Check your permissions.');
        return;
      }
      if (control.type === 'download' && typeof data.file === 'string') {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([data.file],{type:'text/plain'}));
        a.download = 'reviewed-download.txt';
        a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),30000);
      }
      if (control.type === 'approve' && data.state === 'observing' && data.threadId &&
          !onResume(data.threadId,sessionId)) setInputError('Step completed. Ask the assistant to observe again.');
    } catch { setInputError('Check the current page before retrying.'); }
    finally { setBusy(null); }
  }

  if (desktop) return (
    <section className="h-full bg-slate-950 p-5 text-slate-100">
      <button type="button" className="float-right" onClick={onClose} aria-label="Hide panel"><X size={18} /></button>
      <p className="text-xs uppercase tracking-wider text-emerald-300">Desktop · read only</p>
      <h2 className="my-3 break-all text-lg font-semibold">{hostname || 'Shared tab'}</h2>
      {shareEnded || ended ? <p>Sharing ended. Pair again to share a new snapshot.</p> : <>
        <p className="text-sm text-slate-300">Only the reviewed snapshot is shared. Approve requests in the companion. Share a new snapshot to show changes.</p>
        <div className="mt-5 flex gap-2 text-sm">
          <button type="button" className="rounded bg-blue-700 px-3 py-2" onClick={async()=>{
            try {
              const response = await fetch('/api/browser-sessions/desktop',{method:'POST',
                headers:{'Content-Type':'application/json'},body:JSON.stringify({...desktop,action:'focus'})});
              if (!response.ok) throw Error();
              setInputError('Confirm the focus request in the companion.');
            } catch { setInputError('Check your companion for a pending request.'); }
          }}>Focus shared tab</button>
          <button type="button" className="rounded bg-slate-700 px-3 py-2" onClick={endSession}>End sharing</button>
        </div>
      </>}
      {inputError && <p role="alert">{inputError}</p>}
    </section>
  );

  return (
    <div ref={panel} className="flex h-full w-full flex-col overflow-y-auto bg-gray-900 text-gray-100">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-gray-700 px-4 py-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-medium">
            <Globe className="h-4 w-4 shrink-0 text-gray-400" />
            <span className="truncate">{title || task || 'Browser session'}</span>
          </div>
          {task && <div className="truncate text-xs text-gray-300">{task}</div>}
          <div className="truncate text-xs text-gray-500">
            {reason && 'Cloud · ' + reason + ' · '}{hostname || url || 'connecting…'}
          </div>
        </div>
        <button
          onClick={onClose}
          className="rounded p-1 text-gray-400 hover:bg-gray-700 hover:text-white"
          aria-label="Hide browser panel" title="Hide panel and keep session open"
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
        {!connected && !ended && (
          <span className="flex items-center gap-1 text-red-400">
            <Loader2 className="h-3 w-3 animate-spin" /> reconnecting…
          </span>
        )}
      </div>

      {!ended && viewer && <BrowserToolbar viewer={viewer} url={url} disabled={!connected || !!busy}
        run={run} suspended={isTakeover || isFinalConfirm} zoom={zoom} setZoom={setZoom} expanded={expanded}
        fullscreen={()=>{
          const promise = expanded ? document.exitFullscreen?.() : panel.current?.requestFullscreen?.();
          if (promise) void promise.catch(()=>setInputError('Full screen is unavailable.'));
          else setInputError('Full screen is unavailable.');
        }}/>}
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
        className={`relative min-h-40 flex-1 overflow-auto bg-black outline-none ${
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
            className="mx-auto block max-w-none object-contain select-none"
            style={{width:zoom*100+'%',height:zoom===1?'100%':'auto'}}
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
          <span className="px-4 text-sm text-gray-500">{ended ? 'Session ended' : 'Waiting for first frame…'}</span>
        )}
        {isTakeover && !frameFocused && (
          <div className="pointer-events-none absolute inset-x-0 top-2 flex justify-center">
            <span className="rounded bg-blue-600/90 px-3 py-1 text-xs font-medium text-white shadow">
              Click the page to capture keyboard input
            </span>
          </div>
        )}
      </div>

      {!ended && <div className="flex justify-between border-t border-gray-700 px-4 pt-2 text-xs">
        <button type="button" onClick={onClose}>Hide panel</button>
        <button type="button" className="text-red-300" disabled={!!busy} onClick={endSession}>End session</button>
      </div>}
      {!ended && profile && <div className="flex flex-wrap items-center gap-2 px-4 pt-2 text-xs text-blue-100">
        <span className="break-all">{profile.origin} · {profile.saved?'Saved until '+new Date(profile.until).toLocaleString():'Private site session · Sign-in not saved'}</span>
        {isTakeover && !profile.saved && <button type="button" className="rounded border px-2 py-1"
          disabled={!connected || !!busy || !!viewer?.review} onClick={saveProfile}>Remember sign-in</button>}
      </div>}
      {/* Actions */}
      <div className="flex items-center gap-2 border-t border-gray-700 px-4 py-3">
        {isFinalConfirm && (
          <div className="flex flex-1 items-center justify-center gap-2 rounded-md bg-orange-600/20 px-3 py-2 text-sm font-medium text-orange-300">
            <ShieldAlert className="h-4 w-4" />
            Take over to review and click the final action yourself.
          </div>
        )}
        {ended ? null : isTakeover ? (
          <button
            onClick={() => post('/resume', 'resume')}
            disabled={busy !== null || !connected || !!viewer?.review && isTakeover}
            className="flex flex-1 items-center justify-center gap-2 rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <RotateCcw className="h-4 w-4" />
            {busy === 'resume' ? 'Returning control…' : 'Return control and continue in chat'}
          </button>
        ) : (
          <button
            onClick={() => post('/takeover', 'takeover')}
            disabled={busy !== null || !connected || !!viewer?.review && isTakeover}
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
