# CHAMP monitoring redesign and release plan

> Design proposal. For implemented controls, setup and verification use the [Champ guide](champ.md). Check the running version before treating any proposed workflow as available.

17 December 2026 · Feasibility review · Proposed for the next release

**Proceed with Phases 1–3 for private public-web monitoring.** Keep My Day, move the existing form into Advanced settings and retain the task scheduler. Let the model propose a plan. Only the server can approve its inputs for execution, and only the user can activate it. Make reliable detection on the chosen announcements page a release gate for that use case.

**Plan CBOB separately.** A prototype using illustrative data is feasible now. Production supervision depends on approved datasets, institution assignments, governed rules, evidence retention and a private Compass integration. None of those permissions follow from access to a public website.

## What the user would see

> **What would you like CHAMP to monitor?**
>
> Every weekday morning, review the Central Bank's website for new regulatory announcements, prepare a short briefing and notify me of any changes.

With a unique approved catalogue match and an eligible private conversation, show one review card. The following example assumes a configured Nassau preset and a tested announcement listing.

| Review item | What the card shows | How CHAMP decides |
|---|---|---|
| Name and scope | Regulatory announcements · private to you · named organisation and conversation | Suggested title and verified context |
| Schedule | Weekdays at 7:00 AM, America/Nassau · exact first date and next three runs | Recurrence from instruction, time and zone from presets |
| Evidence | Approved listing title and exact URL · new and revised entries · no linked-page reads | Versioned catalogue entry and tested comparison rule |
| Output | Short written brief with dated items and source links, available for 24 hours | Requested output and retention policy |
| Alerts | Private Tasks inbox on changes, coverage loss, recovery or action required · show quiet hours | Requested preference within policy |
| Cost and execution | Background · one page · up to three charged starts per run · show current ceiling and weekly estimate | Server rate, page limit and retry policy |

**Activate monitor** · **Modify instructions** · **Advanced settings**

If two listings match, ask “Which page should I follow?” with approved titles and URLs. If no match exists, request an approved URL or explain how to request one. If only generic excerpt comparison is available, explain its coverage and offer that narrower check for explicit review. Never claim to count announcements from a page digest.

> Make that 8 AM instead and prepare a podcast every Friday.

Show the difference before activation. Move the weekday run to 8 AM and add narration to Friday’s written report at that time. **Recommended default** is a single Friday read and one comparison baseline. State that this narrates Friday’s findings. If the user wants a separate collection time, propose a second weekly schedule with its own first run, baseline, extra cost and slot usage. If they mean a recap of the entire week, explain that prior evidence expires after 24 hours. Defer that option until a longer-lived summary has an approved retention policy.

## Findings from the current workspace

Reviewed `b5602e91` plus local changes, including the modified LLM client and uncommitted Projects/Compass work. These findings concern local code. No production access, activation or deployment was performed.

| Finding | Evidence and consequence |
|---|---|
| Setup is assisted form filling | [Editor](../../src/app/%28workspace%29/champ/page.tsx#L32) and [draft parser](../../src/app/champ/draft.ts) use optional latest-message import, regular expressions and a device zone. A direct visit requires an eligible chat and can default to the first listed conversation. The review omits the exact phrase. The objective labels the work. |
| A model client is available | [Internal completion](../../src/lib/llm-client.ts#L579) routes schema options differently across providers and returns text. Validate every response on the server. Check provider selection and usage accounting on the chosen route. |
| The public worker has a narrow input contract | [Definition](../../src/lib/task-runs/definition.ts), [reader](../../services/browser-worker/src/public-read.ts#L51) and [comparison](../../src/lib/task-runs/champ-report.ts#L31) support public HTML health or bounded text checks. Research compares title, heading, status and a 400-character excerpt at the start or around the first phrase match. A connector sync triggers a web check using metadata. |
| Review is enforced by the UI | [CHAMP API](../../src/app/api/champ/route.ts) and [save](../../src/lib/task-runs/champ.ts#L141) revalidate a submitted body, but a save does not require proof of the reviewed preview. [Definition revision](../../src/lib/task-runs/definition.ts#L17) excludes cadence and first start. Bind the full reviewed schedule to activation. |
| Scheduling and admission are reusable | [Calendar](../../src/lib/task-runs/calendar.ts), [scheduler](../../src/lib/task-runs/scheduler.ts#L64), [store](../../src/lib/task-runs/store.ts#L42) and [engine](../../src/lib/task-runs/engine.ts) already handle wall time, catch-up, overlap, owner and organisation checks, budgets, leases and retry decisions. One schedule has one cadence and one output. |
| Run history and reports have different lifetimes | [My Day](../../src/lib/task-runs/champ.ts#L23) limits activity to 50. [Page selection](../../src/app/%28workspace%29/champ/page.tsx#L164) also depends on that slice. [Cleanup](../../src/lib/db/task-run-migration.ts#L168) removes expired reports and results separately from retained run metadata. History cannot reconstruct expired findings. |
| Some exceptions never create runs | [Dispatch](../../src/lib/task-runs/scheduler.ts#L78) can issue missed, overlap, capacity or blocked schedule alerts. A run-only attention list would silently lose these. |

### Local verification

Nine tests passed across [CHAMP](../../src/lib/task-runs/champ.test.ts), [engine](../../src/lib/task-runs/engine.test.ts) and [routes](../../src/lib/task-runs/route.test.ts). The [synthetic mobile smoke](../../scripts/test-champ.cjs) passed. Tests used Node 20 and a disposable PostgreSQL 19 cluster. Repeat on the supported deployment version before release. The optional worker process restart and real eSpeak narration branches were not exercised.

Additional temporary probes reproduced the following behaviors. Add permanent regression tests in the indicated phases.

| Probe | Observed result | Required outcome |
|---|---|---|
| Feed the two example instructions to the current parser | First request produced weekdays at 07:00 with no URL. The follow-up alone produced a one-time 08:00 podcast. | Resolve an approved listing or ask. Preserve the weekday plan and show the Friday addition in Phase 2. |
| Change only the next check time after a complete run, then replay identical evidence | Stored digest cleared. The second run became a baseline and unread alerts increased from one to two. | Unchanged result and zero extra notices in the foundation fix. |
| Change a notice after 550 unchanged characters of navigation in offline Chromium | Both successful reads returned identical 400-character excerpts and identical evidence. | Detect the new item on a supported listing or clearly limit the claim in Phase 1. |
| Seed 53 retained runs including a valid older report | My Day returned 50 and omitted the report. Direct authorised retrieval succeeded. | Reach all 53 across pages and resolve the report link independently in Phase 3. |

## Delivery order and acceptance criteria

| Work package | Depends on | Relative effort | Exit condition |
|---|---|---|---|
| Foundation fixes | Existing CHAMP | Small–medium | Reschedule preserves comparison state and the complete review is visible |
| 1A. Presets and interpreter | Foundation | Medium | Validated draft from a complete request, no execution |
| 1B. Announcement detection | Named source and representative HTML | Medium per listing pattern | Reliable item changes proven on fixtures and pilot page |
| 2. Clarification and activation | 1A, plus 1B for item monitoring | Medium–high | One reviewed activation, safe edits and Friday delivery |
| 3. Dashboard and history | Foundation, Phase 2 for draft actions | Medium–high | All retained authorised runs and outstanding decisions reachable |
| 4. Persistent observations | Stable evidence identities and retention decision | Medium–high | Repeat findings update one issue through resolution |
| 5. CBOB and Compass | Phase 4, approved data and entitlements | High | Isolated read-only pilot passes governance and access tests |

Begin the Phase 3 query work alongside Phase 1. The announcement adapter gates the named listing, so unrelated health checks can roll out independently. Estimates are relative engineering scope. Source variability and internal-data approvals are the largest uncertainties.

### Foundation — preserve trust in changes

- In [responsibility edits](../../src/lib/task-runs/champ.ts#L158), separate the comparison key from the execution revision. Compare canonical ordered source URLs, mode, exact phrase, discovery depth and limit, extraction version and relevant source scope. Preserve `last_success`, `last_digest`, `last_attempt_digest` and `champ_snapshot` for timing-only changes. Reset on comparison changes or explicit Forget. Keep generation checks, lease cancellation and deletion semantics. Never replace the last complete baseline with partial results.
- Expand the review to show the exact match rule, phrase, discovery, first run, quiet hours, login behavior, delivery, costs and effects on in-flight work. Show what will reset. Verify unchanged → partial → repeated partial → recovery, and a changed phrase after rescheduling.
- Distinguish task heartbeat from browser access. Use [backgroundHostCheck](../../src/lib/browser/client.ts#L95) for saved hosts, intersect with app policy and keep the worker’s own enforcement. Distinguish a denied host from an unavailable check. Show the latter as unverified with a retry. Require verified hosts for new catalogue activation. Keep existing suspend and delete controls available.

### Phase 1 — turn text into a bounded draft

1. Add a proposed `src/lib/champ/` module for schemas, preset resolution, source lookup and interpretation. Add an authenticated same-origin `POST /api/champ/interpret` with the existing route’s bounded input and private response controls. Use the stated request, prior structured draft and necessary allowed choices only. Import the latest user message only on request. Do not send chat history, evidence, credentials or unrestricted catalogue data to the model.
2. Add scoped user preferences, organisation defaults and a versioned source catalogue via an additive migration and admin editor. Store aliases, approved URLs, owner scope, active revision and supported extraction rule. Apply hard policy first, then explicit instructions, user preset, organisation default and product default. Label each value’s origin. Use 07:00 for “morning”, local device zone when no preset exists, written brief, discovery off and background execution. Clarify ambiguous cadence, missing mandatory inputs or conflicting instructions. Never infer a source URL from a brand.
3. Use [createInternalCompletion](../../src/lib/llm-client.ts#L579) on an approved organisation route for setup and revisions only. Pass the verified organisation through [request context](../../src/lib/request-context.ts#L37) so a missing context cannot silently select default credentials. Require a strict schema with a suggested name, intent, source references, timing, output rules, notification preference and unresolved requirements. Map only supported values into the execution contract. Keep ownership, grants, rates, tool access, dates and budget decisions server-controlled. Bound input, tokens, timeout and per-user calls. Record model cost separately from browser estimates. Verify usage capture for each enabled route and show unavailable usage as unknown. On failure preserve the draft and offer the existing parser or Advanced settings with an explicit review.
4. For the announcement pilot, extend the public reader, [bounded outcome parser](../../src/lib/task-runs/definition.ts#L49), checkpoint and report together. Use a named, versioned listing extractor with bounded stable item IDs, titles, dates and evidence links. Keep hashes for comparison and short-lived evidence for display. Establish the first complete inventory as a baseline. Treat new IDs and changes to approved item fields as reportable events. Any judgement of regulatory significance needs a separate reviewed rule. Detect additions and amendments independently of layout or ordering. Mark missing structure, truncation or unreadable pages as incomplete. Do not interpret missing items as withdrawals automatically. Build a concise, cited brief from the detected items. No model calls are required for routine checks.

**Acceptance.** Test both example prompts, unknown and ambiguous sources, inaccessible hosts, invalid model responses, provider outage, negative instructions, DST transitions and Friday start dates. Verify a complete supported prompt has no manual fields. Confirm no schedules, public reads or external messages are created by interpretation. Test listing reorder, changed navigation, duplicate items, amended notices and failed extraction.

### Phase 2 — conversational revisions and approval

**Flow** · Draft → Clarification if needed → Review → Explicit activation → Scheduled. A revision invalidates the previous review. Keep draft state separate from live schedules and runtime approvals.

- Split the [page](../../src/app/%28workspace%29/champ/page.tsx) into a composer, review card and existing editor under Advanced settings. All paths use the same canonical draft and validation. Honour an eligible `?thread=` link and preserve `reviewFollowUp`. For standalone setup, offer a clearly labelled new private CHAMP conversation by default, created once on activation through the [thread factory](../../src/lib/db/compat/threads.ts#L58) using its transaction callback inside activation. Validate prospective access at preview and actual thread access before commit. Avoid silently attaching work to an unrelated recent chat.
- Store short-lived drafts with owner, active organisation, thread or pending conversation, revision, structured fields, unresolved questions and expiry. Proposed lifetime is 24 hours. Minimise free text, expire abandoned drafts and delete linked drafts on thread deletion or Forget. Apply validated patches to the expected revision only. Show additions, removals, defaults, next dates and cost differences. Clear stale selections on account or organisation changes.
- Add `revise`, `preview` and `activate` operations. Preview runs [prepare and authorize](../../src/lib/task-runs/champ.ts#L75) plus schedule and budget preflight. Bind a short-lived server review record to the complete canonical plan, owner, organisation, conversation choice, draft version, schedule ID and generation for edits, preset, policy, catalogue and rate revisions. Include cadence, local start, zone, outputs, delivery rules and any destructive choices. Never let model output set Forget or consent.
- Activate by review ID and idempotency key. Recheck access, source revisions, next start, budget and capacity under the admission transaction. Commit all reviewed schedules and the activation receipt together or none. Replaying the same request returns the original IDs. Reject altered or stale reviews and show the changed terms. Refactor [responsibility](../../src/lib/task-runs/champ.ts#L107) so Advanced and conversational saves share enforcement. Retire unreviewed direct saves after coordinated client rollout.
- For Friday narration add a versioned delivery rule evaluated against the scheduled occurrence in the monitor’s zone, including delayed catch-up. Extend definition revision, [report finalisation](../../src/lib/task-runs/champ-report.ts), [audio](../../src/lib/task-runs/champ-audio.ts) and delivery views. Keep old definitions and hashes valid. Distinct schedules need stable group and child IDs, explicit group versus single edit/suspend/delete, deterministic lock order and combined admission against the shared 20-active-schedule limit. If grouped activation is deferred, identify the extra schedule and require a separate reviewed setup.
- Calculate the maximum per run as approved page limit × three attempts × configured start rate. Show aggregate exposure for coincident schedules. At an illustrative 4¢ per start, one page costs at most 12¢ per check or 60¢ per five weekdays. A second Friday read raises that to 72¢. This estimates browser starts only. A ceiling is not a reservation. Keep daily and concurrency checks at execution.

| Decision point | Response |
|---|---|
| Clear supported request | Apply visible defaults and request one activation confirmation. |
| Conflicting or missing requirement | Ask one question with allowed choices. Keep unaffected fields intact. |
| Owner ceiling too low | Offer fewer pages or explicit approval of a revised ceiling within hard limits. A shared limit still blocks work. |
| Login or redirect | Surface missing coverage. When retry approval is enabled, offer original public URL retry or cancel until the decision expires, at most ten minutes. Never supply credentials or follow a redirect. Repeated failures should prompt source replacement or suspension. |
| Change or recovery | Notify privately and deduplicate repeats. Add an explicit changes-only baseline preference, preserve quiet hours and keep operational alerts visible. |
| External delivery or unsupported operation | Explain the limit and offer a private report. Any future send needs a separate authorised delivery capability and recipient review. |
| Supervisory escalation | Require a named authorised reviewer and recorded decision. Never infer escalation authority from activation. |

**Acceptance.** Reject stale tabs, altered schedules, revoked grants, expired reviews and cross-organisation replay. Test double-clicks, concurrent capacity changes and rollback when the second schedule fails. Verify one Friday read, weekday written reports, Friday-only audio, written fallback after audio failure and no retroactive changes to closed runs. Preserve the existing private export and [Dev handoff](champ.md#website-handoffs) paths.

### Phase 3 — make My Day the operational dashboard

| View | Primary content and action |
|---|---|
| Overview | Prompt, today’s changes and exceptions, next checks, worker status and links into filtered views. Compute counts from the complete authorised scope. |
| Monitors | Name, schedule and zone, last attempt, last complete check, finding, next run and cost ceiling. Edit, pause, resume, forget or delete with visible effects. |
| All runs | Stable, searchable history with monitor, time range, state, coverage, configured source and cost filters. Open an individual run from any page. |
| Needs attention | Unanswered drafts, active approvals with expiry, blocked schedules, missed starts, capacity, failures and incomplete coverage. Show the reason, evidence availability and valid next action. Keep acknowledgement distinct from approval. |
| Reports | Current written findings, PDF, applicable XLSX or slides and podcast state. Show exact expiry, audio fallback and existing handoff controls. |

**Data and API work**

- Keep `GET /api/champ` lightweight for Overview. Add paged `/api/champ/runs`, direct `/runs/{id}`, `/attention` and `/reports` reads. Reuse [owner and thread scope](../../src/lib/task-runs/store.ts#L32), [inbox](../../src/lib/task-runs/inbox.ts) and [report authorisation](../../src/lib/task-runs/champ.ts#L177). Apply scope to counts, filters, suggestions, cursors and detail. Withhold restricted data and recheck access on every export. Avoid sharing personal or cross-organisation rows.
- Use descending `(created_at, id)` keyset pagination with a bounded page size, filter-bound cursor and first-page watermark. Convert local date ranges to UTC with an exclusive upper bound. Search retained monitor labels and authorised configured sources. Keep filters in navigation state without putting sensitive text into shareable links. Poll live summaries separately so refresh cannot displace older pages. Resolve `?report=` directly.
- Add a partial index on `task_runs(user_id, organization_id, created_at DESC, id DESC)` for CHAMP parent runs in [task-run migration](../../src/lib/db/task-run-migration.ts). Measure monitor-specific queries and source filtering on realistic retained volumes before adding more indexes. Use current schedule data only for “next run”. Derive historical titles, sources and terms from the run snapshot. Nest Dev verification under the parent and count its cost once.
- Keep run state, coverage, change, report availability and schedule status separate. A completed run can have partial coverage. A skipped slot is a schedule event. Show checked versus discovered pages and the upper bound, rather than implying every discovery slot is required. Use item counts only with item-level evidence.
- Evidence and reports expire 24 hours after the first observation for report access. Keep run metadata under existing browser retention. Show “Report expired” and suppress downloads when appropriate. Never reconstruct expired excerpts. If longer-lived finding counts or child costs are required, approve a minimal metadata policy first. Do not silently carry evidence into search indexes or observation records.

**Acceptance.** Seed at least 125 mixed runs with identical timestamps, concurrent inserts, pending approvals, an older accessible report, expired evidence and two owners in two organisations. Traverse all pages without duplicate or missing retained IDs on a stable dataset. Verify direct links, filtered counts, source and cost boundaries, restricted access, expiry during viewing, organisation switching, keyboard operation and mobile navigation. Verify an exception outside the latest 50 still appears.

### Phase 4 — persistent observations and actions

Create separate observation, occurrence and action-history records. Start with deterministic signals such as persistent loss of coverage. Use a stable scoped key comprising organisation, authorised monitoring scope, subject, rule and applicable reporting period or action ID. Keep run ID as occurrence provenance. Enforce one open issue per key and idempotent occurrence writes.

Track first seen, last seen, severity, owner, acknowledgement, investigation, due date, resolution and reopening. Acknowledging an issue keeps it open. Resolve only on sufficient fresh evidence or an authorised recorded decision. Missing, stale or partial data cannot clear a breach. Preserve an audit trail and apply an approved retention, deletion and reassignment policy before storing durable observations.

**Acceptance.** Five identical daily breaches produce one issue with five occurrences. A retry adds none. A worsening condition triggers one update. An outage preserves the issue. Recovery and recurrence follow the agreed reopen rule.

### Phase 5 — CBOB monitoring and Compass investigation

The local [pilot](../../src/lib/projects/pilot.ts), [solution schema](../../src/lib/projects/model.ts), [dashboard](../../src/lib/projects/dashboard.ts) and [calculation code](../../public/solution-engine.js) provide illustrative data, metric definitions and example investigation questions. Use them for synthetic acceptance cases only. A production feed, assignment service and authorised Compass investigation endpoint were not demonstrated by this code.

1. **Data owners** approve read-only datasets, institution assignments, reporting periods, freshness limits, units, threshold applicability, rule versions and escalation roles. Cover capital adequacy, liquidity, non-performing loans and outstanding actions. Keep example percentages and shortfalls out of production configuration.
2. **Platform engineering** introduces a separate internal KPI execution type with its own admission and worker permissions. Reuse scheduling concepts and the dashboard. Keep the public browser path isolated. Accept allowlisted dataset IDs and typed rules only. Re-evaluate assignments at activation, each run, report retrieval, investigation and export. Fail closed on revocation.
3. **Supervisory users** review a dated management brief showing data vintage, coverage, trend window, formula and evidence references. Daily execution should distinguish fresh reporting periods from repeated reads. Show missing denominators, stale filings and disputed values explicitly. Reconcile calculations with independently approved expected results.
4. **Compass** opens an authenticated investigation using an opaque observation reference. Resolve institution, period, rule version and permitted evidence server-side. Offer View evidence, Review action and Acknowledge separately. Require an authorised decision before escalation or communication. Keep confidential data out of generated public sites and model prompts unless separately approved.

**Go-live gate.** Pilot synthetic data first, then run an approved read-only comparison against existing supervisory reports. Require sign-off on calculation parity, auditability, access removal between runs, reassignment, stale data and suppression of cross-institution details. Keep production KPI execution disabled until these dependencies exist.

## Rollout and rollback

1. Ship additive migrations, foundation tests and complete review first. Preserve existing rows, schedules, old definition hashes and report expiry. Test migrations twice and rehearse rollback with mixed versions.
2. Enable dashboard reads and draft generation separately for a pilot organisation. Validate supported prompts with the intended model and a real approved listing. Record clarification and correction rates, failed reads, duplicate alerts, planner cost, history latency and queue delay without logging raw instructions or evidence.
3. Enable activation only after compatible app, task worker and browser worker versions are installed. Run the [installed-stack checklist](champ.md#validation-and-release-gates) with two accounts, restart, host revocation, quiet hours, budget exhaustion, audio playback, cleanup and an actual weekday delivery. Update Help, the CHAMP guide and operational runbook.
4. Roll back by disabling new planning and activation, keeping compatible readers, Advanced settings with reviewed saves and existing schedules. Pause any schedules that require unsupported extractors or delivery versions before downgrading workers. Leave independent KPI and external delivery controls off.

**First implementation milestone.** Fix timing-only edits, complete the review card and decouple report links from the 50-row list. Lock in both regression cases. In parallel, identify one approved announcements listing and collect representative HTML fixtures. These steps establish the monitoring behavior before adding model-driven setup.
