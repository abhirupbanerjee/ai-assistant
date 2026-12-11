# Interactive Browser Takeover (private sign-in in the viewer)

> Status: implemented (desktop-only first release). Companion plan:
> [`plans/interactive-browser-takeover.md`](../../plans/interactive-browser-takeover.md)

## Problem

The remote browser viewer was display-only. When the agent hit a sign-in screen
(`takeover` checkpoint), the user could watch the streamed screenshot but had no
way to click fields or type — passwords/OTPs would otherwise have to go through
chat, which is never acceptable.

Two problems are solved in one change:

1. **Input path**: viewer → app route → worker → Playwright `Page`, owner-only,
   active only during takeover.
2. **Privacy gap**: `observe()` and `afterAction()` used to return full ARIA
   trees, URLs and screenshots to the agent even during takeover.

## Architecture

```mermaid
sequenceDiagram
    participant U as Viewer (BrowserSessionViewer)
    participant A as POST /api/browser-sessions/:id/input
    participant W as browser-worker POST /sessions/:id/input
    participant P as Playwright Page
    U->>U: capture only while frame focused + takeover active
    U->>A: events[] + epoch (batched ~120ms)
    A->>A: requireOwnedSession + same-origin + whitelist validation
    A->>W: Bearer-auth forward
    W->>W: state is takeover AND epoch matches current period
    W->>P: mouse click / wheel / keyboard.type / insertText / press
    W-->>A: accepted count + epoch
    W-->>U: SSE frames (authorized human viewer only)
```

### Components

| Piece | File |
|---|---|
| `InputEvent` wire union (worker mirror) | [`services/browser-worker/src/types.ts`](../../services/browser-worker/src/types.ts) |
| `BrowserInputEvent` / `BrowserInputResult` (app mirror) | [`src/types/browser.ts`](../../src/types/browser.ts) |
| Dispatch guard (state + epoch, pure/testable) | [`services/browser-worker/src/input.ts`](../../services/browser-worker/src/input.ts) |
| Input application on the Page | `BrowserSessionManager.applyHumanInput()` in [`playwright.ts`](../../services/browser-worker/src/playwright.ts) |
| Internal worker route `POST /sessions/:id/input` + `GET /sessions/:id/snapshot` | [`services/browser-worker/src/server.ts`](../../services/browser-worker/src/server.ts) |
| App client `sendInput()` / `getSnapshot()` | [`src/lib/browser/client.ts`](../../src/lib/browser/client.ts), [`interface.ts`](../../src/lib/browser/interface.ts) |
| Owner-only app route `POST /api/browser-sessions/[id]/input` | [`src/app/api/browser-sessions/[id]/input/route.ts`](../../src/app/api/browser-sessions/[id]/input/route.ts) |
| Epoch source `GET /api/browser-sessions/[id]/snapshot` | [`src/app/api/browser-sessions/[id]/snapshot/route.ts`](../../src/app/api/browser-sessions/[id]/snapshot/route.ts) |
| Interactive viewer (focus-gated capture, letterbox-safe clicks) | [`BrowserSessionViewer.tsx`](../../src/components/chat/viewers/BrowserSessionViewer.tsx) |
| Same-origin check (pure/testable) | [`src/lib/http-origin.ts`](../../src/lib/http-origin.ts) |

## Privacy model

- **During takeover, the agent gets checkpoint status only.** `observe()` and
  the takeover branch of `afterAction()` return no ARIA tree, no screenshot,
  empty title, and a URL redacted to hostname. Live frames go exclusively to
  the owner's SSE stream (`requireOwnedSession`-gated).
- **Input payloads are never logged or persisted.** Worker logs carry only the
  event type on failure. Nothing from the input route is written to
  `browser_sessions` (`last_aria_json` etc. are only updated from agent
  actions outside takeover). Paste/typed text exists only in-flight.
- **Same-origin is enforced** on `/input`, `/takeover`, `/resume`, and
  `/command` (missing `Origin` is allowed for server-to-server callers that
  already pass cookie auth).

## Epoch semantics (no replay after handback)

- Every session has a `takeoverEpoch` counter.
- `takeover()` increments it; `resume()` increments it (handback) and
  increments again if the page is still sensitive; a transition into takeover
  from `afterAction()` increments it.
- Each input dispatch carries the epoch. The worker re-verifies at dispatch
  time that the session is in takeover and the epoch matches. Late events are
  rejected with `stale_epoch` — a password or Enter press is never replayed
  on reconnect or after handback.
- On **Return control to agent**: input stops being accepted first, pending
  events and the private frame buffer are discarded, then the page is
  re-checked (`detectSensitiveState`). If it is still a sign-in screen,
  takeover stays active with a fresh epoch; otherwise the session resumes with
  a fresh agent observation.

## Input mapping in the viewer

- Keyboard/mouse capture is **focus-gated**: only while the frame wrapper has
  focus AND the session is in takeover. Typing in chat never reaches the
  remote page (chat input lives outside the focused frame element).
- Clicks map through the **visible image bounds** (`object-contain` geometry),
  not the panel bounds; clicks in letterbox black space are ignored.
- Supported: click, wheel scroll, per-character typing, explicit paste
  (`keyboard.insertText` — no clipboard access on the worker), Backspace,
  Tab, Shift+Tab, Enter. Events are batched ~120 ms and capped at 50 per
  dispatch.
- The header shows the destination hostname; a visible error banner appears if
  input dispatch fails or the epoch is out of sync.

## Passkeys: explicitly out of scope (first release)

The worker runs headless Chromium on the server. Forwarding clicks does **not**
give it access to Windows Hello, Touch ID, or hardware security keys, and this
release does not attempt any workaround (no cookie copying, no key export).

- If a site offers an alternative method (password, email code), the viewer
  shows a hint to use it.
- Passkey-only sites cannot be completed from the panel in this release.
- A separate future design doc will cover authenticating at the actual site
  origin in the user's own browser or a provider-supported handoff that
  authenticates the intended session. Do not claim support until a real-device
  test succeeds.

## Tests

- Worker guard: [`services/browser-worker/src/input.test.ts`](../../services/browser-worker/src/input.test.ts)
  (`cd services/browser-worker && npx tsx --test src/input.test.ts`)
- Origin check: [`src/lib/http-origin.test.ts`](../../src/lib/http-origin.test.ts)
  (`npx tsx --test src/lib/http-origin.test.ts`)

## Acceptance walkthrough (manual)

1. Configure an allowlisted dummy login page with two-step code.
2. Start a browser task; when the agent detects the login page, the session
   enters `takeover`.
3. In the (resizable, letterboxed) panel: click the username field, type, tab,
   paste the password, submit, enter the second-step code.
4. Click **Return control to agent** — the agent re-observes and can identify
   features on the signed-in page.
5. Negative paths: another user POSTs to `/input` → 404; typing in chat →
   nothing reaches the page; dispatch with a stale epoch after handback →
   rejected; grep logs/artifacts → no dummy secret present.
