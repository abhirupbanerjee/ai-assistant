import type { PublicWebPolicy } from './settings';
import type { ViewerControl } from '@/types/browser';
/**
 * Narrow transport interface for the browser worker.
 *
 * Every caller (tools, API routes) depends only on this interface, never on a
 * concrete HTTP client. This is the seam that lets the worker be swapped
 * between a sidecar container, an in-process implementation, or a different
 * backend without touching callers.
 */

import type {
  BrowserAction,
  BrowserCheckpoint,
  BrowserCommandResult,
  BrowserInputEvent,
  BrowserInputResult,
  BrowserObservation,
  BrowserSessionState,
} from '@/types/browser';

/** Snapshot of a live worker session (not the persisted DB record). */
export interface BrowserWorkerSnapshot {
  expiresAt?: string;
  workerSessionId: string;
  state: BrowserSessionState;
  checkpoint: BrowserCheckpoint | null;
  url: string;
  title: string;
  /** Current takeover generation; input events must carry a matching epoch. */
  takeoverEpoch: number;
}

export interface BrowserWorkerClient {
  stream(sessionId: string, signal: AbortSignal): Promise<Response>;
  createSession(sessionId: string, allowlist: string[], ttlMs?: number, transfers?: boolean, publicWeb?: PublicWebPolicy): Promise<BrowserWorkerSnapshot>;
  observe(sessionId: string, includeScreenshot: boolean): Promise<BrowserObservation>;
  executeAction(
    sessionId: string,
    action: BrowserAction,
    includeScreenshot?: boolean,
    policyRevision?: string
  ): Promise<BrowserCommandResult>;
  control(sessionId: string, control: ViewerControl, policyRevision: string): Promise<BrowserWorkerSnapshot & {file?: string}>;
  takeover(sessionId: string): Promise<BrowserWorkerSnapshot>;
  resume(sessionId: string): Promise<BrowserWorkerSnapshot>;
  /** Read-only live snapshot (no state change) — used for takeover epoch sync. */
  getSnapshot(sessionId: string): Promise<BrowserWorkerSnapshot>;
  /**
   * Forward validated human input events for the current takeover period.
   * The worker re-verifies takeover state + epoch at dispatch time and rejects
   * stale events after handback.
   */
  sendInput(sessionId: string, events: BrowserInputEvent[], epoch: number): Promise<BrowserInputResult>;
  terminate(sessionId: string): Promise<void>;
}

/** A session-bound adapter. Desktop grants expose immutable observations only. */
export interface BrowserAdapter {
  capabilities: BrowserAction['type'][];
  initialize(ttlMs: number): Promise<string | null>;
  execute(action: BrowserAction, images: boolean): Promise<BrowserCommandResult>;
  terminate(): Promise<void>;
  stream(signal: AbortSignal): Promise<Response>;
}
