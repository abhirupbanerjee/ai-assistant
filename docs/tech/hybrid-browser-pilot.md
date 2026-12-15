# Hybrid browser pilot · phases 0–2

The application supports an isolated Playwright worker and a Chrome or Edge companion that shares one reviewed snapshot with one existing conversation. Desktop sharing is opt-in and read-only. It does not control the desktop browser or send cookies to the server.

See [Phase 3 supervised interactions](browser-supervision.md) for optional controls and file review.

## Enable a test installation

1. Start the application against a development PostgreSQL instance. Its startup migration adds provider, organization, grant and routing fields to browser sessions plus a browser audit table. Existing session rows default to Cloud. The migration fills missing Auto and read-only settings with true and preserves explicit choices. Cloud clicks, fills and selection require an explicit read-only setting of false. Start fresh sessions after upgrading the app and worker together. Old sessions without an organization binding may be unavailable after organization changes.
2. For Desktop, configure the app's existing Redis connection and a stable 64-hex-character `DATA_SOURCE_ENCRYPTION_KEY`. Use a Redis release supporting GETDEL. No cloud worker secret is needed for Desktop. Cloud still requires its existing URL, shared secret and matching worker build.
3. In Chrome or Edge, open Manage extensions, enable Developer mode and use **Load unpacked** on [extensions/browser-companion](../../extensions/browser-companion). Pin the extension. Optionally set `BROWSER_EXTENSION_IDS` on the app to a comma-separated list of approved installation IDs. Without that list, the companion endpoint accepts Chromium extension origins with valid one-time pairing or grant credentials.
4. In **Admin → Tools**, enable Start Browser Task and Continue Browser Task for the pilot. Set the allowed domains to the approved hosts, enable desktop snapshots and restrict the desktop organization IDs as appropriate. An empty domain list denies all sites. An empty organization list allows every organization otherwise authorized for the tool. Keep internal hosts disabled unless explicitly approved. Use the cloud agent read-only setting for the pilot. Disable the cloud provider to test Desktop by itself.
5. Leave **Allow automatic browser routing** enabled for Auto. Disabling it requires an explicit Desktop or Cloud selection for interactive browsing.
6. Enable screenshots only for approved content and select a tool-capable vision model for chart questions. Enable web search, extraction and desired document tools separately. Selected-source conversations do not permit interactive browsing.

## Share a tab

1. In an existing conversation, choose **Browser → Auto** or **Desktop**, select **Share tab** and copy the two-minute link. Do not send it in chat.
2. On the destination page select the companion toolbar action. Check the origin and edit or remove text. HTML tables are separate from page text. Deselecting tables excludes structured rows and masks tables in the image. Changing the checkbox discards any existing image preview. Check the new preview before sharing. To share an image, preview it and optionally drag a region. A region limits the image only. Clear text and deselect tables for an image-only question.
3. Paste the link into the extension, verify the assistant origin, allow access to the assistant server and confirm your own recipient address. Use HTTPS or loopback for local development. Do not use links supplied by another person.
4. Keep the review window open. When the chat shows the shared origin, ask a question. The snapshot is frozen. Sharing new content requires a new pairing. The extension checks the document every six seconds. Loss of contact invalidates access after at most twenty seconds without a heartbeat. Access expires after five minutes even if the window remains open.
5. **Disconnect** disables the chat browser preference. Choose Auto again to resume normal routing. Closing the viewer hides it. The review window, chat disconnect control and desktop viewer can revoke the grant.

Desktop content is sent to the assistant and may be processed by its configured model. A user-reviewed screenshot can contain private information outside masked fields. A grant cannot retract material already sent, answered or exported. The app stores encrypted snapshot bytes temporarily in Redis. Grant metadata includes the origin, conversation, organization, device credential hash and an opaque tab identifier. Audit records contain actor, provider, origin, action, outcome, timing and session identifiers. Application responses, citations and documents follow ordinary chat retention. Configure retention and access for database backups, Redis and audit records before a broader rollout.

## Routing and evidence

- Auto favors explicitly shared content, then authorized tools. Simple public search and URL summaries prefer available search or extraction tools. General tool selection remains model-assisted. Private-task detection is heuristic. Select Desktop explicitly for private work.
- While a snapshot is selected, the tool loop limits calls to browser reads, document generation and clarification. Disconnect before doing separate public research. No automatic transfer between providers is supported.
- Cloud observes the rendered page and extracts bounded visible text, tables and paginated controls. Desktop exports up to 12,000 text characters and a limited set of reviewed tables. Large tables can be truncated or rejected. Origin-only citations on Desktop avoid sharing private URL paths. Cloud removes queries and fragments.
- For an Excel export, request a workbook with the original captured tables and source references in the same turn. The spreadsheet generator accepts current-turn evidence IDs, imports literal rows and appends a source sheet with timestamps. Narrative documents and presentations use model-selected evidence through the existing generators.
- Image bytes are supplied as multimodal messages to vision-capable models. Other models receive text and table evidence. No external model is needed for the offline message-format tests.

## Pilot checks

| Test | Expected result |
|---|---|
| Cloud disabled, two users and two organizations | Only the original owner in the original organization and thread can use the grant. |
| Replay a link or change origin during review | Access fails. The old snapshot cannot authorize a fresh page. |
| Stop sharing, close the window, or let the device sleep | The assistant cannot read again after revocation or lease expiry and cannot fall back to Cloud. |
| Disable and re-enable Desktop between heartbeats | Old links and shares stay invalid. A fresh pairing works. |
| Disable Cloud while viewing a live page | The viewer clears the last frame on its next event and stops reconnecting. |
| Deselect tables and preview a new image | HTML table values are absent from page text and structured rows. The preview masks tables. |
| Ask for a public URL summary in Auto without a share | An eligible extraction tool can handle the request. |
| Share an image-only chart with values omitted from text | Verify the actual model's answer against the chart on both providers. |
| Export a table with a missing price and a formula-like string | Verify the workbook preserves the blank and literal values and identifies the source and time. |
| Start cloud sign-in and return control | Verify the private step stays out of model observations, then inspect the fresh page. |

## Rollback and reauthorization

Disable desktop snapshots to stop new shares. Saving either browser tool changes the policy version, even for unrelated edits. Previous pairing links and desktop grants then fail validation, including after a quick disable and re-enable. The next heartbeat or grant validation removes rejected snapshots. Unreachable clients leave encrypted data subject to the five-minute expiry. Open cloud viewers recheck access before forwarding each batch of events and clear the last frame on policy loss. Reopen permitted cloud sessions manually. Keep the cloud worker and app on compatible builds.

## Local extension regression

Run `TEST_CHROME_PATH=/path/to/chrome node scripts/test-browser-companion.cjs` from the repository root using Chrome for Testing. The fixture grants a temporary extension copy access to loopback and supplies a synthetic page screenshot. It checks the preview mask, text, submitted tables, approved and declined scroll requests and revocation. Verify native toolbar activation and capture separately in Chrome and Edge.

The site builder's independent server verification and release process is unchanged. Desktop control, remembered cloud profiles, scheduled work and unattended recovery remain outside this release.
