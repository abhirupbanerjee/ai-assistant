# Phase 3 · Supervised browser interactions

Start with the [pilot setup](hybrid-browser-pilot.md). Upgrade the app and worker together, reload the unpacked companion and start fresh sessions. Use the Chromium version bundled with the worker's pinned Playwright release. An older engine can accept a fill command without updating the page.

## Enable a controlled trial

In **Admin → Tools**, enable both browser tools and specify a short list of approved sites. Start Browser Task has three independent settings.

| Setting | Effect |
|---|---|
| Limit cloud agent to observation and navigation | Enabled by default. Turn off for supervised forms, hover, Tab navigation, scrolling, waits and history actions. Form changes require an explicit session task and owner review. |
| Allow reviewed plain text file transfers during cloud takeover | Off by default. Enable before creating the session. The viewer checks the current policy again for each decision. |
| Allow scroll requests reviewed in the desktop companion | Off by default. The user can decline each scroll. Approval never refreshes the shared snapshot. |

Use a test account on a test site. The application cannot infer every side effect of a site's scripts. Review each proposed step, especially pages that save input automatically. Disable interactive permissions and end pilot sessions to roll back. Saving tool settings invalidates previous desktop shares and open viewer streams.

## Cloud viewer

- **Hide panel** keeps the session active until idle expiry. Use **Sessions** in the original conversation to reopen an owned session. **End session** closes the remote browser context and its tabs.
- **Pause automation** prevents new agent observations and commands and clears pending steps. An operation already executing can finish. **Resume automation** allows fresh observations. **Take over** suspends model access and lets you interact directly. Return control after finishing private steps.
- Type an approved address and choose **Go** or **+**. Use the arrows for history, reload, zoom or full screen. Up to six tabs can stay open. Popups remain separate. Selecting a tab or navigating manually places it in takeover. Inspect the page before returning control.
- Agent proposals for form changes, supported clicks, hover, keyboard focus changes and history navigation expire after one minute. **Allow once** authorizes the displayed step and asks the assistant to observe again when chat is available. **Decline** stops the step and pauses automation. The worker checks the policy version, tab, document and target again. No approval can be replayed.
- Payment, sign-in, uncertain controls and final submissions require direct user interaction. Website confirmation dialogs can be accepted or dismissed by the owner during takeover. Other native dialogs are dismissed. Verify the page's actual result before relying on it.
- During takeover, choose a file input or initiate a download. Only UTF-8 plain text files up to 128 KiB with simple .txt filenames are eligible. Downloads must originate on the same origin. The worker temporarily stages a download before validation. **Save text file** sends the reviewed content to your device as reviewed-download.txt. **Send file** can make the file available to the site immediately. Decline or let the request expire to discard it. Files are never passed to the model through this channel.

## Desktop companion

Keep the companion open on the explicitly shared document. **Focus tab** in chat requests local confirmation. Approved scrolling applies to that same document only. A new page or popup requires fresh sharing. Perform typing, clicks, login and file operations directly in your browser. The assistant only sees the snapshot you explicitly reviewed. The companion shows recent local decisions and can revoke access.

## Validation before release

1. Exercise the worker tests with the matching Chromium, including the synthetic multi-step form, final click, dialogs, popup, login handback and transfer decisions in [supervision.test.ts](../../services/browser-worker/src/supervision.test.ts).
2. Run `TEST_CHROMIUM_PATH=/path/to/chromium node scripts/test-browser-viewer.cjs` from the repository root for the viewer smoke test with mocked app responses. Run the [companion fixture](../../scripts/test-browser-companion.cjs) and separately verify the real toolbar permission, screenshot capture, focus, rejection, revocation and reconnect in Chrome and Edge.
3. Run a signed-in chat against the app and worker with two organizations. Verify session isolation, policy changes during review, hide and reopen, ending an expired session, and continuation after an approved step.
4. Confirm that rejected transfers produce no file on the receiving device or page. Inspect the audit records for action and outcome only. Verify no typed values, file contents or screenshots appear in those records.
