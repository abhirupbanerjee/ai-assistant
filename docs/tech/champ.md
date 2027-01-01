# Champ and background tasks

[Set up the worker](#background-comparisons) · [Test a source](#paste-and-test-a-source) · [Schedule a brief](#try-a-weekday-brief) · [Investigate a website](#website-handoffs)

Champ turns a reviewed brief into a recurring public-page check. It shares [background task](#background-comparisons) admission, recovery, budgets, approvals, owner inbox and administration. The feature starts disabled.

## Enable on a test installation

1. Follow the [background worker setup](#start-the-worker). Rebuild the app, task worker and browser worker together. Start the app to initialize the tables before enabling the pilot. The task-worker image includes eSpeak NG for offline English narration.
2. Under **Admin → Browser → Platform policy and limits**, enable both browser tools, Cloud, background execution, **Allow scheduled comparisons** and **Champ responsibilities and private reports**. Public HTTPS pages are allowed by default. The comparison switch separately controls ordinary chat comparisons. Check the shared daily limits and the per-start estimate.
3. Open an owned conversation with web access and select **Champ** in the Chat header. **My Day** is also available at `/champ`. Check the worker heartbeat. A saved responsibility can wait while the worker is offline.

## Public website policy

Paste a site directly in CHAMP. New domains require no configuration changes or restarts. CHAMP never adds the host to a shared browser list. CHAMP, Chat comparisons and public interactive Cloud sessions share one policy. Deploy the matching browser worker first, then update the app and task worker. Older workers cannot serve the authenticated `/champ-read`, `/comparison-read` and `/public-sessions` routes. Saved profiles retain their separate host restrictions.

Under **Admin → Browser → Platform policy and limits**, use **Blocked public domains and their subdomains** for exceptions. A comma-separated entry such as `example.org` blocks the domain and every subdomain, including on existing schedules. Leaving it empty allows any otherwise eligible public site. Administrators can also disable optional JavaScript rendering across CHAMP. The legacy `CHAMP_RENDER_HOSTS` and `BROWSER_ALLOWLIST` settings do not control these three routes.

The **Block threats with HaGeZi TIF Mini** switch defaults to on, including for existing installations without a saved preference. An explicit opt-out is preserved. See the [publisher’s terms and sources](https://github.com/hagezi/dns-blocklists/blob/main/sources.md). The browser worker downloads the [domain list](https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/wildcard/tif.mini-onlydomains.txt) on first use and refreshes it on demand after eight hours. The worker checks domains and subdomains locally before DNS lookup. Monitored URLs are never sent to the feed provider. A listed site or unavailable feed counts as a missing read after admission. A failed refresh retries on use after five minutes. The worker uses its last valid in-memory snapshot for up to 24 hours and refuses reads when the subscription is enabled without a usable snapshot.

CHAMP checks public IPv4 destinations over HTTPS, pins the checked address for each request and rejects private networks, cloud metadata endpoints, credentials and custom ports. It does not sign in or follow redirects. A domain absent from a threat feed can still be unsafe.

## Paste and test a source

In **My Day → New responsibility**, paste up to ten HTTPS pages separated by spaces or lines. CHAMP recognises Markdown links, removes duplicates and common tracking parameters, adds HTTPS to bare hostnames and shows the exact addresses to be checked. For a # fragment, choose whether to remove it. A client-side route may identify a different page, so check the result before saving.

- Listed pages can use one each of tab, category, lang and numeric page. The first three accept 1–64 letters, digits, underscores or hyphens. Page accepts 1–6 digits. Credentials, unknown parameters and nonstandard ports are rejected. Never paste a sign-in link. Chat comparisons and discovered links keep the stricter query-free rules.
- **Test URL** makes one anonymous read of that address using the selected mode and phrase. It counts against the same start, concurrency and daily budgets as a background attempt. It creates no schedule, alert or saved report. Test feedback distinguishes policy restrictions, login, redirects, unreadable content and suspected JavaScript shells. A successful preview shows only what the chosen reader can see.
- **Bahamas Bonfire**. Paste [Open Public Opportunities](https://bahamas.bonfirehub.com/portal/?tab=openOpportunities), select **Search public page text**, leave the phrase blank for all open opportunities and press **Test URL**. The portal root also selects this reader. CHAMP reads the same public JSON feed as this tab, without running the site’s scripts. A phrase filters names and references. The on-screen report and spreadsheet include each matching public opportunity, reference, link and closing time. Brief excerpts and narration are summaries. Check the portal for authoritative deadlines.
- The Bonfire reader compares all matching open entries by ID, name, reference and UTC deadline, independent of response order. It accepts at most 200 records. Invalid data, unexpected status or visibility, and excessive responses produce missing coverage. An explicit empty collection is a valid result. Existing schedules using the plain portal path retain the static reader until reviewed and saved again.
- **TCI Government Tenders**. Select **Search public page text** and paste the exact [government tender listing](https://www.gov.tc/publicservice/government-tenders). Leave the phrase blank for all rows. A phrase such as `TENDER NOTICE` filters each notice, case-insensitively. **Test URL** shows the matched count, total and linked notices. CHAMP reads the table without JavaScript. Changes inside linked documents or detail pages are outside this comparison.
- The first complete structured read establishes a baseline, including for an existing schedule previously using an excerpt. Later checks match by TR reference. Changes to the full notice, including extensions and closing dates, or to its link mark that reference as updated. Order and extra whitespace do not matter. A disappeared match contributes to the count of items no longer listed or matching. This does not establish cancellation. My Day and the spreadsheet show each current match. The two-page PDF and audio use summaries.
- A missing or empty table, detected pagination, more than 200 rows, ambiguous references or unexpected links give missing coverage. A valid nonempty table with zero phrase matches counts as complete. The last successful comparison survives incomplete reads. Rebuild the app and both workers together. Set `CHAMP_LIVE_TCI=1` in the disposable database test to perform live preview and scheduled reads through a local browser worker. Optionally point `CHAMP_TEST_WORKER` to the absolute path of its compiled server.js.
- **Other JavaScript pages**. Choose **Render JavaScript in an isolated browser** and **Test URL**. Only listed research pages can render. Bonfire uses its feed regardless. The worker runs a fresh sandboxed, offline browser and supplies at most 12 anonymous same-origin GET resources (scripts, stylesheets or JSON, up to 4 MB in aggregate). It rejects redirects, query-bearing subresources, cross-origin dependencies and form submissions. Cloudflare analytics beacons and Next.js navigation prefetches stay blocked without invalidating the current page. Sites needing external application scripts, login or delayed interaction may be incomplete. Check the preview. Rendered and static research use the same text comparison rules below.

Rebuild the app and both workers together. Start the app first to apply the short-lived URL test lease table. Use the existing disposable PostgreSQL test configuration for src/lib/task-runs/champ-urls.test.ts. The default test uses fixtures. Set CHAMP_LIVE_BONFIRE=1 for two anonymous live reads through an isolated local worker and optionally set CHAMP_TEST_OUTPUT to a new workbook path.

### Comparison coverage and the 400-character preview

CHAMP compares the visible text available at read time on general research pages, including approved JavaScript renders and discovered pages. **Test URL** and private reports show the number of normalized characters scanned. The 400-character preview shows the start of the page or context around the first match. An alert can be valid even when two previews look identical.

- **Leave the phrase blank** to compare the entire visible body and page title. Whitespace is normalized. A rotating banner or live timestamp can trigger a change.
- **Enter an exact phrase** to compare all matching lines, in order, anywhere on the page. Matching is literal and case-insensitive. CHAMP compares the original wording, including case, on each matching line. Multiple hits on one line count separately. A phrase spanning line breaks includes all lines it touches. Changes to unrelated lines are ignored. Losing all matches is a change.
- **Coverage limits** apply to the captured page. Hidden markup, link destinations without visible text changes, linked documents and content requiring further interaction are outside generic text comparison. Bonfire and TCI retain their specialized comparisons. Website health still checks readability. Ordinary Chat background comparisons retain their sampled behavior.
- **Incomplete reads** preserve the last complete baseline. HTML downloads remain limited to 2 MB. The text reader rejects a body or title longer than 4,000,000 UTF-16 units before normalization, including script-generated text. It never treats a truncated prefix as the complete page.

The [worker](../../services/browser-worker/src/champ-text.ts) computes a versioned SHA-256 digest locally. The [app](../../src/lib/task-runs/read-page.ts) verifies the reader and comparison scope. The [report](../../src/lib/task-runs/champ-report.ts) uses the digest and match count independently of preview text. CHAMP keeps short-lived evidence and hash-only baselines. It does not store full page bodies or produce a line-by-line diff.

Deploy the app, browser worker and task worker together. Existing general research schedules use the new reader automatically. The first complete read establishes a fresh baseline for each upgraded source. This upgrade alone sends no change alert. A worker returning only legacy excerpts cannot establish a full-text baseline. No schema migration is required.

## Try a weekday brief

Use a private conversation containing a request like “At 7 a.m. weekdays in America/Nassau check these pages for announcements and prepare a podcast.” Include the public URLs. In **New responsibility**, choose **Use last chat request**. This reads the latest user message in that conversation only when requested. Check the suggested time, frequency, public URLs, quoted phrase and output. Enter a future weekday, set the limit and review the preview before saving.

The objective labels the work. Structured fields control execution. Automatic suggestions use simple text matching. Champ does not execute arbitrary instructions, search the entire web, use desktop or saved credentials, submit forms, publish websites or send external messages.

| Setting | Behavior |
|---|---|
| Frequency | One future run, daily, weekdays, weekly or after an approved sync. The clock uses the chosen IANA zone. The scheduler catches up the most recent missed slot and prevents overlapping runs. A complete check can defer the next check by the selected 0–120 minutes. An incomplete check leaves the earliest time in place. |
| Research | Read 1–10 public HTTPS pages. Compare all visible text or every line matching one case-insensitive phrase. TCI and Bonfire compare all matching entries. With link discovery enabled, follow same-origin links breadth first up to two levels and ten pages total. The worker considers up to 500 anchors per page and returns at most 30 unique candidates. Queries, credentials, fragments, nonstandard ports, downloads marked by the page and nofollow links are excluded. |
| Health | Check whether each listed address serves readable HTML. Compare availability and failure reasons. The check does not measure application functionality, browser performance or uptime percentages. |
| Cost | Each run has at most three charged attempts per page. The preview multiplies the page limit by three and the configured estimate. The owner ceiling must cover that maximum. Shared daily and concurrency limits still apply. Reads within a run are spaced by at least two seconds after each successful or missing checkpoint. |
| Approval | Sign-in and redirect pages default to missing. If requested, pause for an owner decision to retry the original public URL or cancel. The decision expires after ten minutes. Neither option follows the redirect or supplies credentials. |
| Delivery | **My Day** lists private findings and their source links. The PDF has a findings page and a source index. Spreadsheets, slides, Mermaid diagrams and infographics are generated on demand. Mermaid groups numbered sources by change and includes editable .mmd source. The PNG infographic summarizes coverage, changes and findings. Both visuals use the private report and expire with it. The optional WAV podcast narrates source excerpts in English for up to five minutes. Short inputs produce shorter recordings. Audio failure leaves the written report available. |
| Alerts | The Tasks inbox receives one notice for the first result, changed findings, newly missing coverage or recovery. Identical checks remain in activity without another report notice. Quiet hours delay report notices. Approvals and operational problems remain visible. |
| Connector | Select an owned, connected Notion knowledge binding. Each new successful sync created after consent triggers one check per responsibility. Only sync metadata is used. The worker rechecks binding revision, connection generation, organization and ownership. Disconnecting or changing the grant blocks reuse. Re-select the binding and review the new brief to restart. |
| Website follow-up | Open the report to draft a Dev creation or maintenance request with the approved URLs. Edit and copy it for review. The copied draft stays on the page. A health report for an owned live project can also start a [reviewed Dev handoff](#website-handoffs). Websites retains release control. |

## Privacy and operations

An eligible chat is owned by the user and belongs to the current organization or is an uncategorized personal conversation. Each responsibility and run is pinned to the current owner and organization. Evidence, exports and audio expire after 24 hours from the first observation. Existing cleanup removes expired outputs. Closed run metadata and settings follow browser retention. Active and suspended briefs persist. Baselines use hashes of the last complete check. Partial coverage never replaces that baseline.

**Suspend** stops scheduling and cancels current work. **Edit and resume** requires another preview. Editing resets the baseline and cancels unfinished work. Previous closed runs retain their original settings unless **Forget prior guidance** is selected. **Delete** removes the brief, runs, outputs, event receipts and associated alerts. Administrative audit and usage totals remain. The original chat is independent.

Disable the Champ switch to block new work, reads and report access without changing regular comparisons. Owners can still suspend or delete responsibilities. Keep both workers on the private service network. Measure database growth during the pilot, particularly for WAV recordings of up to approximately 13 MB per run.

## Validation and release gates

- Run the [browser comparison tests](../../services/browser-worker/src/champ-text.test.ts) with Chromium and [schedule tests](../../src/lib/task-runs/champ-urls.test.ts) with disposable PostgreSQL. Verify that changes beyond 100,000 characters and later phrase matches trigger alerts, while unchanged checks, unrelated lines in phrase mode and whitespace differences stay quiet.

- Run [Champ tests](../../src/lib/task-runs/champ.test.ts) alongside the [background suite](#verification-and-release-gates) with the disposable PostgreSQL socket. Set `ESPEAK_DATA_PATH` to the parent directory of `espeak-ng-data` and put `espeak-ng` on the test path for real narration. Keep the test bundle where Node can resolve the project's PDF, spreadsheet and slide packages.
- Run `node scripts/test-champ.cjs` with the browser worker Playwright package and a matching Chromium installation. This smoke uses synthetic owner responses. Run the browser worker and existing viewer and operations checks too.
- Before release, test the matching Compose images with two accounts, a connected test binding and approved public pages. Confirm weekday delivery, worker restart, source revocation, quiet-hour delivery, audio playback, cleanup and organization isolation in the installed app. Validate actual content quality with the intended public sources. No live schedule or external delivery is created by these fixtures.

## Background comparisons

**Local pilot, disabled by default.** In an existing chat, select **Auto** or **Cloud**, disconnect any shared tab and open **Background tasks**. Enter 2–10 distinct public HTTPS pages, optionally enter a phrase such as “monthly price”, check the estimated maximum and select **Start comparison**. Closing chat leaves the job running. Reopen the same conversation to see progress and private results. The panel polls every five seconds while open.

The comparison displays a timestamped excerpt per source for the owner to compare. It uses no model, desktop grant, profile, credentials, arbitrary tools or external delivery. A script-dependent site may return incomplete content. Use supervised browsing for interactive pages. Website release checks stay separate.

### Start the worker

1. Use the matching app, task worker and browser worker builds with PostgreSQL. Set the existing worker shared secret. Enter eligible public HTTPS sites directly in Chat. No host list changes are needed. Keep both services on the internal network. The task process needs only `DATABASE_URL`, `BROWSER_WORKER_URL` and `BROWSER_WORKER_SHARED_SECRET`.
2. Add `--profile background` to the normal Compose invocation. For a configured local stack with the bundled database and vector store, run `docker compose --profile postgres --profile qdrant --profile background up -d --build app browser-worker task-worker`. The app initializes the tables. The worker retries while the database is unavailable. Start with one worker.
3. In **Admin → Browser → Platform policy and limits**, enable both browser tools, Cloud, **Read-only cloud comparisons in the background** and **Allow public page comparisons**. Turn on **Allow scheduled comparisons** separately to offer future runs. Scheduling defaults off. Review optional blocked domains, categories, limits and the estimated rate. Save, then reload chat. The conversation must allow web access. **Background tasks** disables new submissions when the queue worker has no heartbeat in the last minute. This heartbeat alone cannot prove that Chromium or the requested site is reachable.
4. To stop the pilot, disable the background setting. The next authorization check blocks further reads and result publication. Owners with access to their thread can still cancel. Stop the task worker after draining or cancelling pending work. A worker stop alone leaves unfinished work eligible for recovery until its deadline.

### Schedule a comparison

In an existing chat, enter the public URLs and optional phrase in **Background tasks**. Set **Run** to **Once later**, **Daily** or **Weekly**, choose the first local date and time, and enter an IANA time zone such as `America/Nassau`. Check the UTC preview, estimated maximum per run and catch-up preference, then select **Save schedule**. An owner can have up to 20 active schedules. Daily and weekly schedules continue until disabled or blocked.

- **Clock changes.** The [calendar](../../src/lib/task-runs/calendar.ts) preserves the chosen local time and weekday. Choose a valid first time. Future times skipped by a spring clock change do not run. If the clock repeats a time, the earlier occurrence runs once.
- **Downtime.** The worker checks the database clock between page reads. A start up to five minutes late is eligible by default. Later starts are skipped unless **Catch up once** was selected. The [scheduler](../../src/lib/task-runs/scheduler.ts) picks only the latest due occurrence, then advances to the next future time. A pending, paused or active previous run prevents overlap. Skipped runs appear in the inbox. The scheduler never replays a backlog.
- **Policy.** Each occurrence rechecks current permissions, blocked domains, price and capacity. Budget or queue exhaustion skips the occurrence. Lost permission or a changed rate blocks the schedule. Review policy and create a new schedule to restart it. Disabling a single schedule stops future occurrences. To stop an existing run, cancel it separately. Turning off scheduling in platform policy also blocks further execution of scheduled reads at the next authorization check.

### My tasks

After the first submission, open **Tasks** above the chat to see activity across your conversations in the active organization. The unread count refreshes every 30 seconds while the tab is visible. The open panel refreshes every five seconds.

| View | Actions |
|---|---|
| Runs | Open a comparison to see progress, private excerpts, timestamps and costs. Pause, resume or cancel an eligible run. |
| Approvals | Review an interrupted page and decide whether to retry the original public URL or cancel. |
| Schedules | Check the time zone, next occurrence, last success, catch-up preference and maximum estimate. Disable future runs here. To change the inputs, disable the old schedule and create a new one. |
| Inbox | Open a run or mark an item read. Muting routine completions applies to future alerts in this organization. Changed results, approval requests, failures, blocks, skipped occurrences and administrator interventions still appear. |

The panel lists up to 100 entries per view with active work and unread alerts first. Alerts stay in the app. For ordinary Chat background tasks, each successful scheduled comparison saves a digest of the ordered titles, headings and excerpts. The next success reports a change if these fields differ. This only detects changes in the sampled evidence. A digest contains no recoverable page text.

### Administration

Open **Admin → Browser** and refresh to see the worker heartbeat, queue size and age, failures and estimates for recent runs. The task section lists up to 200 active items and the 50 latest interventions and rejected operations. A super administrator can inspect all organizations. An administrator needs an active organization for the task section and can inspect and stop tasks only within it. The task audit omits destinations, input phrases and excerpts. Cancellation and schedule shutdown require the current generation. Refresh if the target changed.

The platform settings include separate switches for background execution, scheduling, comparison capability, Cloud, Champ and Dev. The [Champ pilot](champ.md) uses its own switch alongside background, Cloud and scheduling permissions. The [Dev review pilot](dev.md) uses an independent switch and needs no queue worker.

### Controls and limits

| Control | Behavior |
|---|---|
| Pause or cancel | Immediately invalidates the current lease. A request already sent may finish. The worker discards its late result. Cancel closes the run permanently. Ending an interactive browser session or changing the chat browser mode leaves an independent run intact. |
| Resume | Rechecks permissions, original price, destinations and remaining budget. Only an unverified read may be repeated. A new comparison gets a new run ID. |
| Login or redirect | HTTP 401, 403, a password or one-time code input, or an HTTP redirect stops the read. The owner can authorize a fresh attempt at the **same URL** once within ten minutes or cancel. No credentials are accepted. A different destination requires a new comparison. |
| Runtime | Thirty minutes from submission, including pauses. Three attempts per page, including lost leases and approved retries. A worker claims one page for up to 30 seconds and renews every three seconds. |
| Capacity | At most 100 live runs across the installation and five per owner. One active read per user and two per organization by default, also subject to the shared browser concurrency limit. |
| Cost | Admission checks the remaining pages at one attempt each. Before **each** attempt, the worker reserves one start and the configured cloud rate against the user's background limits and the shared browser bucket. Failed and interrupted attempts count. The displayed maximum includes all retries. Concurrent consumption can pause a later step. Estimates are separate from actual provider bills. |
| Daily limits | Defaults are 50 background attempts per user and 500 shared browser starts per organization. Unaffiliated users have individual browser buckets. Optional spend limits in cents require a positive rate. Counters roll over at midnight UTC. |

### Execution and privacy

The [owner API](../../src/app/api/task-runs/route.ts) authenticates the user and checks the thread and active organization. A request ID deduplicates repeated submissions. The [store](../../src/lib/task-runs/store.ts) binds a fixed, versioned plan to the run. An optional owned foreground plan ID provides provenance. The background worker never changes foreground plan steps. Legacy stale-plan and timeout recovery cannot mark background steps skipped.

The [queue consumer](../../src/lib/task-runs/worker.ts) runs independently of HTTP requests. The [engine](../../src/lib/task-runs/engine.ts) uses PostgreSQL row locks to claim work and generation checks to reject stale decisions and writes. It releases database locks before making requests. A successful checkpoint saves the evidence and advances the step in one transaction. A replacement worker can repeat an interrupted GET after lease expiry. The unique result key permits one saved result per step. The worker also closes expired runs. The thread panel reports expiry even when the worker is offline.

The [browser service](../../services/browser-worker/src/public-read.ts) makes a single anonymous GET to an eligible host at a validated public IPv4 address. It accepts HTML up to 2 MB and renders offline in a fresh sandboxed Chromium context with scripts disabled. For ordinary Chat background comparisons it searches the first 100,000 visible text characters and returns at most 400 characters of context. An empty match means the phrase was absent from that sample. Avoid secrets in source paths and phrases. Query strings, fragments and embedded credentials are rejected.

PostgreSQL holds the input URLs, phrase and run history under the browser retention setting (default 30 days after the run deadline). Excerpts are hidden after 24 hours and purged during app cleanup. The thread panel shows the latest 25 runs with ongoing work first. Results are owner-scoped and withheld when policy blocks access. Task events contain identifiers and outcomes, excluding page contents and destinations. Deleting the thread cascades to schedules, runs, decisions, results, alerts and events. Active schedules retain their inputs and last comparison digest. Inactive schedules become eligible for cleanup after the browser retention period and removal of linked runs. Alerts and administrative audit records also expire under that retention policy.

### Verification and release gates

- Run `src/lib/task-runs/route.test.ts` and `src/lib/task-runs/engine.test.ts` with the project's TypeScript test tooling. For the database cases use a disposable PostgreSQL 16 cluster with a private Unix socket, role `pilot`, database `postgres` and port 5432. Set `TASK_TEST_SOCKET` to its socket directory. The test creates and drops a random schema.
- Set `TASK_WORKER_BIN` to the bundled worker file to enable the process restart case. Build with `node_modules/.bin/esbuild src/lib/task-runs/worker.ts --bundle --platform=node --target=node24 --external:pg-native --outfile=/tmp/task-worker.cjs`. The test uses a synthetic loopback browser service, terminates its own consumer during page two and advances lease expiry in the fixture. It checks that the replacement reads only page two and the scheduled occurrence has one run and one completion alert. The fixture also exercises competing schedulers, overlap, clock shifts, approval replay, muted notifications, revocation and administrator isolation.
- Run the browser worker tests including `public-read.test.ts` and the [browser interaction checks](browser-operations.md#local-validation). The React smoke exercises chat and administration with synthetic responses.
- Before release, exercise the Compose stack with approved public test pages and two accounts. Close and reopen chat, restart the worker, verify one result per page and test revocation, expired approvals, budget exhaustion and cancellation. Check sandbox startup and the network policy on the actual host.

Before enabling recurrence on a deployment, test a one-time run and a daily schedule across a worker outage with catch-up both on and off. Verify the inbox in a second session and confirm tenant isolation on the administration dashboard. [Remembered cloud sign-in](cloud-profiles.md) is available only through supervised Cloud sessions. Public comparisons and schedules reject saved sign-ins. See [Champ](champ.md) for the Phase 7 owner experience. Child workflows, paid generation and Dev execution remain outside this pilot.

## Website handoffs

The local pilot connects one completed Champ website health report to a supervised Dev investigation and one optional post-release public check. It is off by default. It supports owned Website Projects with an active live revision in maintenance. The existing copyable request remains available for other sites and creation briefs.

### Enable handoffs

1. Use matching application, task worker and browser worker builds. Let the application finish its task and site migrations before starting the updated task worker. Check the database and worker heartbeat as described in [background tasks](#background-comparisons).
2. Configure [Website Projects](dev.md#private-websites), [Champ](champ.md) and [Dev review](dev.md). Check the public website with **Test URL** in CHAMP. Verify that the project is live, unpaused, owned by the account and visible to Dev.
3. Under **Admin → Browser → Platform policy and limits**, enable **Owner-reviewed Champ to Dev website handoffs** (`handoffsEnabled`). Keep the existing Champ, background, scheduling, cloud and Dev review switches enabled. For a private repair also enable **Dev file changes and isolated Python builds and tests** and **Dev website creation and private revisions**. A desktop grant, GitHub access and a code runner are unnecessary.
4. Start with a dedicated test site and two owners. Keep automatic delegation off. This pilot has no standing rule, model-driven action or implicit publishing permission.

### Walk through a handoff

1. In **Champ → My Day**, create a **Website health** responsibility for a specific public HTML page. Use an objective suitable for the project owner. Include any desired timing and budget in the reviewed responsibility.
2. Open its completed report within the 24-hour evidence window. When handoffs are enabled, Champ checks for missing simple fragment targets such as `#contact` in the first 500 links of the offline HTML. The check makes no additional requests. A nonzero count contributes to change detection. Pages with a base override skip this check. A dynamic page can supply targets later.
3. Choose **Review Dev handoff**. Select one matching approved source. Check the objective, expected result, project, revision, evidence reference and remaining budget. **Approve Dev handoff** records one investigation. A report cannot start a second investigation. A site with an open handoff must finish or cancel that work before another report can take it.
4. Choose **Investigate in Dev → Inspect navigation**. Dev reads the pinned HTML and revision file list. It checks quoted local links to static HTML pages and simple in-page targets. External URLs, scripts, query-based routes, masked source, pages above 128 KiB and unsupported markup require separate review. Dev stops at 50 findings. The source check does not visit links or use a desktop browser.
5. For a supported finding, select an existing destination. **Preview link repair** changes one literal attribute, checks that the number of unresolved links drops by one and shows a script-disabled HTML preview. Stylesheets and external assets are omitted. Review the exact before and after destinations. **Save private repair** requires that preview's single-use approval within five minutes. The Website Project receives a new private revision with fresh verification and approval requirements. Other files, login settings and collection policies are preserved.
6. Follow **Review in Websites**. Inspect the full preview there, run verification, then make the separate owner decisions to approve and deploy the exact revision. A failed smoke check prevents release. Feedback or **Decline proposal** ends the handoff. Cancelling or declining preserves saved files and leaves Website Projects in charge of its independent release controls.
7. Return to the original report or Dev and choose **Refresh handoff**. Refresh reconciles the saved revision with Websites history. A different draft, rollback or changed version invalidates pending work. After publication choose **Approve Champ verification** for one public read of the original approved page. If the remaining budget cannot cover one launch, verification is unavailable.
8. View **Shared activity** on the same report. Champ records the observation time, readability, estimated cost and fragment count when available. A readable page can still have broken links. The check does not click through the site or establish functional correctness.

### Lifecycle and controls

- The server uses the signed-in owner and active organization. It rechecks the original thread, subscription and source restrictions, saved consent, site ownership, report expiry, policy and revision. A changed policy can invalidate an existing review even if the switch is subsequently restored.
- The durable handoff records the parent run, source step, scope and revision pins, progress, finding count and draft reference. The owner-facing view resolves evidence from the original report. No raw chat history, account secrets, desktop permissions or earlier approvals become authority for another operation.
- A verification uses the original budget and the regular worker admission limits. It has one launch, one URL, no discovery and no child report. It cannot issue another handoff or move the next scheduled run. An interrupted or unsuccessful verification remains unverified.
- **Cancel handoff** stops linked work while the underlying responsibility continues. Suspending, editing or disabling the responsibility also stops outstanding child work. Deleting or forgetting the responsibility clears its linked report data. Expiring the original report removes the handoff and verification record during cleanup. Saved website revisions remain under the website retention policy. Operation records follow the existing audit retention rules.
- To disable the pilot, turn off `handoffsEnabled`. Workers reauthorize on claim, heartbeat and checkpoint. Cancellation remains available to the original owner. Do not interpret cancellation as a rollback of a separately deployed website.

### Release checks

Run `src/lib/dev/handoff.test.ts` with the other Dev and task tests using a disposable PostgreSQL socket and a Node version compatible with the installed SQLite binding. Include the compiled task worker for process-recovery coverage. Run the browser worker's public-read tests and `node scripts/test-handoff.cjs` with local Chromium.

Before enabling a production pilot, verify the same flow on a controlled staging subdomain with two accounts. Check failed verification, rejected release, stale revision, policy revocation while queued, cancellation in flight, remaining budget and actual post-release evidence. Confirm that neither the live website nor a different owner's project changes during a private repair.
