import type { ViewerControl } from '@/types/browser';
/**
 * HTTP client for the browser-worker sidecar.
 *
 * Authenticates with `Authorization: Bearer <BROWSER_WORKER_SHARED_SECRET>`.
 * The worker is internal-only; user identity/authorization is enforced by the
 * app routes that call this client.
 */

import type { BrowserWorkerClient, BrowserWorkerSnapshot } from './interface';
import type {
  BrowserAction,
  BrowserCommandResult,
  BrowserInputEvent,
  BrowserInputResult,
  BrowserObservation,
} from '@/types/browser';

const WORKER_URL = (process.env.BROWSER_WORKER_URL || '').replace(/\/+$/, '');
const SHARED_SECRET = process.env.BROWSER_WORKER_SHARED_SECRET || '';

export function isBrowserWorkerConfigured(): boolean {
  return Boolean(WORKER_URL && SHARED_SECRET);
}

export async function workerHealth() {
  if (!isBrowserWorkerConfigured()) return { status: 'Unconfigured' };
  try {
    const response = await fetch(WORKER_URL + '/health', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(2000) });
    const data = await response.json();
    if (response.ok && data.ok === true) {
      let browser = 'Unconfirmed';
      try {
        const probe = await fetch(WORKER_URL + '/ready', {
          cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(6000),
          headers: { Authorization: `Bearer ${SHARED_SECRET}` },
        });
        if (probe.status === 401) browser = 'Worker authentication failed';
        else if (probe.status === 503) {
          browser = 'Blank page check failed';
          const {reason} = await probe.json();
          const labels: Record<string,string> = {
            missing_executable:'Chromium executable missing', missing_library:'Runtime library missing',
            sandbox_unavailable:'Sandbox unavailable', permission_denied:'Permission denied',
            storage_full:'Storage full', read_only_storage:'Read-only storage',
            memory_unavailable:'Insufficient memory', timeout:'Launch timed out', browser_closed:'Browser closed',
          };
          if (typeof reason === 'string' && Object.hasOwn(labels, reason)) browser += ' · ' + labels[reason];
        }
        else if (probe.ok && (await probe.json()).ready === true) browser = 'Blank page opened';
      } catch { /* Unconfirmed on timeout or when using an older worker. */ }
      return { status: 'Online', browser, preview: data.capabilities?.siteSmoke === true,
        responsive: data.capabilities?.responsiveReview === true };
    }
  } catch { /* Do not expose infrastructure diagnostics. */ }
  return { status: 'Unavailable' };
}

function authHeaders(): Record<string, string> {
  return {
    ...(process.env.BROWSER_PROFILE_SECRET ? {'X-Profile-Access':process.env.BROWSER_PROFILE_SECRET} : {}),
    Authorization: `Bearer ${SHARED_SECRET}`,
    'Content-Type': 'application/json',
  };
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (!isBrowserWorkerConfigured()) {
    throw new Error(
      'Browser worker is not configured (set BROWSER_WORKER_URL and BROWSER_WORKER_SHARED_SECRET).'
    );
  }

  const res = await fetch(`${WORKER_URL}${path}`, {
    ...init, redirect:'error',
    headers: { ...authHeaders(), ...(init?.headers || {}) },
    cache: 'no-store',
  });

  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) detail = body.error;
    } catch {
      /* keep statusText */
    }
    throw new Error(`Browser worker error ${res.status}: ${detail}`);
  }

  return (await res.json()) as T;
}

// Only send the saved app hosts. An old worker or a timeout is not a policy denial.
export async function backgroundHostCheck(hosts: string[]) {
  if (!hosts.length) return {matched:[] as string[], missing:[] as string[]};
  try {
    const {allowed} = await request<{allowed:boolean[]}>('/public-read/hosts', {
      method:'POST', body:JSON.stringify({hosts}), signal:AbortSignal.timeout(2000),
    });
    if (!Array.isArray(allowed) || allowed.length !== hosts.length || allowed.some(value => typeof value !== 'boolean')) return null;
    return {matched:hosts.filter((_,i) => allowed[i]), missing:hosts.filter((_,i) => !allowed[i])};
  } catch { return null; }
}

export const profileWorker = {
  async ready() {
    if (!process.env.BROWSER_PROFILE_SECRET || process.env.BROWSER_PROFILE_SECRET.length<32) return false;
    try {
      const status=await request<{ready:boolean}>('/profile-sessions',{signal:AbortSignal.timeout(2000)});
      return status.ready===true;
    } catch { return false; }
  },
  async open(sessionId:string,ttlMs:number,binding:{id:string;user:number;org:number|null;origin:string;until:number},encrypted:string|null) {
    return request<{workerSessionId:string}>('/profile-sessions',{method:'POST',signal:AbortSignal.timeout(30000),
      body:JSON.stringify({action:'open',sessionId,ttlMs,binding,encrypted})});
  },
  async remember(sessionId:string,epoch:number) {
    return request<{encrypted:string}>('/profile-sessions',{method:'POST',signal:AbortSignal.timeout(10000),
      body:JSON.stringify({action:'remember',sessionId,epoch})});
  },
  terminate(sessionId:string) { return getBrowserWorkerClient().terminate(sessionId); },
};

class HttpBrowserWorkerClient implements BrowserWorkerClient {
  stream(sessionId: string, signal: AbortSignal) {
    return fetch(`${WORKER_URL}/sessions/${encodeURIComponent(sessionId)}/stream`, {
      headers: authHeaders(), redirect:'error', cache: 'no-store', signal,
    });
  }

  createSession(sessionId: string, allowlist: string[], ttlMs?: number, transfers?: boolean): Promise<BrowserWorkerSnapshot> {
    return request<BrowserWorkerSnapshot>('/sessions', {
      method: 'POST',
      body: JSON.stringify({ sessionId, allowlist, ttlMs, transfers }),
    });
  }

  observe(sessionId: string, includeScreenshot: boolean): Promise<BrowserObservation> {
    return request<BrowserObservation>(`/sessions/${encodeURIComponent(sessionId)}/observe`, {
      method: 'POST',
      body: JSON.stringify({ includeScreenshot }),
    });
  }

  executeAction(
    sessionId: string,
    action: BrowserAction,
    includeScreenshot?: boolean,
    policyRevision?: string
  ): Promise<BrowserCommandResult> {
    return request<BrowserCommandResult>(`/sessions/${encodeURIComponent(sessionId)}/action`, {
      method: 'POST',
      body: JSON.stringify({ action, includeScreenshot, policyRevision, delivery: {
        version: 1, id: crypto.randomUUID(), sessionId, expires: Date.now()+60000,
        expectedRevision: 'expectedRevision' in action ? action.expectedRevision : undefined,
      }}),
    });
  }

  control(sessionId: string, control: ViewerControl, policyRevision: string) {
    return request<BrowserWorkerSnapshot & {file?: string}>(`/sessions/${encodeURIComponent(sessionId)}/control`, {
      method:'POST', body:JSON.stringify({control,policyRevision}),
    });
  }

  takeover(sessionId: string): Promise<BrowserWorkerSnapshot> {
    return request<BrowserWorkerSnapshot>(`/sessions/${encodeURIComponent(sessionId)}/takeover`, {
      method: 'POST',
    });
  }

  resume(sessionId: string): Promise<BrowserWorkerSnapshot> {
    return request<BrowserWorkerSnapshot>(`/sessions/${encodeURIComponent(sessionId)}/resume`, {
      method: 'POST',
    });
  }

  sendInput(sessionId: string, events: BrowserInputEvent[], epoch: number): Promise<BrowserInputResult> {
    return request<BrowserInputResult>(`/sessions/${encodeURIComponent(sessionId)}/input`, {
      method: 'POST',
      body: JSON.stringify({ events, epoch }),
    });
  }

  async getSnapshot(sessionId: string): Promise<BrowserWorkerSnapshot> {
    return request<BrowserWorkerSnapshot>(`/sessions/${encodeURIComponent(sessionId)}/snapshot`, {
      method: 'GET',
    });
  }

  async terminate(sessionId: string): Promise<void> {
    await request<{ success: boolean }>(`/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE', signal: AbortSignal.timeout(5000),
    });
  }
}

let client: HttpBrowserWorkerClient | null = null;

/** Shared client instance. */
export function getBrowserWorkerClient(): BrowserWorkerClient {
  if (!client) client = new HttpBrowserWorkerClient();
  return client;
}
