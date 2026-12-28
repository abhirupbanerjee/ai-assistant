'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { forgetPrompt } from '@/lib/chat-runs/draft';
import type { Message } from '@/types';
import type { ChatRunSnapshot } from '@/lib/chat-runs/types';

type Target = { threadId: string; submissionId: string };
type View = { target: Target; snapshot?: ChatRunSnapshot; notice?: string };
type ThreadData = {
  messages: Message[];
  htmlResume?: import('@/types').ThreadWithMessages['htmlResume'];
  chatRun?: ChatRunSnapshot | null;
};
type Options = {
  thread: string | null;
  scope: string;
  visible: boolean;
  onAccepted: (id: string) => void;
  onFinished: (data: ThreadData, run: ChatRunSnapshot) => void;
  onLost: (message: string) => void;
  onProgress: (run: ChatRunSnapshot) => void;
  flush: () => void;
  alive: () => boolean;
};

export function returningThread(scope: string) {
  try {
    return sessionStorage.getItem('chat:active:' + scope);
  } catch {
    return null;
  }
}

export function rememberThread(scope: string, id: string | null) {
  try {
    if (id) sessionStorage.setItem('chat:active:' + scope, id);
    else sessionStorage.removeItem('chat:active:' + scope);
  } catch {
    /* A direct thread link still works without storage. */
  }
}

// Keep an authorized deep link in the current history entry while work runs.
// A discarded tab may retain its URL even when session storage is unavailable.
function recoveryLink(threadId: string, active: boolean) {
  try {
    const url = new URL(window.location.href);
    if (url.pathname !== '/chat') return;
    if (active) {
      if (url.search) return; // Respect explicit navigation, share and review links.
      url.searchParams.set('thread', threadId);
    } else {
      if (url.searchParams.get('thread') !== threadId) return;
      url.searchParams.delete('thread');
    }
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  } catch {
    /* The tab reference still works when history changes are blocked. */
  }
}

const checking = 'Checking progress…';

// All recovery requests are reads. A turn can outlive a tab, an SSE reader,
// a failed refresh, and the component which first initiated it.
export function useChatRun(options: Options) {
  const { thread, scope, visible } = options;
  const latest = useRef(options);
  latest.current = options;
  const current = useRef<Target | null>(null);
  const [view, setView] = useState<View | null>(null);
  const wake = useRef<() => void>(() => {});
  const key = useCallback((id: string) => 'chat:attempt:' + scope + ':' + id, [scope]);

  const clear = useCallback(
    (forget = true) => {
      const old = current.current;
      if (old) recoveryLink(old.threadId, false);
      if (old && forget) {
        try {
          sessionStorage.removeItem(key(old.threadId));
        } catch {
          /* storage disabled */
        }
      }
      current.current = null;
      setView(null);
    },
    [key],
  );

  const follow = useCallback(
    (target: Target, snapshot?: ChatRunSnapshot) => {
      current.current = target;
      try {
        sessionStorage.setItem(key(target.threadId), target.submissionId);
      } catch {
        /* session only */
      }
      rememberThread(scope, target.threadId);
      recoveryLink(target.threadId, true);
      setView({ target, snapshot });
    },
    [key, scope],
  );

  const restore = useCallback(
    (id: string, data: ThreadData) => {
      const job = data.chatRun;
      if (job) {
        if (job.messageId) forgetPrompt(scope, id, job.submissionId);
        if (job.state === 'running' || (job.answerId && !data.messages.some((m) => m.id === job.answerId))) {
          follow({ threadId: id, submissionId: job.submissionId }, job);
          if (job.state === 'running') latest.current.onProgress(job);
        } else {
          clear();
          try {
            sessionStorage.removeItem(key(id));
          } catch {
            /* optional */
          }
          if (job.state === 'failed' || job.state === 'cancelled') latest.current.onLost(job.status);
        }
        return;
      }
      // A tab may have gone away between commit and the saved-message event.
      let attempt: string | null = null;
      try {
        attempt = sessionStorage.getItem(key(id));
      } catch {
        /* optional */
      }
      if (attempt) follow({ threadId: id, submissionId: attempt });
    },
    [scope, key, follow, clear],
  );

  const reconnect = useCallback(() => {
    const target = current.current;
    if (!target) return false;
    setView((prev) => (prev?.target === target ? { ...prev, notice: checking } : prev));
    wake.current();
    return true;
  }, []);

  const target = view?.target;
  useEffect(() => {
    if (!target || target.threadId !== thread || !visible) return;
    recoveryLink(target.threadId, true);
    let stopped = false;
    let pending = false;
    let failures = 0;
    let misses = 0;
    let version = view?.snapshot?.version ?? -1;
    let accepted = false;
    let timer: ReturnType<typeof setTimeout>;
    let ctl: AbortController | undefined;
    const valid = () => !stopped && current.current === target && latest.current.thread === thread;
    const schedule = (ms: number) => {
      clearTimeout(timer);
      if (valid() && !document.hidden) timer = setTimeout(poll, ms);
    };
    const finish = (reason: string) => {
      if (!valid()) return;
      clear();
      latest.current.onLost(reason);
    };
    const poll = async () => {
      if (!valid() || document.hidden || pending) return;
      pending = true;
      ctl = new AbortController();
      const signal = ctl.signal;
      const timeout = setTimeout(() => ctl?.abort(), 8000);
      try {
        const url = '/api/threads/' + encodeURIComponent(thread);
        const get = (path: string) => fetch(path, { cache: 'no-store', signal });
        const response = await get(url + '/run?submission=' + encodeURIComponent(target.submissionId));
        if (!valid()) return;
        if (response.redirected || [401, 403, 404].includes(response.status)) {
          finish(
            response.redirected || response.status === 401
              ? 'Sign in again to check this conversation.'
              : 'Conversation unavailable.',
          );
          return;
        }
        if (!response.ok) throw Error();
        const { run }: { run: ChatRunSnapshot | null } = await response.json();
        if (!valid()) return;
        if (!run) {
          // Admission can race a return. Never interpret a missing row as
          // permission to send, or promote buffered text to a final answer.
          if (!latest.current.alive() && ++misses >= 4)
            finish('Could not confirm delivery. Check the conversation before sending again.');
          return;
        }
        if (run.submissionId !== target.submissionId || run.threadId !== thread || run.version < version) return;
        misses = 0;
        failures = 0;
        version = run.version;
        if (run.messageId && !accepted) {
          latest.current.onAccepted(run.messageId);
          accepted = true;
        }
        if (run.state === 'running') {
          setView({ target, snapshot: run });
          latest.current.onProgress(run);
          return;
        }
        if (run.state === 'completed') setView({ target, snapshot: run, notice: 'Loading saved answer…' });
        const saved = await get(url);
        if (saved.redirected || saved.status === 401) return finish('Sign in again to check this conversation.');
        if (saved.status === 403 || saved.status === 404) return finish('Conversation unavailable.');
        if (!saved.ok) throw Error();
        const data: ThreadData = await saved.json();
        if (!valid()) return;
        if (
          !Array.isArray(data.messages) ||
          (run.answerId && !data.messages.some((m) => m.id === run.answerId && m.role === 'assistant'))
        )
          throw Error();
        clear();
        latest.current.onFinished(data, run);
        if (data.chatRun?.state === 'running' && data.chatRun.submissionId !== target.submissionId)
          restore(thread, data);
      } catch {
        if (!valid()) return;
        failures++;
        setView((prev) => (prev?.target === target ? { ...prev, notice: 'Reconnecting…' } : prev));
      } finally {
        pending = false;
        clearTimeout(timeout);
        schedule(failures ? Math.min(15000, 1000 * 2 ** Math.min(4, failures - 1)) : 3000);
      }
    };
    const resume = () => {
      if (!valid() || document.hidden) return;
      setView((prev) => (prev?.target === target ? { ...prev, notice: checking } : prev));
      latest.current.flush();
      if (!pending) schedule(0);
    };
    const visibility = () => {
      if (document.hidden) {
        clearTimeout(timer);
        ctl?.abort();
      } else resume();
    };
    wake.current = resume;
    document.addEventListener('visibilitychange', visibility);
    document.addEventListener('resume', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('focus', resume);
    window.addEventListener('online', resume);
    schedule(0);
    return () => {
      stopped = true;
      wake.current = () => {};
      clearTimeout(timer);
      ctl?.abort();
      document.removeEventListener('visibilitychange', visibility);
      document.removeEventListener('resume', resume);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('focus', resume);
      window.removeEventListener('online', resume);
    };
  }, [target, thread, visible, clear, restore]);

  return { view: target?.threadId === thread ? view : null, follow, restore, clear, reconnect, current };
}
