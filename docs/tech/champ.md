# Champ · Phase 7 local pilot

Champ turns a reviewed brief into a recurring public-page check. It shares [background task](background-tasks.md) admission, recovery, budgets, approvals, owner inbox and administration. The feature starts disabled.

## Enable on a test installation

1. Follow the [background worker setup](background-tasks.md#enable-on-a-test-installation). Rebuild the app, task worker and browser worker together. Start the app to initialize the tables before enabling the pilot. The task-worker image includes eSpeak NG for offline English narration.
2. Under **Admin → Browser → Platform policy and limits**, enable both browser tools, Cloud, background execution, **Allow scheduled comparisons** and **Champ responsibilities and private reports**. Approve public hosts on both the app and browser worker. The comparison switch separately controls ordinary chat comparisons. Check the shared daily limits and the per-start estimate.
3. Open an owned conversation with web access and select **Champ** in the Chat header. **My Day** is also available at `/champ`. Check the worker heartbeat. A saved responsibility can wait while the worker is offline.

## Try a weekday brief

Use a private conversation containing a request like “At 7 a.m. weekdays in America/Nassau check these pages for announcements and prepare a podcast.” Include the approved public URLs. In **New responsibility**, choose **Use last chat request**. This reads the latest user message in that conversation only when requested. Check the suggested time, frequency, public URLs, quoted phrase and output. Enter a future weekday, set the limit and review the preview before saving.

The objective labels the work. Structured fields control execution. Automatic suggestions use simple text matching. Champ does not execute arbitrary instructions, search the entire web, run page scripts, use desktop or saved credentials, submit forms, publish websites or send external messages.

| Setting | Behavior |
|---|---|
| Frequency | One future run, daily, weekdays, weekly or after an approved sync. The clock uses the chosen IANA zone. The scheduler catches up the most recent missed slot and prevents overlapping runs. A complete check can defer the next check by the selected 0–120 minutes. An incomplete check leaves the earliest time in place. |
| Research | Read 1–10 public HTTPS pages. Optionally search for one case-insensitive phrase within the first 100,000 visible characters. Capture up to 400 characters per source. With link discovery enabled, follow same-origin links breadth first up to two levels and ten pages total. The worker considers up to 500 anchors per page and returns at most 30 unique candidates. Queries, credentials, fragments, nonstandard ports, downloads marked by the page and nofollow links are excluded. |
| Health | Check whether each listed address serves readable HTML. Compare availability and failure reasons. The check does not measure application functionality, browser performance or uptime percentages. |
| Cost | Each run has at most three charged attempts per page. The preview multiplies the page limit by three and the configured estimate. The owner ceiling must cover that maximum. Shared daily and concurrency limits still apply. Reads within a run are spaced by at least two seconds after each successful or missing checkpoint. |
| Approval | Sign-in and redirect pages default to missing. If requested, pause for an owner decision to retry the original public URL or cancel. The decision expires after ten minutes. Neither option follows the redirect or supplies credentials. |
| Delivery | **My Day** lists private findings and their source links. The PDF has a findings page and a source index. The selected spreadsheet or slides are generated on demand. The optional WAV podcast narrates source excerpts in English for up to five minutes. Short inputs produce shorter recordings. Audio failure leaves the written report available. |
| Alerts | The Tasks inbox receives one notice for the first result, changed findings, newly missing coverage or recovery. Identical checks remain in activity without another report notice. Quiet hours delay report notices. Approvals and operational problems remain visible. |
| Connector | Select an owned, connected Notion knowledge binding. Each new successful sync created after consent triggers one check per responsibility. Only sync metadata is used. The worker rechecks binding revision, connection generation, organization and ownership. Disconnecting or changing the grant blocks reuse. Re-select the binding and review the new brief to restart. |
| Website follow-up | Open the report to draft a Dev creation or maintenance request with the approved URLs. Edit and copy it for review. The copied draft stays on the page. A health report for an owned live project can also start a [reviewed Dev handoff](champ-dev-handoffs.md). Websites retains release control. |

## Privacy and operations

An eligible chat is owned by the user and belongs to the current organization or is an uncategorized personal conversation. Each responsibility and run is pinned to the current owner and organization. Evidence, exports and audio expire after 24 hours from the first observation. Existing cleanup removes expired outputs. Closed run metadata and settings follow browser retention. Active and suspended briefs persist. Baselines use hashes of the last complete check. Partial coverage never replaces that baseline.

**Suspend** stops scheduling and cancels current work. **Edit and resume** requires another preview. Editing resets the baseline and cancels unfinished work. Previous closed runs retain their original settings unless **Forget prior guidance** is selected. **Delete** removes the brief, runs, outputs, event receipts and associated alerts. Administrative audit and usage totals remain. The original chat is independent.

Disable the Champ switch to block new work, reads and report access without changing regular comparisons. Owners can still suspend or delete responsibilities. Keep both workers on the private service network. Measure database growth during the pilot, particularly for WAV recordings of up to approximately 13 MB per run.

## Validation and release gates

- Run [Champ tests](../../src/lib/task-runs/champ.test.ts) alongside the [background suite](background-tasks.md#verification-and-release-gates) with the disposable PostgreSQL socket. Set `ESPEAK_DATA_PATH` to the parent directory of `espeak-ng-data` and put `espeak-ng` on the test path for real narration. Keep the test bundle where Node can resolve the project's PDF, spreadsheet and slide packages.
- Run `node scripts/test-champ.cjs` with the browser worker Playwright package and a matching Chromium installation. This smoke uses synthetic owner responses. Run the browser worker and existing viewer and operations checks too.
- Before release, test the matching Compose images with two accounts, a connected test binding and approved public pages. Confirm weekday delivery, worker restart, source revocation, quiet-hour delivery, audio playback, cleanup and organization isolation in the installed app. Validate actual content quality with the intended public sources. No live schedule or external delivery is created by these fixtures.
