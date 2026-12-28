import type { Selection } from '../agent-registry/catalogue';

type Pending = { id: string; thread: string | null; text: string; specialist?: Selection };
const key = (scope: string, thread: string | null) => 'chat:pending:' + scope + ':' + (thread || 'new');

export function pendingPrompt(scope: string, thread: string | null): Pending | undefined {
  try {
    const item = JSON.parse(sessionStorage.getItem(key(scope, thread)) || 'null');
    if (item?.thread === thread && typeof item.text === 'string' && typeof item.id === 'string') return item;
  } catch {
    /* Optional, tab-scoped recovery. */
  }
}

export function keepPrompt(scope: string, prompt: Pending) {
  try {
    sessionStorage.setItem(key(scope, prompt.thread), JSON.stringify(prompt));
    return true;
  } catch {
    return false;
  }
}

export function forgetPrompt(scope: string, thread: string | null, id: string) {
  if (pendingPrompt(scope, thread)?.id === id) sessionStorage.removeItem(key(scope, thread));
}
