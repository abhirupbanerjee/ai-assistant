'use client';
import { useEffect, useRef, useState, useCallback } from 'react';
import type { ConnectorSource, ProviderBindingSelection, SourcePolicy } from '@/types/hosted-connectors';
import { autoSourcePolicy, guardedJson, incompleteSourceSelection, sourceSelectionPayload, SourceSelectionCoordinator,
  type SelectionIdentity } from '@/lib/connectors/source-selection-state';

export interface SourceAvailability {
  providers: { id: 'notion' | 'google_drive' | 'onedrive'; available: boolean; reason: string }[];
  bindings: { id: string; provider: ConnectorSource; revision: number; categoryId: number; root: string }[];
}
interface Selection { threadId: string | null; policy: SourcePolicy; revision: number; providerBindings: ProviderBindingSelection; bindingId: string | null; ready: boolean; identity: SelectionIdentity }
type SavedSelection = Pick<Selection, 'policy' | 'revision' | 'providerBindings' | 'bindingId'> & { code?: string };
const defaults = (identity: SelectionIdentity, ready = !identity.threadId): Selection =>
  ({ threadId: identity.threadId, policy: autoSourcePolicy(), revision: 0, providerBindings: {}, bindingId: null, ready, identity });

export function useThreadSources(threadId: string | null, webEnabled: boolean) {
  const [coordinator] = useState(() => new SourceSelectionCoordinator(threadId));
  coordinator.observeThread(threadId);
  const [availability, setAvailability] = useState<SourceAvailability | null>(null);
  const [selection, setSelection] = useState<Selection>(() => defaults(coordinator.identity()));
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const current = useRef(selection);
  const currentError = useRef(error);
  const currentLoadError = useRef(loadError);
  const updateSelection = useCallback((next: Selection) => { current.current = next; setSelection(next); }, []);
  const updateError = useCallback((next: string | null) => { currentError.current = next; setError(next); }, []);
  const updateLoadError = useCallback((next: string | null) => { currentLoadError.current = next; setLoadError(next); }, []);

  useEffect(() => {
    coordinator.activate();
    const operation = coordinator.start('availability');
    void (async () => {
      const res = await fetch('/api/connectors/sources', { cache: 'no-store', signal: operation.signal });
      if (res.ok) {
        const data = await guardedJson<SourceAvailability>(operation, res);
        operation.assertCurrent();
        setAvailability(data);
      }
    })().catch(() => undefined);
    return () => coordinator.dispose();
  }, [coordinator]);

  const loadSelection = useCallback(async () => {
    if (coordinator.pending('save') || coordinator.pending('prepare')) return;
    const identity = coordinator.identity();
    const operation = coordinator.start('load');
    const previous = current.current.threadId === identity.threadId && current.current.identity.epoch === identity.epoch
      ? current.current : defaults(identity);
    updateError(null); updateLoadError(null);
    updateSelection({ ...previous, ready: !identity.threadId, identity });
    setBusy(!!identity.threadId);
    try {
      if (!identity.threadId) return;
      const res = await fetch(`/api/threads/${identity.threadId}/sources`, { cache: 'no-store', signal: operation.signal });
      operation.assertCurrent();
      const data = await guardedJson<SavedSelection>(operation, res);
      // SQLite deployments have no source policies. Other 503s are NOT proof of Auto.
      if (!res.ok && !(res.status === 503 && data.code === 'POSTGRES_REQUIRED')) {
        const reason = res.status === 401 ? 'Sign in again to load source settings.'
          : res.status === 403 ? 'Source settings access denied. Check the site address and permissions.'
          : res.status === 404 ? 'This conversation is unavailable in the current organization.'
          : 'Source settings could not be loaded. Retry when the service is available.';
        throw new Error(reason);
      }
      operation.assertCurrent();
      updateSelection({ ...(res.ok ? data : defaults(identity, true)), threadId: identity.threadId, ready: true, identity });
    } catch (e) {
      if (!operation.isCurrent()) return;
      updateLoadError(e instanceof Error ? e.message : 'Source settings could not be loaded');
      // Preserve any known Selected policy. For unknown/Auto, submission omits the
      // policy and lets the server check durable authority; no Auto policy is saved.
      updateSelection({ ...previous, ready: true, identity });
    } finally {
      if (operation.isCurrent()) setBusy(false);
      coordinator.finish('load', operation);
    }
  }, [coordinator, updateSelection, updateError, updateLoadError]);

  useEffect(() => {
    // A completed or pending new-thread handoff must never be overwritten by GET.
    if (!coordinator.shouldLoad(current.current)) return;
    void loadSelection();
    return () => coordinator.cancel('load');
  }, [threadId, coordinator, loadSelection]);

  const change = useCallback(async (policy: SourcePolicy, bindings: ProviderBindingSelection) => {
    const previous = current.current;
    if (previous.threadId !== coordinator.identity().threadId || !previous.ready || currentLoadError.current) return;
    const identity = coordinator.edited();
    const payload = sourceSelectionPayload(policy, bindings, previous.revision);
    updateError(null); setBusy(false);
    // Invalid drafts remain visible and block submission; never silently save Auto.
    if (incompleteSourceSelection(policy, payload.providerBindings) || !previous.threadId) {
      updateSelection({ ...previous, ...payload, identity });
      return;
    }
    // Do not present an unacknowledged policy as durable if the save fails (including
    // when capabilities are unavailable and legacy load errors do not block chat).
    updateSelection({ ...previous, identity });
    const operation = coordinator.start('save');
    setBusy(true);
    try {
      const res = await fetch(`/api/threads/${previous.threadId}/sources`, { method: 'PUT', signal: operation.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const data = await guardedJson<SavedSelection>(operation, res);
      operation.assertCurrent();
      if (!res.ok) throw new Error(data.code || 'Source setting failed');
      updateSelection({ ...data, threadId: previous.threadId, ready: true, identity });
    } catch (e) {
      if (operation.isCurrent()) updateError(e instanceof Error ? e.message : 'Source setting failed');
    } finally {
      if (operation.isCurrent()) setBusy(false);
      coordinator.finish('save', operation);
    }
  }, [coordinator, updateSelection, updateError]);

  const prepareSubmission = useCallback(async (targetThread: string): Promise<{ sourcePolicy?: SourcePolicy; sourcePolicyRevision?: number }> => {
    const s = selection; // This closure intentionally preserves the pre-createThread draft.
    if (!s.ready || !coordinator.accepts(s.identity, targetThread)) throw new Error('Wait for this conversation’s source settings to load; selection or conversation changed');
    if (coordinator.pending('load') || coordinator.pending('save') || coordinator.pending('prepare') || currentError.current)
      throw new Error(currentError.current || 'Source settings are being saved');
    if (currentLoadError.current) {
      if (s.policy.mode === 'selected') throw new Error('Retry loading source settings before using this conversation’s saved Selected policy.');
      // Never assert or persist Auto after a failed load. The server's durable
      // lookup still rejects a saved Selected policy when this field is omitted.
      return {};
    }
    if (incompleteSourceSelection(s.policy, s.providerBindings)) throw new Error('Select an approved binding for every selected provider');
    const operation = coordinator.beginPrepare(s.identity, targetThread);
    try {
      if (!s.threadId && s.policy.mode === 'selected') {
        setBusy(true);
        const res = await fetch(`/api/threads/${targetThread}/sources`, { method: 'PUT', signal: operation.signal,
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sourceSelectionPayload(s.policy, s.providerBindings, 0)) });
        const data = await guardedJson<SavedSelection>(operation, res);
        operation.assertCurrent();
        if (!res.ok) throw new Error(data.code || 'Source setting failed');
        updateSelection({ ...data, threadId: targetThread, ready: true, identity: coordinator.targetIdentity(targetThread) });
        return { sourcePolicy: data.policy, sourcePolicyRevision: data.revision };
      }
      operation.assertCurrent();
      if (!s.threadId) updateSelection({ ...s, threadId: targetThread, identity: coordinator.targetIdentity(targetThread) });
      return { sourcePolicy: s.policy.mode === 'auto' ? { ...s.policy, webEnabled } : structuredClone(s.policy), sourcePolicyRevision: s.revision };
    } catch (e) {
      if (operation.isCurrent()) {
        updateError(e instanceof Error ? e.message : 'Source setting failed');
        // Keep the unsaved draft editable after a failed handoff; submission still fails.
        updateSelection({ ...s, threadId: targetThread, identity: coordinator.targetIdentity(targetThread) });
      }
      throw e;
    } finally {
      if (operation.isCurrent()) setBusy(false);
      coordinator.finish('prepare', operation);
    }
  }, [selection, coordinator, availability, webEnabled, updateSelection, updateError]);
  return { availability, selection, error, loadError, busy, change, prepareSubmission, retry: loadSelection,
    blocked: !selection.ready || selection.threadId !== threadId || busy || !!error || !!loadError && selection.policy.mode === 'selected' ||
      incompleteSourceSelection(selection.policy, selection.providerBindings) };
}
