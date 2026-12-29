# Keep mobile Chat running through screen lock and app switching

Implementation and validation · 28 December 2026 · Baseline `053e7be4`

**After the server accepts a prompt, the phone can disconnect.** A long-lived Node process runs the request and PostgreSQL records its progress. The browser follows the same submission when the user returns. This applies to ordinary Chat and to Consulting, including its final writing stage.

**Deployment boundary.** This implementation assumes the existing self-hosted application stays alive. A server restart can interrupt the work. A separate worker, an event replay log, resumable team workspaces and background notifications remain future work. The production incident predates the fix.

## What the user should experience

1. **Send.** Keep unconfirmed text recoverable while setting up the conversation. After acceptance, the user can lock the phone or switch apps immediately. Work continues without an open page, background timer or network connection to the phone.
2. **Return while running.** Automatically reopen the same conversation, show “Checking progress…” immediately, then show the current stage, such as “Reading sources”, “Consulting · Step 5 of 7” or “Preparing the report”. The stage remains expandable. A suspended page keeps an open Operations panel open. After a reload, tap the stage to see recent activity. Keep updating through completion without resubmission.
3. **Return after completion.** Show the saved answer and verified files exactly once. Preserve any new draft. If the user has scrolled up, provide a visible jump to the answer.
4. **Return offline.** Label the last known state with its time. Recheck automatically as connectivity returns. For a cold offline launch, the [service worker](../../public/sw.js) supplies a public page that retries the original GET when online. Keep private chat data out of its cache. Never claim fresh progress without a server response.
5. **Exceptions.** A genuine approval, expired permission, explicit Stop, deadline, budget limit or service failure must have a visible outcome. A mobile disconnect alone must never trigger any of these decisions.

**Proposed timing targets** on a healthy network are a status request within one second of returning, a current stage or saved answer within three seconds, and a visible update within five seconds of the next server transition. Measure from return or restored connectivity. These targets still need production measurement.

## Validation evidence

The reported Consulting run began at 12:57:33 PM Nassau time and failed at 1:09:53 PM on step 4 with `disconnected`. No assistant message followed. The record establishes connection loss, but cannot identify what closed the connection. The temporary drafts are gone. This historical run needs an explicit new submission to produce an answer.

[MDN documents app switching](https://developer.mozilla.org/en-US/docs/Web/API/Document/visibilitychange_event) as a visibility change. [Chrome’s lifecycle guide](https://developer.chrome.com/docs/web-platform/page-lifecycle-api) describes frozen pages with suspended callbacks and discarded pages requiring a reload. Save identity before leaving and support both warm and cold returns.

### Before the fix

Thirteen isolated Chromium scenarios used the real Chat components at 390 × 844 with touch enabled. Temporary variants of the [phone fixture](../../scripts/test-phone-chat.cjs) supplied simulated stream events, thread responses, visibility changes, freeze and restore or reload. They exercised the baseline UI. They did not execute providers, a worker, a real lock screen or the proposed fix.

| Scenario group | Cases | Observation |
|---|---:|---|
| Healthy stream after return | 2 | Both the next specialist step and ordinary writing stage appeared. |
| Connection lost, answer already saved | 1 | The first thread read recovered the answer. |
| Connection lost, answer saved shortly after return | 2 | Both showed only the prompt. Ordinary Chat made one read and missed the answer during a further 5.5 seconds of observation. |
| Open but stalled reader | 1 | Step 4 stayed visible with zero thread refreshes despite a saved answer. |
| Stream ended without a completion event | 3 | Two partial answers appeared final. One empty stream left the prompt alone. |
| First refresh returned 503, then connectivity returned | 1 | The prompt stayed alone. The online event triggered no follow-up thread read. |
| Reload at the current URL or via a direct thread link | 2 | The current URL opened a new chat. The direct link loaded the prompt, omitted progress and stripped the thread ID from the URL. |
| Reload during initial thread creation | 1 | The draft had cleared before any generation request was sent. |

The [original streaming path](../../src/app/api/chat/stream/route.ts) treated a dropped phone connection as a reason to stop a specialist. The browser also depended on the streaming connection and could miss answers saved after a single recovery read. The current implementation separates those two lifetimes.

## How it works

1. [ChatWindow](../../src/components/chat/ChatWindow.tsx) assigns a submission ID before thread creation and source setup. It keeps pending text and the specialist selection in account, organization and tab scoped storage until acceptance. If delivery is uncertain, the composer offers to restore the draft. Check uploads, approvals and other settings before submitting it again. Recovery never submits the prompt automatically.
2. [PostgreSQL](../../src/lib/chat-runs/store.ts) locks the thread at admission, checks ownership and active organization, and enforces one active submission per thread. A fingerprint protects against reusing an ID for a different request. The [message transaction](../../src/lib/db/compat/threads.ts) associates the saved prompt with its run before acknowledgment. The answer and completed state commit together. The registry's last step can finish before Chat writes the answer.
3. The [stream reader](../../src/lib/chat-runs/observer.ts) detaches on disconnect or excessive backlog. The server continues retrieval, team work, writing and delivery. The [strict source gate](../../src/lib/connectors/strict-chat.ts) retains its own policy, expiry and checkpoint rules. Approval payloads stay with the running process. Reconnecting cannot grant a permission or extend an approval deadline.
4. The [return handler](../../src/hooks/useChatRun.ts) remembers the active thread and submission. An ordinary Chat URL also retains the thread ID while a turn is active. [Opening the workspace](../../src/components/layout/ChatWorkspace.tsx) checks access, respects explicit navigation and restores the conversation. If both the URL and storage are lost, use Recent chats to reopen it.
5. During an active turn, visible pages read [the current status](../../src/app/api/threads/%5BthreadId%5D/run/route.ts) at startup and every three seconds. The stream and saved status share a progress version. If the stream goes silent, the next successful check shows any newer stage without waiting for a wake event. Live progress takes over as soon as it catches up. Visibility, browser restore, focus, network recovery and stream loss trigger immediate checks. Transient failures retry with backoff up to 15 seconds. A disconnected phone sees stage changes and the final saved message. It does not replay missed token chunks. [Thread reads](../../src/app/api/threads/%5BthreadId%5D/route.ts) can explain historical Consulting disconnects when the last prompt matches a failed registry step.
6. [Stop](../../src/app/api/chat/stop/route.ts) cancels the specific submission. A Stop marker covers a race with admission. A cancellation that wins the database race blocks a late answer. A previously committed answer is retrieved if completion wins. Cancellation cannot undo already executed external actions.

The [startup migration](../../src/lib/db/kysely.ts) creates `chat_runs`. The server renews a 90-second lease every ten seconds. Progress timestamps change on new stages and activity, independently of renewal. A stale writer cannot publish. The next read reports interruption and periodic cleanup updates the row. The system never automatically repeats a potentially billed call after process failure. Message and thread deletion cascade to associated rows. Unbound terminal rows expire after one day.

The running app keeps a [bounded activity snapshot](../../src/lib/chat-runs/activity.ts) in memory for each active submission. The authorized thread and status reads return the matching version of the panel, including up to 100 log entries, 50 tool calls and 32 skills. Recovery shows who handed work to whom and which revision was requested. It omits intermediate draft text, raw tool errors and custom style instructions. Closing the run releases the snapshot. This assumes a single app process serving both the stream and the recovery reads.

## Local verification

- [Mobile continuity](../../scripts/test-mobile-continuity.cjs) runs the actual components in Chromium with controlled streams and status responses. On phone and laptop layouts, it checks that progress advances during a silent stream and that a delayed status response cannot overwrite newer live progress. It also covers freeze and return, an app switch with partial text, offline retries, reload, loss of tab storage, completion while away, failure, a lost send, duplicate receipt, final-read failure, New chat and Stop before and after publication.
- [Registry and Chat](../../scripts/test-agent-registry.cjs) runs [disconnect and cancellation cases](../../scripts/test-chat-runs.cjs) in a disposable PostgreSQL schema. Simulated providers drive the real Consulting team through a revision. The fourth invocation disconnects, the fifth completes and only one answer is committed. A separate ordinary turn loses its reader during writing. Other cases cover access checks, legacy failure messages, replay, cancellation, expiry and cleanup.
- [Service worker](../../scripts/test-workspace-cache.cjs) tests a loopback origin, cold offline navigation, reconnection at the same URL and absence of cached private HTML. The [phone](../../scripts/test-phone-chat.cjs), [desktop](../../scripts/test-desktop-chat.cjs), [picker](../../scripts/test-agent-picker.cjs) and [export](../../scripts/test-html-recovery.cjs) fixtures cover related regressions.

## Release checks

| Scenario | Pass condition |
|---|---|
| Lock Android Chrome or iOS Safari for 15 minutes during Consulting. Repeat by switching apps with the screen on during ordinary research and file creation. Include installed mode where supported. | Observe server progress while away. Return before completion and see the same job advance to another stage. Repeat with completion while away. One saved reply, working files and the next draft intact. |
| Expand Operations, lock during an agent step, then return during a revision. Repeat after discarding the tab. | Check that the panel can expand, skills and completed tool calls are visible, the revision is current and a new log entry arrives during the same step. Check that repeated reads add no duplicates. |
| Close the connection, switch networks, reload or let the browser discard the tab. | One submission, no partial text presented as final, no unexpected Stop. Verify provider usage, final message ID and timing on the deployed app. |
| Try a real approval, a revoked grant, expired access, strict selected sources and Advanced mode. | No automatic approval, no additional sources and no delivery after confirmed cancellation. Verify the single-process approval resolver. |
| Restart the application during an isolated test. | The run reports interruption after lease expiry. Verify existing attachments before any manual retry. |

Drain active requests before a planned restart. Roll out the updated application and service worker together. Verify the database migration, status endpoint, Stop and final answer retrieval before testing on phones. A full restart-resilient worker would require protected step checkpoints, operation receipts, reauthorization and a policy for uncertain paid calls. Keep private team drafts out of progress records.
