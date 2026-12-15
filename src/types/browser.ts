/**
 * Remote browser session types (app-side).
 *
 * Shared between the browser tools, the `/api/browser-sessions/*` routes, the
 * `browser_sessions` compat layer, and the right-panel `BrowserSessionViewer`.
 *
 * The worker sidecar (`services/browser-worker/`) is a standalone package and
 * keeps its own wire types; the shapes here intentionally mirror the worker
 * contract so the transport client can map 1:1.
 */

/** Persisted session state (also the first-class checkpoint machine). */
export type BrowserSessionState =
  | 'created'
  | 'observing'
  | 'needs_form_input'
  | 'takeover'
  | 'final_confirm'
  | 'completed'
  | 'expired'
  | 'terminated'
  | 'error';

/**
 * Checkpoints that require human involvement. `needs_form_input` asks the user
 * for values; `takeover` suspends agent observation/control; `final_confirm`
 * requires the user to click the final irreversible action.
 */
export type BrowserCheckpoint = 'needs_form_input' | 'takeover' | 'final_confirm';

/** Safe, DTO-only view of a browser session (never contains secrets). */
export type BrowserProvider = 'cloud' | 'desktop';
export type BrowserMode = BrowserProvider | 'auto' | 'off';

export interface BrowserSessionInfo {
  provider: BrowserProvider;
  organizationId: number | null;
  grantId: string | null;
  profileBound?: boolean;
  routeReason: string | null;
  sessionId: string;
  threadId: string | null;
  task: string | null;
  state: BrowserSessionState;
  currentUrl: string | null;
  pageTitle: string | null;
  pendingCheckpoint: BrowserCheckpoint | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * An action issued against a live session. `click` and `fill`/`select` take a
 * Playwright selector. The worker validates every action against the domain
 * allowlist and the irreversible-action denylist.
 */
export type BrowserAction = { expectedRevision?: string } & (
  | { type: 'observe'; offset?: number }
  | { type: 'navigate'; url: string }
  | { type: 'click'; selector: string }
  | { type: 'fill'; selector: string; value: string }
  | { type: 'select'; selector: string; value: string }
  | { type: 'scroll'; deltaY: number }
  | { type: 'wait'; text?: string; selector?: string }
  | { type: 'hover'; selector: string }
  | { type: 'key'; key: 'Tab' | 'Shift+Tab' }
  | { type: 'back' | 'forward' | 'reload' }
  | { type: 'switchTab'; tabId: string }
);

/** Only authenticated viewer operations can enter this channel. */
export type ViewerControl =
  | { type: 'pause' | 'unpause' | 'back' | 'forward' | 'reload' }
  | { type: 'navigate' | 'newTab'; url: string }
  | { type: 'switchTab' | 'closeTab'; tabId: string }
  | { type: 'approve' | 'reject' | 'download' | 'acceptDialog' | 'dismissDialog'; id: string }
  | { type: 'upload'; id: string; name: string; text: string };

export interface ViewerDetails {
  paused: boolean;
  activeTab: string;
  tabs: { id: string; origin: string }[];
  notice?: string;
  review?: { id: string; type: 'step' | 'upload' | 'download' | 'dialog'; label: string; origin: string; expires: number };
}

/**
 * A single human input event captured in the viewer during takeover.
 * Coordinates are in page-image space (the worker's viewport), already mapped
 * from the visible image bounds by the client. Payloads (typed text, paste
 * contents) are forwarded to the worker and never logged or persisted.
 */
export type BrowserInputEvent =
  | { type: 'click'; x: number; y: number }
  | { type: 'scroll'; x: number; y: number; deltaX: number; deltaY: number }
  | { type: 'type'; text: string }
  | { type: 'paste'; text: string }
  | { type: 'key'; key: 'Backspace' | 'Tab' | 'Enter' | 'Shift+Tab' };

/** Result of a takeover input dispatch (epoch-stamped so stale input is detectable). */
export interface BrowserInputResult {
  expiresAt?: string;
  success: boolean;
  accepted: number;
  epoch: number;
  state: BrowserSessionState;
  checkpoint: BrowserCheckpoint | null;
  /** Set when the dispatch was rejected (stale epoch or not in takeover). */
  message?: string;
}

/** A sanitized accessibility node. `value` attributes are always stripped. */
export interface BrowserAriaNode {
  role: string;
  name: string;
  selector: string;
  children?: BrowserAriaNode[];
}

/** Observation returned to the model (optionally with a screenshot data URL). */
export interface BrowserObservation {
  expiresAt?: string;
  url: string;
  title: string;
  state: BrowserSessionState;
  checkpoint: BrowserCheckpoint | null;
  aria: BrowserAriaNode[];
  observedAt?: string;
  revision?: string;
  tabId?: string;
  otherTabIds?: string[];
  text?: string;
  tables?: string[][][];
  nextOffset?: number;
  screenshotDataUrl?: string;
  message?: string;
}

/** Result of an agent/user command against the worker. */
export interface BrowserCommandResult {
  expiresAt?: string;
  success: boolean;
  state: BrowserSessionState;
  checkpoint: BrowserCheckpoint | null;
  message?: string;
  observation?: BrowserObservation;
}

/** SSE event carrying a new screenshot frame for the viewer. */
export interface BrowserFrame {
  type: 'frame';
  sessionId: string;
  dataUrl: string;
}

/** SSE event carrying a state/checkpoint transition for the viewer. */
export interface BrowserStateUpdate {
  takeoverEpoch?: number;
  type: 'state';
  sessionId: string;
  state: BrowserSessionState;
  url: string | null;
  title: string | null;
  checkpoint: BrowserCheckpoint | null;
  message?: string;
}

/** Union of events emitted on the `/api/browser-sessions/:id/stream` channel. */
export type BrowserPanelEvent = BrowserFrame | BrowserStateUpdate;
