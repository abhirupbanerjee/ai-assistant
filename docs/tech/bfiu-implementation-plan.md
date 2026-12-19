# BFIU Intelligence implementation plan

**Release status · 19 December 2026** — Local implementation and tests on the working tree based on `6528cc7e`. Keep the BFIU pilot private. Live provider writes, signed-in staging acceptance, legal-owner confirmation and a rollback rehearsal are outstanding. The later sections retain the target acceptance criteria. They do not certify deployment.

### Implementation record

| Wave | Implemented locally | Remaining release work |
|---|---|---|
| 0 | Dev attributes results to the actual provider. Sites and Dev show expandable revision history. Old status-only checks explicitly lack step outputs. | Check the historical signed-in revision after the reader and worker are deployed. |
| 1 | Header-based inbound and outbound imports, sheet previews, namespace handling, exact term lookup, retained business lineage, approved input versions and transitive eligibility. Smoke runs record bounded evidence in the existing revision history. | Review legacy mappings and unresolved cycles. Manually check image-only sources and G01–G04. Complete source-level duplicate, first-valid receipt and legal calendar verification. |
| 2 | Chat protects draft inputs and includes linked Dev decisions. Dev validates executable field IDs. Champ shows a shortened request with access to its original and checks the latest dated period. Sites distinguishes widget scope. The synthetic BFIU example adds separate K05 and K06 calculations, seven planned measures, four operating owners and executive review. Projects offers both architecture decks. | Verify live session handoffs, real host-policy messages, authenticated custom Site interactions and alert delivery. A widget refresh covers only the selected measure. Independent calculations on custom Sites still need mapping. |
| 2 · Files | Native diagram checks and render attempts, file digest history, missing formula caches, table header checks and on-demand review. Files with no available renderer retain an explicit incomplete result. | Full visual and semantic regression checks across sibling files, comprehensive automated repairs and review of uploaded Word layouts remain open. |
| 3 | Authenticated package preview, expiring one-use confirmation, deterministic ZIP, Markdown set, selected originals, draft Site files and delivery receipts. GitHub supports private creation for the connected personal owner or an allowlisted private repository and review branch. Drives accept a ZIP or individual files and can resume confirmed failures. | Confirm provider permissions, collision and interruption recovery, remote size and byte verification in staging. Existing repository review uses an entered base SHA and path changes. Organisation creation, automatic repository enrolment, full line diffs and resumable large transfers remain open. |
| 4 | Synthetic BFIU regressions, CBOB, original GBB and Operations comparisons, native object and LibreOffice render checks, PostgreSQL isolation tests and provider simulations. | No production rollout. Complete the signed-in, rollback and data-owner gates in section 8. |

### How to exercise the pilot

1. Apply the normal database migrations, including `2026-12-19-project-delivery-v1` and `2026-12-19-project-definitions-v2`. Update the app, task worker and browser worker together. Configure `PRIVATE_PROJECTS_ENABLED` and `PROJECT_DEFINITIONS_ENABLED` for the isolated pilot. Keep the existing Dev reviews, prototype, website hosting, preview and scheduling policies in effect.
2. In a separate private project, choose **New BFIU test version · Synthetic**. Review the workbook and tests before approval. The example uses fictional cutoff dates. Its reporting questions need legal review. It creates no live data, login or schedule.
3. For an upstream dependency test, import and approve the relevant business register before proposing executable meanings. Review and resolve each mapping, then approve it. For K05 use `timely` and `expected` in Dev and record confirmation. K06 uses `received` and `expected`. Check Q3 values of 80% and 90% respectively. Confirm that a name alone cannot authorise the calculation.
4. Build a private managed dashboard and verify its revision. Open **Sites** to inspect the draft. Select **Solution design and architecture** and **Performance and KPI architecture** in Projects. Expand file results and Dev Checks. Run a new review after changing a file. The newest three file checks appear in Projects. The ten most recent smoke attempts for a revision appear in Sites and Dev, subject to the existing 200-event history limit.
5. Enable `PROJECT_HANDOVER_ENABLED` for ZIP testing. Review the selected paths, sizes and digests before confirmation. The server reopens the selected revisions and checks the approved manifest again. Verified mode restricts original documents to presentations with matching source and Site render evidence. Downloaded front-end files exclude server-side identity and records. Embedded values remain part of the source.
6. Enable only the destinations being tested with `PROJECT_HANDOVER_GITHUB`, `PROJECT_HANDOVER_DRIVE` and `PROJECT_HANDOVER_ONEDRIVE`. Keep these off outside the pilot. For GitHub, enable Dev changes and Git, configure the existing signed connector and set `DEV_GITHUB_CREATE_OWNERS` on both services for private personal creation. The existing `DEV_GITHUB_REPOSITORIES` numeric allowlist governs subsequent writes. Record the new ID and review access before adding it to that list. Never adopt a same-name repository after a failed create. See [repository creation](https://docs.github.com/en/rest/repos/repos), [Git trees](https://docs.github.com/en/rest/git/trees) and [branch references](https://docs.github.com/en/rest/git/refs).
7. Package limits are 24 MiB and 250 paths including the manifest. GitHub accepts up to 7 MiB and 100 paths here. Check the destination manually after an unconfirmed write. A provider file ID records acknowledgement, not byte verification. Disable the individual destination flag to stop new requests. Keep receipts for reconciliation.

### Local regression evidence

- The large catalogue retained 160 entries and the separate saved pilot workbook retained 64 after renaming the reporting sheet. The original four-slide performance file failed the native connector check.
- The isolated IN06 regression uses a deliberately independent K06 to test selective invalidation. A K06 with a shared upstream rule must be rechecked with that rule. The changed rule blocked Chat, Dev, Champ, Site projection and approved export. The wrong Dev numerator and a replayed ZIP approval were rejected.
- Chromium exercised 39 CBOB, 4 Operations and 14 BFIU questions at four viewport widths. The original GBB test covered 15 roles and 47 destinations. The architecture regression checks editable PowerPoint objects and rendered pages. The BFIU cases are synthetic and do not establish operational compliance.
- Reproduce using Node 20 and the repository test dependencies. Run `node -r tsx/cjs scripts/test-bfiu.cjs` and the project, presentation and smoke test suites. Run `scripts/test-project-continuity.cjs` with an isolated PostgreSQL socket in `PROJECT_TEST_SOCKET`. Run `scripts/test-solution-dashboard.cjs` followed by `scripts/test-project-render.cjs` with the same temporary `SOLUTION_TEST_DIR`. Use Chromium and LibreOffice. The optional `GBB_FILES` folder belongs outside source control.

## 1. Delivery sequence

| Wave | Work and proposed owner | Depends on | Exit condition |
|---|---|---|---|
| 0 · Establish the baseline | QA preserves the two test datasets. Dev fixes the contradictory Checks summary (T1). | Existing tests and status data | Current failures reproduced. The summary correctly attributes the Sites result even for older revisions. |
| 1 · Establish trusted inputs | Project and data teams deliver C1–C3. Browser and Dev teams deliver T2 in parallel. | Wave 0 | A source-only change invalidates the right consumers. Unapproved data cannot be presented as verified. New checks have expandable evidence. |
| 2 · Apply the rules across workspaces | Chat, Dev, Champ and Sites owners deliver W1–W4. Reporting and QA deliver P1–P3. | Shared contracts in C1–C3 and expandable evidence in T2 | A decision can be traced through the monitor, dashboard and editable architecture decks. Every revised presentation and document has its own review results. |
| 3 · Package the project | Platform builds E1. Connector teams deliver E2 and E3 independently against that package. | Versioned inputs. Verified exports also require Wave 2. | ZIP, GitHub and both drives deliver the selected files with verifiable receipts. A failure in one destination leaves the others usable. |
| 4 · Qualify and expand | QA, platform operations, data owners and release approver deliver R1–R3. | Prior gates for the features being enabled | Signed-in regression evidence, a rollback rehearsal and an explicit decision for each rollout. Real operational data remains a separate approval. |

Use the implementation record above to distinguish completed local checks from the release gates below.

## 2. Evidence and scope

| Evidence | What it established | Remaining risk |
|---|---|---|
| Signed-in BFIU project | A separate chat recovered the Coral decision. Site chat read the saved Excel, PowerPoint and Word content. The linked private preview passed its server check and eight manual quarter/sector cases. | Dev detail was unavailable to Site chat. Site and Word referred to review v2, the technical design was saved at record 3 and a comment at record 4. The project showed 64 draft definitions, zero incoming conflicts and an unverified K05 link. |
| Local integration and replay | A direct conflicting KPI was detected. Changing only the IN06 timing rule left consumers clear. An incompatible numerator passed Dev, unapproved rows reached Chat context and reordered periods changed Champ's result. | The larger local workbook has 160 entries and 12 KPIs. The signed-in workbook has nine KPIs. Keep fixtures, IDs and expected counts separate. No seeded schedule or mock approval proves a live notification or reviewer decision. |
| Deck and source review | The first deck exceeded its slide limit. A retry requesting compact tables produced four tables. The local storyboard accepted those four tables even with an explicit KPI tree request. | Existing layout tests do not detect the missing management and calculation views. |
| Packaging review | The actual Sites ZIP held HTML, CSS, JavaScript and a manifest. A mocked GitHub commit accepted an existing file and rejected a new Markdown path. | The example full package was assembled locally. No GitHub repository or cloud delivery was tested. |

Use the signed-in fixture for the presentation and dashboard baseline. Use the larger local fixture to test imports, upstream invalidation and previously reproduced defects. In the former the quarterly route is R03 and the dataset is D03. In the latter IN06 is a dependency of K05. Never equate IDs across projects by spelling alone.

## 3. Dev Checks and expandable evidence

### T1 · Correct the summary first

The [Checks component](../../src/components/reviews/Source.tsx#L10) always appends “Dev has not run any tests.” The [Dev service](../../src/lib/dev/service.ts#L125) separately returns a Website preview smoke test row, using the [Sites lifecycle status](../../src/lib/site-hosting/lifecycle-policy.ts#L15) for the current draft. The row is a result collected by Sites. Opening Dev reads that result. The count of possible test files is a source inventory, unrelated to the number of checks executed.

For the BFIU screenshot, show the following by default. Keep the full revision available for copying.

> **Recorded checks · Revision 12f8b4c1**
>
> 1 recorded check passed
>
> **Website preview smoke test** · Passed · Run by Sites browser worker
>
> ▸ View test details

For that historical record, expanding the row should say **“Passed. Step outputs were not saved for this run.”** Show the recorded time if available and a separate description of what the suite normally covers. Never backfill invented step outcomes. Link to the existing Sites check action for an authorised rerun and disclose that rerunning clears approval. Expanding a row must never start a run.

Derive counts from actual executions, grouped by provider and suite for the pinned revision. Distinguish no runs, a check never attempted, running, passed, failed, cancelled, unavailable history, partial history and a superseded result. A placeholder row with status `not_run` contributes zero executions. For partial results show “Showing 50 of …” only when the total is known. Never infer that all checks passed from an incomplete list.

### T2 · Retain bounded, inspectable results

1. **Capture.** Extend [the browser worker](../../services/browser-worker/src/site-smoke.ts#L38) to emit a versioned suite result with site ID, revision, run ID, provider, start/end UTC, duration, status and ordered steps. Each step has a stable ID, readable name, status, expected condition, safe observed result, duration and actionable reason when applicable. Mark skipped, not applicable and not reached separately.
2. **Show useful output.** For new runs, expose the HTTP status and document type, revision match, visible main content, preview authentication, applicable navigation and collection checks, and resource or script failure counts. For BFIU's one-page, zero-collection build, navigation and collection checks are inapplicable. The worker uses a preview session. This does not test interactive credential entry. Keep KPI scenarios, manual acceptance, viewport review and GitHub checks separately identified.
3. **Persist and correlate.** Validate the returned IDs in `src/lib/site-hosting/preview-smoke.ts`. Reserve a run before dispatch, then finish it and its matching lifecycle event consistently in `lifecycle.ts` and `src/lib/db/compat/site-projects.ts`. Add run and step storage through `src/lib/db/site-hosting-migration.ts`. Index by site, revision and time. Record interrupted attempts. A late completion cannot overwrite a newer run, recent feedback or another revision's approval state. Preserve the existing release guard.
4. **Expose.** Extend `src/lib/dev/review.ts`, `service.ts` and the Checks component. Return summaries first and load history and step outputs on demand. Check owner, organisation, current access, revision and run on every read. Reuse the same evidence in Sites. For GitHub, preserve commit SHA and provider check identifiers in `services/github-connector/src/review.ts`. Show only permitted summaries and provider links. Distinguish unavailable details from missing runs.
5. **Protect and test.** Allow only predefined diagnostic fields. Exclude tokens, cookies, raw URLs, page text, records, stack traces and raw logs. Apply retention and deletion policy. Provide keyboard-operable expansion, copyable safe results and optional redacted JSON download. Test an old status-only pass, a detailed pass, failed step, no run, interrupted run, unavailable provider, partial list, wrong revision, access revocation and out-of-order completion. Confirm that viewing details leaves approvals unchanged.

**Acceptance** — A reviewer can tell who ran what, against which revision, when, what was covered, what failed and which evidence is missing. Only a valid current-revision Sites smoke result can satisfy the smoke gate. Neither a green smoke badge nor a manual review establishes numerical correctness.

Apply the same expandable pattern to **Presentation review** and **Document review** in the file preview, Project files and linked Dev Checks. Group runs by file revision, separately from Site smoke tests. P3 defines the evidence to retain for each attempt.

## 4. Centralised project context

### C1 · Catalogue, evidence and regulatory corrections

**Owners** — Data engineering and the designated reporting reviewer. Start in `src/lib/projects/catalogue.ts`, `office.ts`, `indexer.ts`, `definitions.ts`, `src/lib/document-extractor.ts` and the Projects Definitions panel.

- Recognise generic inbound and outbound registers by headers. Preview mapped, unmapped, duplicate and skipped sheets with counts, reasons and suggested mappings. Block silent partial approval. Support namespace-prefixed workbooks and test the original file through the production reader. Renaming “Other reporting routes” to “Submissions to BFIU” must retain 160 entries in the local fixture or explicitly require mapping before proceeding. The former silent result was 140.
- Extend exact lookup beyond metrics to obligations, sources, datasets, fields, roles and views. Return project-scoped IDs, revision, approval state and cell, page or section references. Preserve the difference between exact lookup and document search.
- Detect image-only pages and use authorised OCR or queue manual verification. Reconcile the catalogue and reporting companion against the reviewed primary sources. Keep the original file, extraction method, page, reviewer, effective dates and superseding evidence. Distinguish externally retrieved text from supplied research notes.
- Resolve the four recorded legal gaps before operational scoring. G01 covers STR particulars, auditors, general insurers, urgent follow-up and confidentiality. G02 separates immediate disclosure from quarterly and nil returns. Preserve the conflicting close descriptions in [Notice 2 of 2025](https://www.fiubahamas.org.bs/wp-content/uploads/2025/03/Public-notice-2-2025.pdf) and [FIU training, page 10](https://www.fiubahamas.org.bs/wp-content/uploads/2025/08/MLRO-2025-Terrorist-Property-Timely-STR-Filing.pdf#page=10). G03 distinguishes production requests, freezes, privilege, retention and dissemination. G04 separates the annual report, estimates, audited accounts and parliamentary steps. Record legal-owner confirmation of current amendments, commencement and the applicable calendar. Leave unresolved requirements visible.
- Keep TEST calculations isolated. An unknown close suppresses K05, late counts and flags. K06 requires a valid dated snapshot and eligible cohort. The pilot threshold is a management decision.

### C2 · Keep the business definition linked to its calculation

**Owners** — Projects and database engineering. Extend `src/lib/db/definitions-migration.ts`, `src/lib/projects/{catalogue,definitions,provenance,store}.ts` and `src/app/api/projects/route.ts`.

Maintain immutable versions for the business rule, executable mapping, observation batch and output. Record typed upstream edges, project and term IDs, source file digest and coordinates, formula, unit, denominator, inclusion rules, owner, period, cutoff and snapshot. Preserve the underlying rule when mapping to calculation fields. Exclude reverse “proposed KPI” references from upstream dependencies.

Use one eligibility check for retrieval, calculation, impact reporting, approvals, worker completion, Site release and verified export. Recheck permissions and source versions at action time. Propagate stale status transitively, retain historical evidence and identify the changed dependency. Treat missing mappings and unresolved conflicts as review required. Separate a substantive design change from a comment-only record increment. Refresh creates new draft outputs. Approval must never overwrite prior files, publish a Site or start a schedule.

**Migration** — Add fields and tables first. Inventory and backfill only unambiguous links. Report orphaned, cyclic or ambiguous dependencies for reconciliation. Preserve immutable versions and prior approvals as history. Compare old and new decisions in staging before enforcing. Test the IN06-only change, a direct K05 conflict, an unrelated metric and a refreshed sibling independently.

### C3 · Validate observations independently

**Owners** — Metrics engineering and QA. Extend `src/lib/projects/{model,acceptance,grounding,monitor-check,deck}.ts` and `public/solution-engine.js`.

Use one period selector with period end, observation timestamp, time zone and completeness. Honour an explicit period. For defaults select the most recent complete eligible period by date. Identify overdue or stale data. Reject ambiguous labels, duplicate sectors, impossible counts, missing sectors and mixed snapshots. Quarantine a bad batch, retain the prior version with an explicit age warning and make identical replay idempotent.

Require independently specified expected values, units, populations, periods and missing-data cases for each executable metric. Block approval when cases are absent or fail. Sum counts before dividing. Compare the unrounded rate to the threshold. When the denominator is zero, display “Unavailable”. Test nils, duplicate revisions, boundary times and first-valid handling upstream, since sector totals cannot prove these facts.

## 5. Workspace changes

| ID and owner | Implementation | Acceptance |
|---|---|---|
| W1 · Chat and retrieval | In `src/lib/projects/{context,grounding,provenance,indexer}.ts`, expose authorised linked Dev scope, technical design, decisions, findings and evidence with stable references. Show when an artifact is generating, indexing, saved, superseded or inaccessible. Gate both structured facts and raw excerpts. Keep explicit draft review available with clear labels. | A new chat recovers Coral, quotes a unique Dev decision and locates the workbook cell, slide and Word test without repeated inputs. A failed draft with Gaming 3/4 cannot become a verified 17/20 answer. A revoked or unrelated user receives no snippets, cached answer or download. |
| W2 · Dev | In `src/lib/dev/reviews/{model,service}.ts`, `src/lib/projects/definitions.ts` and `src/app/(workspace)/projects/Definitions.tsx`, bind the exact approved version. Display numerator, denominator, unit, scope, cutoff, tests and material differences. Require reviewed field mappings for free text. Apply the same guard to code-only, name-only and combined labels. | K06's all-receipts numerator under K05 fails at binding and approval. A title alone cannot satisfy the guard. Editing the calculation requires fresh approval. A comment remains visible without changing the approved calculation. The same record links to T1–T2. |
| W3 · Champ | In `src/app/champ/draft.ts`, `src/app/(workspace)/champ/page.tsx`, `src/lib/projects/{monitor,monitor-check}.ts` and `src/lib/task-runs/{champ,champ-report,scheduler,worker}.ts`, retain the authorised thread reference, rule and source versions separately from the 300-character objective. Show truncation and full context on demand. Preflight application and worker host policy. Separate source reachability, complete page read and metric freshness. | A long prompt retains the rule at its end. Blocked FIU access explains the failing policy and required admin action. No automatic allowlist change. An authorised staging source produces Q3 at 80% even when periods arrive Q1, Q3, Q2. Verify one private test alert, unchanged-repeat suppression, recovery, partial-read handling and revocation between claim and completion. |
| W4 · Sites | In `src/lib/projects/{site-context,connected,refresh,dashboard}.ts`, the Sites page and shared engine, distinguish linked, manually embedded, widget-connected and managed data. Display the version and refresh scope. Offer a new managed draft or explicit mapping for each card, chart, question and export. Preserve old previews. | A single-widget connection never implies the entire Site is current. The existing static connector excludes login and collections. Keep BFIU login intact and use a supported rebuild path or label it manual. Validate a new revision after a data change across headline, chart, sector drilldown, local answers and evidence. A prior pass cannot authorise a new build. |

**Shared question matrix** — Match whole IDs before keywords, then resolve period, geography, sector, perspective and follow-up state. In the Q3 default test, “K05 on time?” returns 80%, “K05 in Q2” returns 90% and “K05 for the gaming sector in Q2 2026” returns 75%. “K05 and K06” returns both measures. K050 must not match K05. Reject absent Q4, Abaco and unsupported geographic breakdowns without falling back to pooled results. Ask when a short quarter is ambiguous. A scoped dashboard may explicitly ask the user to change the view. Run these cases against Chat, the shared engine and each custom calculator. Check reset, follow-ups and unsupported questions separately.

## 6. Presentation defaults, architecture diagrams and iterative file review

### P1 · Default solution design and architecture to editable PowerPoint

**Owners** — Reporting, Projects and design. When the user asks for a **solution design**, **solution architecture**, **performance and KPI architecture** or another architecture deliverable without specifying a format, create an editable **PowerPoint (.pptx)**. Apply the rule per deliverable across Chat, Projects, Dev and generation jobs initiated from Champ or Sites. Keep the data catalogue in Excel and repository documentation in Markdown unless the user specifies otherwise.

| Request | Expected behaviour |
|---|---|
| “Prepare the solution design and architecture” | Deliver a PPTX covering both, with a dedicated editable architecture diagram slide. Keep separate decks when requested. |
| “Create a KPI architecture and an Excel data catalogue” | Deliver a KPI architecture PPTX and a separate XLSX. |
| “Give me the solution design in Word” or “Architecture as PDF only” | Honour the requested format. Check the architecture content and rendered diagram where applicable. Mark PowerPoint-specific checks inapplicable. Do not add an unsolicited PPTX. |
| “Update slide 3” or “Review this existing Word design” | Preserve the existing format and the scope of the edit. A review-only request returns findings without rewriting or converting the file. |

Store the deliverable type, selected format, whether the user specified it, required views and source versions in the generation brief. Preserve those choices through follow-ups, retries, pagination, regeneration and export until the user changes them. Offer **Solution design and architecture** and **Performance architecture** alongside Leadership pitch and Operational review in Projects. The original BFIU Word design remains historical evidence. A new request without a format follows the PPTX default.

**Required diagram slide.** Every architecture presentation must include at least one dedicated, clearly titled architecture slide. A solution design deck must show the proposed architecture. For BFIU, trace inputs through validation, storage, calculation and authorised views, label the interfaces and trust boundaries, and distinguish implemented prototype components from proposed services. For performance architecture, show the management map and KPI tree below. A combined request must satisfy every requested view.

Build the diagram with individually editable PowerPoint shapes, labels and attached native connectors. A screenshot, flattened graphic, table, speaker note or list of components cannot satisfy this requirement. For dense designs keep the overview intact and move detail to additional slides. If the slide limit prevents the required views, retain a draft with the unmet requirement visible.

#### BFIU performance and KPI architecture views

| Required exhibit | Content for the signed-in BFIU fixture | Acceptance |
|---|---|---|
| Performance map | Intake and requests K01–K03, controls and coverage K04–K06, analysis and exchange K07–K08, governance K09. Link the four operating owners A01–A04 and the executive view A05 to decisions and review cadence. | All nine measures are visible. Only K05 and K06 have observations. Unpopulated measures stay distinct from zero. |
| KPI tree | Trace R03 → D03 → expected cohort including nil → first valid by close and any valid by snapshot → K05 and K06. Show the window, unit, denominator, source revision and population. | A reader can follow both editable paths. Exchanging the numerators or severing a connector fails review. |
| Comparative performance | Plot Q2 and Q3 timely, late and missing counts on a common scale. Highlight the 10 percentage point fall in K05. Banks and Gaming each contributed one fewer timely return. | Counts reconcile to 20 in each quarter. The scorecard, embedded chart data, workbook and Site agree. |
| Decision workflow | Verify evidence, apply the strict K05 threshold, route exceptions to A02, separate late from missing, record disposition and show quarterly A05 follow-up. | A missing close suspends the decision. K06 carries no threshold. Every action has an owner and completion evidence. |

These are required views, independent of slide count. Keep detail in the catalogue. Reserve space for the two architecture views before paginating. If a cap cannot accommodate them, report the conflict and preserve draft status. Do not silently fall back to tables.

**Change points** — Route by intent in `src/lib/agent/planner.ts` and `src/lib/pptxgen/turn.ts`. Align `src/lib/tools/pptx-gen.ts`, `src/types/pptx-gen.ts`, `src/lib/pptxgen/{storyboard,diagram,diagram-review,critic,produce}.ts`, `src/lib/projects/{deck,refresh,render-review}.ts`, `src/app/api/projects/route.ts` and `src/app/(workspace)/projects/page.tsx`. Carry the same required views into both model-generated and deterministic project decks.

### P2 · Produce one consistent document set

**Owners** — Office generation and QA. Update `src/lib/xlsxgen/xlsx-builder.ts`, `src/lib/docgen/docx-builder.ts`, `src/lib/projects/office.ts` and artifact previews. Preserve formulas and write independently validated cached values for supported generated formulas. Mark unavailable results explicitly. Never execute untrusted workbook code. Fit wide sheets to readable pages, repeat headers and prevent orphaned Word table headings. Check native files and previews.

Generate the solution design with component boundaries, sequencing, data contracts, owners, limitations, recovery requirements and release tests. Bind the exact reviewed Dev design before claiming alignment. Update regulatory corrections in a new version of the register and catalogue. Keep drafts and prior versions distinguishable. If a downstream job starts before required files are ready, show the missing versions and offer reconciliation once indexing completes.

### P3 · Review the actual files on every iteration

**Owners** — File generation, artifact preview and QA. Run the following checks on initial generation, each requested edit, automatic repair, regeneration and source refresh. For an existing file submitted for review, inspect the supplied revision and report findings. Make changes only within an authorised editing task.

| Check | Evidence required to pass |
|---|---|
| Format and completeness | Open the saved file with the intended reader. Match its actual type, requested content, sections, views and final slide or page constraints to the retained brief. A filename or successful tool response is insufficient. |
| Architecture and editability | Inspect the exported PPTX against the requested architecture, even when the planner omitted a diagram. Record slide number, component labels, relationships and connector endpoints. Verify native editable objects, correct flow direction and complete mappings. In a QA copy, edit a label and move a component, save and reopen, then confirm the change persists and connectors remain attached. |
| Presentation quality | Render every slide. Check clipping, overlaps, text size, contrast, connector routing, navigation, notes, missing assets and chart values. Verify that the slide remains readable after pagination and that its visual answers the intended decision. |
| Document and workbook quality | Render all applicable pages and sheets. Check headings, required sections, table boundaries, repeated headers, page breaks, links and citations. Reconcile supported formulas, cached results, units and totals. For Markdown, validate structure, links and diagram syntax where used. |
| Consistency and revisions | Compare figures, definitions, assumptions and references to the pinned evidence and sibling deliverables. Check requested edits against the previous revision. Flag lost diagrams, removed sections, unrelated changes or stale sources. |

**Review and repair loop**

1. Save a candidate revision, compute its digest and inspect the actual output plus its rendered preview. Record each applicable check as passed, failed, blocked or not run. Explain exclusions. Keep structural, visual and content results separate.
2. For a failed check, identify the slide, object, page, table, sheet or cell, expected result, actual result and proposed correction. During authorised generation or editing, repair the affected content while preserving user choices, verified facts and unrelated edits.
3. Save repairs as a new candidate. Rerun failed checks and the complete applicable suite against the new bytes. Compare with the prior attempt for regressions. Stop when all required checks pass, progress stops or the configured retry budget is exhausted. Missing rendering or inaccessible evidence leaves the file unverified.
4. Retain the last verified version and clearly label the newest unresolved draft. Only a matching file digest, source set and review policy can qualify a version for verified delivery. A source change marks dependent results stale. A passed review never grants publication or check-in approval.

**Expandable results.** In **Checks → Presentation review / Document review → File revision → Attempt**, show the reviewer or tool, timestamp, check name, location, expected and observed output, severity, correction and retest status. Link to the authorised slide or page preview. Preserve earlier failures and show what changed. For example, an initial failure could read “Slide 2 · Editable architecture diagram missing · Found one table and no connected shapes.” A later pass must identify the repaired slide and verified relationships. Apply T2 access, redaction and retention rules to all review evidence.

**Change points** — Extend the current render and retry path in `src/lib/pptxgen/{produce,critic,diagram-review,delivery}.ts` and `src/lib/projects/render-review.ts`. Share revision-aware checks with `src/lib/agent/checker.ts`, `src/lib/tools/{docgen,xlsx-gen}.ts`, `src/lib/artifact-preview/{validation,service}.ts` and the T2 results UI. Preserve the distinction between a successful file write and a verified result.

**Regression cases** — Test each P1 request, a four-table deck, an image-only architecture, a wrong connection, a crowded diagram and a valid editable deck. Remove the diagram in a subsequent revision and prove that the old pass cannot carry forward. Repair and reopen it. Repeat with a clipped Word table and an incorrect Excel total. Simulate an unavailable renderer, a repeated failed repair and a review finishing after a newer edit. Verify that only the correct revision can pass.

## 7. Project handover and destinations

### E1 · One selection, one versioned package

**Owner** — Platform. Add **Export project** in Projects, linked from Dev and Sites. Present source and Markdown, documents, or both. Require an explicit Site revision, design and definition versions, selected documents, destination and a reviewed file list with sizes, exclusions and stale warnings. The current Sites button sends no revision and the backend can prefer live over draft. Keep that front-end download distinct.

- Build one server-side manifest from authorised project files, selected Site source and reviewed documentation. Include relative path, content type, bytes, SHA-256, origin, version, approval state and source locations. Record the project, Site revision, review version, material design digest, observation batch and exporter version. Validate paths and reject collisions. Recheck access and source versions before dispatch. For each presentation or document, include the P3 review ID, status and matching digest. Block verified export of stale, failed or unchecked files. An explicit draft package remains visibly unverified.
- Include `README.md`, `site/` with the selected source and hosting manifest, and `docs/` with solution architecture, design, performance architecture, data catalogue, UI, roadmap and acceptance in Markdown. Optionally add original XLSX, PPTX, DOCX and PDF files under `documents/` and redacted test results. Report missing documents. Keep private workspace links out of portable copies unless expressly selected and permitted.
- Exclude credentials, preview links, cookies, environment files, account and SQLite data, operational records, private chat histories and unrelated repositories. Disclose hosted functionality that the static export omits. A source export of BFIU cannot reproduce server-side authentication.
- Produce the authenticated ZIP first. Store a receipt separately with the manifest digest, actor, destination, attempts, successes, failures and recovery state. Reconcile uncertain writes before retrying. Reuse the exact selected bytes for other destinations.

**Change points** — `src/lib/projects/{store,provenance}.ts`, `src/lib/site-hosting/{lifecycle,store}.ts`, `src/lib/site-gen/packager/zip.ts`, Projects and Sites pages. Add a project export service, authorised manifest and download routes, and a receipt migration. Test differing live and draft revisions, missing files, changed permissions, expired sources, checksum integrity and mixed-project selections.

### E2 · GitHub creation and check-in

**Owner** — Dev and GitHub connector. Extend `src/lib/dev/changes.ts` and `services/github-connector/src/{tools,ops,changes}.ts` with separate, narrowly scoped repository creation and multi-file operations. The current single-file path expects an existing allowed repository ID, head and file. Preserve that control.

1. Select the connected account, owner, repository name and visibility. Default to private. Preview paths and the diff. Bind approval to the exact destination and manifest. Check owner permissions and a dedicated creation policy before creating a repository. Verify and register the returned numeric ID under project policy. Do not relax the global existing-repository restrictions.
2. For a new empty repository, handle the initial branch and first commit explicitly. Verify the resulting tree against the approved manifest. For an existing authorised repository, pin the base SHA, create a review branch, commit additions and updates together, then open a pull request when approved. Do not implicitly delete unrelated files, force push, merge or deploy.
3. Retain the repository ID, branch, commit SHA and pull request link. Test collisions, revoked access, protected branches, changed heads, rate limits and timeout after creation. Resume by verified ID and reconcile prior writes. Never assume an existing same-name repository belongs to this run.

### E3 · Google Drive and OneDrive

**Owner** — Connectors. Extend `src/components/chat/SaveToDriveButton.tsx`, `src/app/api/{drive,onedrive}/upload/route.ts` and `services/drive-connector/src/{server,ops}.ts`. Reuse provider identities and folder selection, with project-scoped file retrieval and batch receipts. Support selected documents, a versioned folder or one ZIP. Preserve the originals. Offer Google conversion as a separate copy. Default to a fresh folder or explicit rename on collision. Require explicit consent to replace an existing file.

Align UI, bridge, connector and provider limits. The OneDrive bridge's client-byte mode allows 25 MiB, but the direct connector route currently uses a 1,000,000-byte JSON limit. A local 750,000-byte file produced 1,000,071 bytes after encoding. Test boundary sizes with real filenames, implement bounded streaming or resumable upload where required, and reject unsupported sizes before sending. Verify returned IDs, folder, file sizes and downloaded bytes. Retry failed items only. Test expired grants, partial batches, duplicate names and cancellation independently on each provider.

## 8. Verification, rollout and rollback

### R1 · Independent acceptance dataset

Use synthetic Q2 and Q3 2026 values. K05 counts first valid quarterly terrorist property returns by the confirmed close. K06 counts any valid return by the snapshot. Each uses distinct expected obligations including nil returns. Flag only K05 strictly below 90%. This is a pilot rule. Record the following expected values as fixtures independent of the application calculator.

| Quarter and sector | Expected | Timely | Received | K05 | K06 | Late | Missing | Pilot decision |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Q2 Banks | 10 | 10 | 10 | 100% | 100% | 0 | 0 | Clear |
| Q2 Insurers | 6 | 5 | 6 | 83.3% | 100% | 1 | 0 | Flag |
| Q2 Gaming | 4 | 3 | 4 | 75% | 100% | 1 | 0 | Flag |
| Q2 pooled | 20 | 18 | 20 | 90% | 100% | 2 | 0 | Clear |
| Q3 Banks | 10 | 9 | 10 | 90% | 100% | 1 | 0 | Clear |
| Q3 Insurers | 6 | 5 | 5 | 83.3% | 83.3% | 0 | 1 | Flag |
| Q3 Gaming | 4 | 2 | 3 | 50% | 75% | 1 | 1 | Flag |
| Q3 pooled | 20 | 16 | 18 | 80% | 90% | 2 | 2 | Flag |

**Run these changes separately on test copies.**

1. Change only the upstream window rule in the larger fixture. Require a visible stale reason in every dependent consumer before any recalculation. Reject pending releases and stale approvals. Unrelated measures remain usable. Reconcile, reapprove and verify recovery.
2. Change Gaming Q3 timely from two to three, keeping three received. Before approval, suppress the new values in verified answers. After approval and refresh, require K05 of 85%, K06 of 90%, one late and two missing. Check all surfaces, including the refreshed Markdown, chart, Site answers, monitor and export manifest. Retain the previous snapshot and show which documents were superseded.
3. In a separate fixture, move K05 through 89.99%, 90% and back below the threshold. Confirm the unrounded decision, authorised alert delivery, unchanged-repeat suppression and recovery. Distinguish threshold state from source-read changes.

### R2 · Release evidence

| Environment | Tests and evidence required | Stop condition |
|---|---|---|
| Presentation and document acceptance | Run P1–P3 on the actual files. Exercise default PPTX and explicit format overrides, native diagram editing, rendered inspection, failed revision, successful repair and expandable attempt history. | Wrong format, missing or flattened architecture slide, unresolved required check, or a pass inherited from a different revision. |
| CI and isolated integration | Promote sanitised versions of the local BFIU replay and scope tests into tracked fixtures. Reverse assertions that currently expect defects. Run project, Champ, Dev, presentation, connector, Site runtime and worker suites. Exercise [continuity](../../scripts/test-project-continuity.cjs), [Definitions UI](../../scripts/test-project-definitions-ui.cjs), [rendering](../../scripts/test-project-render.cjs) and [dashboard](../../scripts/test-solution-dashboard.cjs). | Missing numeric cases, skipped required database coverage, dependency failures or broken file round trips. |
| Signed-in staging | Record build IDs and feature settings for the application, indexer, task worker, browser worker and connectors. Use two project chats, one linked review, a controlled monitor and a private Site. Repeat R1, keyboard expansion of Checks, mobile and desktop views, cross-project denial and access revocation during work. Repeat the GBB independent-metric and CBOB sector/follow-up cases. | A wrong value or scope, hidden stale dependency, leaked evidence, unavailable required worker, inaccurate check summary or prior-revision pass reused. |
| Destination pilots | Use approved test accounts and a private test repository. Generate ZIP first. Compare the approved paths and hashes against the remote commit and downloaded originals. Rehearse retries and revoked permissions. | Unauthorised destination, duplicate commit or repository, silent overwrite, missing file or unreconciled partial write. |
| Operational readiness | Verify server-side role enforcement, authenticated HTTP access, isolation across users and revisions, audit integrity, retention, backup and witnessed restoration. Confirm executive users cannot query sector records directly. Validate real sources separately per dataset. | Any real-data or publication request without source-owner approval, appropriate controls and independent release evidence. |

Store a restricted release record per run with fixture ID, build, pinned versions, inputs, expected and observed results, redacted evidence, reviewer and remaining exceptions. Mark checks passed, failed, blocked or untested accurately. Report the signed-in and integration runs separately. The feature owner resolves failures and QA verifies the rerun.

### R3 · Controlled rollout

- **Enable in order.** Back up project metadata and Site revisions. Use PostgreSQL for shared versions, checks and receipts and keep per-Site SQLite isolated. Validate migrations on a copy. Confirm `PRIVATE_PROJECTS_ENABLED` and `PROJECT_DEFINITIONS_ENABLED` on the relevant services. Verify browser host policy and worker readiness without widening access automatically. Deploy compatible readers before writers. Start with the private BFIU cohort. Enable each external destination separately after its own tests.
- **Observe.** Monitor stale bindings, unverified answers withheld, check runs without details, monitor delivery and duplicate suppression, export failures and pending reconciliation. Compare like-for-like builds. Treat access leakage, a wrong verified result, stale publication or unintended remote write as an immediate stop.
- **Roll back.** Pause bound schedules and export jobs before disabling their features. Keep release guards active. Restore the prior compatible application and workers, preserve immutable records and receipts, and point private previews back to the last validated revision. Recheck permissions and bindings before resuming. Reconcile any remote writes by recorded ID. Never delete a remote repository, overwrite files or rewrite history as automatic rollback.
- **Expand by data owner.** After the TPR pilot, qualify the other seven measures individually with approved sources, tests, authorised views and recovery evidence. Leave unavailable values labelled. A passing pilot grants no authority to publish, file reports or use operational records.

Related guidance — [Projects and definitions](../features/projects.md), [Presentation workflow](../presentation-workflow.md), [Dev reviews](../features/dev-reviews.md), [Hosted Sites](../features/site-hosting.md), [Champ](champ.md) and [Connectors](../features/connectors.md).
