'use client';

import { useEffect, useLayoutEffect, useCallback, useRef, useState } from 'react';

import {asSelection,type Selection} from '@/lib/agent-registry/catalogue';
interface UseDraftPersistenceOptions {
  specialist?:Selection;
  restoreSpecialist?:(value?:Selection)=>void;
  debounceMs?: number;
  scope: string;
  creating: React.MutableRefObject<boolean>;
}

interface RestoredEvent {
  thread: string | null;
  previousValue: string;
}

interface DraftSaveError {
  type: 'quota' | 'unknown';
  message: string;
}

/**
 * Hook to persist and restore message drafts to localStorage.
 * Saves drafts keyed by thread ID (or 'new' for unsent threads).
 * Automatically restores on mount and when threadId changes.
 * Emits a restoredEvent when a draft is restored, allowing callers to show feedback.
 * Exposes draftSaveError when localStorage quota is exceeded.
 */
export function useDraftPersistence(
  threadId: string | null,
  message: string,
  setMessage: (message: string) => void,
  options: UseDraftPersistenceOptions
) {
  const { debounceMs = 300 } = options;
  const { scope, creating,restoreSpecialist } = options;
  const specialist=options.specialist?JSON.stringify(options.specialist):'';
  const key = 'policybot:draft:' + scope + ':' + (threadId || 'new');
  const [restoredEvent, setRestoredEvent] = useState<RestoredEvent | null>(null);
  const [draftSaveError, setDraftSaveError] = useState<DraftSaveError | null>(null);
  const [restoredKey, setRestoredKey] = useState<string>();
  const previousKey = useRef<string | undefined>(undefined);
  const pending = useRef<(() => void) | undefined>(undefined);

  // Flush the previous conversation before restoring. A blank target must
  // clear the field too, or its first render can save the previous message.
  useLayoutEffect(() => {
    if (previousKey.current === key) return;
    const old = previousKey.current;
    previousKey.current = key;
    setRestoredKey(key);
    setRestoredEvent(null);
    pending.current?.();
    try {
      if (old && creating.current && threadId) {
        creating.current = false;
        localStorage.removeItem(old);
        localStorage.removeItem(old+':specialist');
        return;
      }
      const saved = localStorage.getItem(key) || '';
      setMessage(saved);
      const choice=saved&&localStorage.getItem(key+':specialist');
      try{restoreSpecialist?.(choice?asSelection(JSON.parse(choice)):undefined);}
      catch{restoreSpecialist?.(undefined);}
      if (saved) setRestoredEvent({ thread: threadId, previousValue: '' });
    } catch {
      setMessage('');
      setDraftSaveError({ type: 'unknown', message: 'Draft storage unavailable' });
    }
  }, [key, threadId, creating, setMessage,restoreSpecialist]);

  useEffect(() => {
    if (restoredKey !== key) return;
    const save = () => {
      if (pending.current !== save) return;
      pending.current = undefined;
      try {
        localStorage.removeItem(key+':specialist');
        if (message.trim()) {
          localStorage.setItem(key, message);
          if(specialist)localStorage.setItem(key+':specialist',specialist);
        }
        else localStorage.removeItem(key);
        setDraftSaveError(null);
      } catch (error) {
        const quota = error instanceof DOMException && error.name === 'QuotaExceededError';
        setDraftSaveError({ type: quota ? 'quota' : 'unknown', message: quota ? 'Draft not saved — storage is full' : 'Failed to save draft' });
      }
    };
    pending.current = save;
    const timer = setTimeout(save, debounceMs);
    return () => clearTimeout(timer);
  }, [message, key, debounceMs, restoredKey,specialist]);

  useEffect(() => {
    const flush = () => pending.current?.();
    const hide=()=>{if(document.hidden)flush();};
    document.addEventListener('visibilitychange',hide);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange',hide);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  const clearDraft = useCallback(() => {
    pending.current = undefined;
    try { localStorage.removeItem(key); localStorage.removeItem(key+':specialist'); } catch { /* Storage is unavailable. */ }
  }, [key]);

  // Dismiss the restored event (called after Toast is shown)
  const dismissRestoredEvent = useCallback(() => {
    setRestoredEvent(null);
  }, []);

  // Clear draft save error (called when user dismisses the warning)
  const clearDraftSaveError = useCallback(() => {
    setDraftSaveError(null);
  }, []);

  return { clearDraft, restoredEvent, dismissRestoredEvent, draftSaveError, clearDraftSaveError };

}
