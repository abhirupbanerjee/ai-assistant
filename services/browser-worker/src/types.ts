/**
 * Wire types for the browser-worker. Standalone mirror of the app-side
 * `src/types/browser.ts` so the worker package has zero dependency on the app.
 */

export type BrowserState =
  | 'created'
  | 'observing'
  | 'needs_form_input'
  | 'takeover'
  | 'final_confirm'
  | 'completed'
  | 'expired'
  | 'terminated'
  | 'error';

export type Checkpoint = 'needs_form_input' | 'takeover' | 'final_confirm';

export type Action = { expectedRevision?: string } & (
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
 * A single human input event captured in the viewer during takeover and
 * forwarded by the app. Coordinates are in **page-image space** (the viewport
 * the worker renders at), already mapped by the client from visible image
 * bounds — the client never sends panel coordinates.
 *
 * `text` carries typed characters or explicit paste content. The worker never
 * logs these payloads.
 */
export type InputEvent =
  | { type: 'click'; x: number; y: number }
  | { type: 'scroll'; x: number; y: number; deltaX: number; deltaY: number }
  | { type: 'type'; text: string }
  | { type: 'paste'; text: string }
  | { type: 'key'; key: 'Backspace' | 'Tab' | 'Enter' | 'Shift+Tab' };

export interface AriaNode {
  role: string;
  name: string;
  selector: string;
  children?: AriaNode[];
}

export interface Observation {
  url: string;
  title: string;
  state: BrowserState;
  checkpoint: Checkpoint | null;
  aria: AriaNode[];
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

export interface CommandResult {
  success: boolean;
  state: BrowserState;
  checkpoint: Checkpoint | null;
  message?: string;
  observation?: Observation;
}

/**
 * Result of a human input dispatch. Carries the accepted count and the current
 * takeover epoch so the client can stay in sync across batched dispatches.
 */
export interface InputResult {
  success: boolean;
  accepted: number;
  epoch: number;
  state: BrowserState;
  checkpoint: Checkpoint | null;
  message?: string;
}

export interface SessionSnapshot {
  viewer: ViewerDetails;
  workerSessionId: string;
  state: BrowserState;
  checkpoint: Checkpoint | null;
  url: string;
  title: string;
  /** Current takeover generation; input events must carry a matching epoch. */
  takeoverEpoch: number;
}

export type StreamEvent =
  | { type: 'frame'; dataUrl: string }
  | { type: 'state'; viewer?: ViewerDetails; takeoverEpoch?: number; state: BrowserState; checkpoint: Checkpoint | null; url: string; title: string };
