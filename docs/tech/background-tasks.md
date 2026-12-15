# Background page comparisons · Phases 5A–5C

**Local pilot, disabled by default.** In an existing chat, select **Auto** or **Cloud**, disconnect any shared tab and open **Background tasks**. Enter 2–10 distinct public HTTPS pages, optionally enter a phrase such as “monthly price”, check the estimated maximum and select **Start comparison**. Closing chat leaves the job running. Reopen the same conversation to see progress and private results. The panel polls every five seconds while open.

The comparison displays a timestamped excerpt per source for the owner to compare. It uses no model, desktop grant, profile, credentials, arbitrary tools or external delivery. A script-dependent site may return incomplete content. Use supervised browsing for interactive pages. Website release checks stay separate.

## Enable on a test installation

1. Use the matching app, task worker and browser worker builds with PostgreSQL. Set the existing worker shared secret and add approved public names to both the browser worker's `BROWSER_ALLOWLIST` and the app's **Allowed hosts**. Keep both services on the internal network. The task process needs only `DATABASE_URL`, `BROWSER_WORKER_URL` and `BROWSER_WORKER_SHARED_SECRET`.
2. Add `--profile background` to the normal Compose invocation. For a configured local stack with the bundled database and vector store, run `docker compose --profile postgres --profile qdrant --profile background up -d --build app browser-worker task-worker`. The app initializes the tables. The worker retries while the database is unavailable. Start with one worker.
3. In **Admin → Browser → Platform policy and limits**, enable both browser tools, Cloud, **Read-only cloud comparisons in the background** and **Allow public page comparisons**. Turn on **Allow scheduled comparisons** separately to offer future runs. Scheduling defaults off. Set allowed hosts, categories, limits and the estimated rate. Save, then reload chat. The conversation must allow web access. **Background tasks** disables new submissions when the queue worker has no heartbeat in the last minute. This heartbeat alone cannot prove that Chromium or the requested site is reachable.
4. To stop the pilot, disable the background setting. The next authorization check blocks further reads and result publication. Owners with access to their thread can still cancel. Stop the task worker after draining or cancelling pending work. A worker stop alone leaves unfinished work eligible for recovery until its deadline.

## Schedule a comparison

In an existing chat, enter the public URLs and optional phrase in **Background tasks**. Set **Run** to **Once later**, **Daily** or **Weekly**, choose the first local date and time, and enter an IANA time zone such as `America/Nassau`. Check the UTC preview, estimated maximum per run and catch-up preference, then select **Save schedule**. An owner can have up to 20 active schedules. Daily and weekly schedules continue until disabled or blocked.

- **Clock changes.** The [calendar](../../src/lib/task-runs/calendar.ts) preserves the chosen local time and weekday. Choose a valid first time. Future times skipped by a spring clock change do not run. If the clock repeats a time, the earlier occurrence runs once.
- **Downtime.** The worker checks the database clock between page reads. A start up to five minutes late is eligible by default. Later starts are skipped unless **Catch up once** was selected. The [scheduler](../../src/lib/task-runs/scheduler.ts) picks only the latest due occurrence, then advances to the next future time. A pending, paused or active previous run prevents overlap. Skipped runs appear in the inbox. The scheduler never replays a backlog.
- **Policy.** Each occurrence rechecks current permissions, allowed hosts, price and capacity. Budget or queue exhaustion skips the occurrence. Lost permission or a changed rate blocks the schedule. Review policy and create a new schedule to restart it. Disabling a single schedule stops future occurrences. To stop an existing run, cancel it separately. Turning off scheduling in platform policy also blocks further execution of scheduled reads at the next authorization check.

## My tasks

After the first submission, open **Tasks** above the chat to see activity across your conversations in the active organization. The unread count refreshes every 30 seconds while the tab is visible. The open panel refreshes every five seconds.

| View | Actions |
|---|---|
| Runs | Open a comparison to see progress, private excerpts, timestamps and costs. Pause, resume or cancel an eligible run. |
| Approvals | Review an interrupted page and decide whether to retry the original public URL or cancel. |
| Schedules | Check the time zone, next occurrence, last success, catch-up preference and maximum estimate. Disable future runs here. To change the inputs, disable the old schedule and create a new one. |
| Inbox | Open a run or mark an item read. Muting routine completions applies to future alerts in this organization. Changed results, approval requests, failures, blocks, skipped occurrences and administrator interventions still appear. |

The panel lists up to 100 entries per view with active work and unread alerts first. Alerts stay in the app. Each successful scheduled comparison saves a digest of the ordered titles, headings and excerpts. The next success reports a change if these fields differ. This only detects changes in the sampled evidence. A digest contains no recoverable page text.

## Administration

Open **Admin → Browser** and refresh to see the worker heartbeat, queue size and age, failures and estimates for recent runs. The task section lists up to 200 active items and the 50 latest interventions and rejected operations. A super administrator can inspect all organizations. An administrator needs an active organization for the task section and can inspect and stop tasks only within it. The task audit omits destinations, input phrases and excerpts. Cancellation and schedule shutdown require the current generation. Refresh if the target changed.

The platform settings include separate switches for background execution, scheduling, comparison capability, Cloud, Champ and Dev. The [Champ pilot](champ.md) uses its own switch alongside background, Cloud and scheduling permissions. The [Dev review pilot](dev.md) uses an independent switch and needs no queue worker.

## Controls and limits

| Control | Behavior |
|---|---|
| Pause or cancel | Immediately invalidates the current lease. A request already sent may finish. The worker discards its late result. Cancel closes the run permanently. Ending an interactive browser session or changing the chat browser mode leaves an independent run intact. |
| Resume | Rechecks permissions, original price, destinations and remaining budget. Only an unverified read may be repeated. A new comparison gets a new run ID. |
| Login or redirect | HTTP 401, 403, a password or one-time code input, or an HTTP redirect stops the read. The owner can authorize a fresh attempt at the **same URL** once within ten minutes or cancel. No credentials are accepted. A different destination requires a new comparison. |
| Runtime | Thirty minutes from submission, including pauses. Three attempts per page, including lost leases and approved retries. A worker claims one page for up to 30 seconds and renews every three seconds. |
| Capacity | At most 100 live runs across the installation and five per owner. One active read per user and two per organization by default, also subject to the shared browser concurrency limit. |
| Cost | Admission checks the remaining pages at one attempt each. Before **each** attempt, the worker reserves one start and the configured cloud rate against the user's background limits and the shared browser bucket. Failed and interrupted attempts count. The displayed maximum includes all retries. Concurrent consumption can pause a later step. Estimates are separate from actual provider bills. |
| Daily limits | Defaults are 50 background attempts per user and 500 shared browser starts per organization. Unaffiliated users have individual browser buckets. Optional spend limits in cents require a positive rate. Counters roll over at midnight UTC. |

## Execution and privacy

The [owner API](../../src/app/api/task-runs/route.ts) authenticates the user and checks the thread and active organization. A request ID deduplicates repeated submissions. The [store](../../src/lib/task-runs/store.ts) binds a fixed, versioned plan to the run. An optional owned foreground plan ID provides provenance. The background worker never changes foreground plan steps. Legacy stale-plan and timeout recovery cannot mark background steps skipped.

The [queue consumer](../../src/lib/task-runs/worker.ts) runs independently of HTTP requests. The [engine](../../src/lib/task-runs/engine.ts) uses PostgreSQL row locks to claim work and generation checks to reject stale decisions and writes. It releases database locks before making requests. A successful checkpoint saves the evidence and advances the step in one transaction. A replacement worker can repeat an interrupted GET after lease expiry. The unique result key permits one saved result per step. The worker also closes expired runs. The thread panel reports expiry even when the worker is offline.

The [browser service](../../services/browser-worker/src/public-read.ts) makes a single anonymous GET to an approved host at a validated public IPv4 address. It accepts HTML up to 2 MB and renders offline in a fresh sandboxed Chromium context with scripts disabled. It searches the first 100,000 visible text characters and returns at most 400 characters of context. An empty match means the phrase was absent from that sample. Avoid secrets in source paths and phrases. Query strings, fragments and embedded credentials are rejected.

PostgreSQL holds the input URLs, phrase and run history under the browser retention setting (default 30 days after the run deadline). Excerpts are hidden after 24 hours and purged during app cleanup. The thread panel shows the latest 25 runs with ongoing work first. Results are owner-scoped and withheld when policy blocks access. Task events contain identifiers and outcomes, excluding page contents and destinations. Deleting the thread cascades to schedules, runs, decisions, results, alerts and events. Active schedules retain their inputs and last comparison digest. Inactive schedules become eligible for cleanup after the browser retention period and removal of linked runs. Alerts and administrative audit records also expire under that retention policy.

## Verification and release gates

- Run `src/lib/task-runs/route.test.ts` and `src/lib/task-runs/engine.test.ts` with the project's TypeScript test tooling. For the database cases use a disposable PostgreSQL 16 cluster with a private Unix socket, role `pilot`, database `postgres` and port 5432. Set `TASK_TEST_SOCKET` to its socket directory. The test creates and drops a random schema.
- Set `TASK_WORKER_BIN` to the bundled worker file to enable the process restart case. Build with `node_modules/.bin/esbuild src/lib/task-runs/worker.ts --bundle --platform=node --target=node20 --external:pg-native --outfile=/tmp/task-worker.cjs`. The test uses a synthetic loopback browser service, terminates its own consumer during page two and advances lease expiry in the fixture. It checks that the replacement reads only page two and the scheduled occurrence has one run and one completion alert. The fixture also exercises competing schedulers, overlap, clock shifts, approval replay, muted notifications, revocation and administrator isolation.
- Run the browser worker tests including `public-read.test.ts` and the [browser interaction checks](browser-operations.md#local-validation). The React smoke exercises chat and administration with synthetic responses.
- Before release, exercise the Compose stack with approved public test pages and two accounts. Close and reopen chat, restart the worker, verify one result per page and test revocation, expired approvals, budget exhaustion and cancellation. Check sandbox startup and the network policy on the actual host.

Before enabling recurrence on a deployment, test a one-time run and a daily schedule across a worker outage with catch-up both on and off. Verify the inbox in a second session and confirm tenant isolation on the administration dashboard. [Remembered cloud sign-in](cloud-profiles.md) is available only through supervised Cloud sessions. Public comparisons and schedules reject saved sign-ins. See [Champ](champ.md) for the Phase 7 owner experience. Child workflows, paid generation and Dev execution remain outside this pilot.
