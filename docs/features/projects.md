# Private projects

A project connects an owner’s conversations and files. Start at `/projects` or in the Chat artifact panel. [Chat model selection](LLM.md#understand-auto), [category retrieval](RAG.md) and access to a linked source still apply. A project does not grant another user access.

## Shared definitions pilot

Set `PROJECT_DEFINITIONS_ENABLED=true` on the app and task worker after migrating PostgreSQL and updating the preview worker. Keep `PRIVATE_PROJECTS_ENABLED=true`. The new flag defaults to off. The additive migration creates an empty version history and binding tables. Existing links retain their previous meaning. No existing workbook, review, Site or schedule is automatically approved or converted.

1. **Preview a workbook.** Upload or retain an XLSX in the project and select **Preview** under **Definitions**. Preview saves draft rows without changing the original. Supported register tabs include KPI definitions, Sources, Submissions to GBB, Submissions by GBB and Other reporting routes. Catalogue tabs include Roles, Views, Datasets, Fields, Measures and Register map. Check the sheet location, digest, unit, rule, grain, evidence and limitations. The preview reads source strings and cached results only. It never evaluates spreadsheet code.
2. **Resolve conflicts.** Repeated aliases in one project require a decision. For example, seven-day remittance and betting net win can both be labelled K05. Inspect the alternatives, record a reason and dismiss the incoming proposal, retain it under a different code, or propose it as a revision. A revision requires a separate approval. Drafts, proxies and missing observations cannot drive calculations. The existing strict design importer and scenario tests are required for executable metrics. Import the approved design into Definitions for a versioned executable mapping.
3. **Inspect downstream work.** Select an approved entry to bind a saved file, a linked Dev draft, a private static Site or a CHAMP responsibility. Reconcile the Dev metric name and alias first. Review the current draft and rebind after a submission changes its revision. The affected list follows explicit bindings, stored output references and inferred catalogue references. Confirm inferred relationships with the owner. Outputs with no recorded provenance need manual review. An approval never rewrites existing files or publishes a Site.
4. **Use Chat.** Set the project model and effort. Explicit thread model selections take precedence. Auto effort inherits the project default. A specialist's own enabled model takes precedence over the project fallback. Ask for an approved KPI by code or name without specifying a period. Calculated workbook answers still require a period. Selected-source restrictions still apply.
5. **Connect a Site.** Linking inventories a Site. Connecting adds or replaces one sector metric widget on a new private preview, preserving existing files. Only a static preview without login, collections, approval or a live release qualifies. Check the public suitability of all periods, units and sector values before consenting. Verify every period at the current head before release. A managed dashboard uses the separate conversion and rebuild flow. Connecting a custom preview leaves its own charts and other calculations intact. The widget covers the selected metric only.
6. **Monitor.** Use **Suggest settings from objective** in CHAMP, inspect the settings, test the pages and explicitly approve the schedule. Choose a successful active responsibility from a linked project conversation. Approve the direction and threshold for one executable metric. CHAMP recomputes the latest sector value from the approved design on each check. Web observations are a separate evidence stream. A threshold breach uses the existing alert system and repeated identical checks are suppressed. A changed definition, input file or schedule can block the run. Review the sources and reapprove the schedule and binding before resuming.

### Pilot checks and rollback

Use an isolated database and a local Chromium installation. Run `scripts/test-project-continuity.cjs` with the existing disposable socket setup and a TypeScript loader. This also invokes `check-project-definitions.cjs` and `check-connected-project.cjs`. Run `scripts/test-project-definitions-ui.cjs` for the editor. Set `GBB_FILES` to a local directory containing the two original workbooks and the private demo archive to include the real workbook counts and run `scripts/test-gbb-preview.cjs` with the same loader. These inputs are optional and private. The offline `scripts/gbb-preview.cjs` utility accepts the original ZIP path and an unused output path. It checks the reference application files and writes a new copy only. Its simulated role controls are suitable for a fictional demonstration.

Before rollout, verify the authenticated owner, reviewer, source revocation, draft edits, worker readiness and a complete run with the intended allowlist in staging. For rollback, suspend metric-bound schedules before disabling the flag and restore an earlier private preview if needed. The database release guard remains in place for connected revisions. Re-enable the pilot to refresh and verify a binding. Preserve decision history.

## Continue a task

1. Open **Private projects** from the workspace or the Chat artifact panel. Create a project with the current research chat, or link an existing one.
2. Generate a workbook in the first chat. Open a new chat in the same project. Ask “Which fields support the NPL ratio, and which decision set its threshold?” Supply no workbook rows or chat recap.
3. Use **Check what Chat can find** to inspect the additional project evidence independently of model performance. Inspect the source page, file version and chat title.
4. Save a copy only if the file must outlive its source chat. Upload an amended version under the same filename. Ask what changed and which earlier outputs need refreshing.
5. Check that a different project cannot retrieve the same evidence. Unlinking stops subsequent retrieval from that chat. Explicit copies and prior answers remain until separately removed.

## Operate project search

Check `PRIVATE_PROJECTS_ENABLED` and `PROJECT_INDEX_WORKER` in the application environment. Review pending and failed indexing before testing search. Leave `PROJECT_LOCAL_EMBEDDINGS` blank for text and synonym search or provision supported local weights. `PROJECT_SEARCH_METRICS` controls timing and count diagnostics. See [project context](../../src/lib/projects/context.ts), [grounding](../../src/lib/projects/grounding.ts) and [provenance](../../src/lib/projects/provenance.ts).

Use a synthetic workbook with two periods and known totals. Test the intended period, an absent value and a replacement file. Check that linked files are no longer retrieved after access is withdrawn. Review outputs created from older versions before reuse.

## Evidence from 17 December 2026

The following records describe specific builds and test environments. Read the [production observations](../project-production-browser-review-2026-12-17.md) alongside the [local retest](#local-retest). Local passes do not establish deployment status.


## Continuity tests

17 December 2026 · Local review of the AI Assistant working tree against b5602e91

### Decision

Use an owner-only project as the unit of continuity. The user links a conversation once and starts subsequent chats there. Standard Chat retrieves selected passages and prior decisions on each question. Keep access to live chat files separate from retaining an independent copy. Use the CBOB workflow to test this behavior and repeat with unrelated subject matter.

The local retrieval path passed the scenarios below. **End-to-end production acceptance remains open.** These tests did not measure a live model's ability to select tools, interpret a disagreement, cite a source or produce a finished presentation.

### What failed and what changed

| Observation | Effect on an iterative task | Change or remaining exposure |
|---|---|---|
| The normal chat flow loaded up to 50 recent messages from one thread and its own summary. The database fetched the entire history before slicing. | A decision in a separate research conversation could disappear from the next brief. | Apply the database limit before deserialization. Add a project retrieval step for recent, archived and summarized work from linked chats. |
| Upload retrieval and the generated output registry used separate identifiers. | The user could download an Excel file while the next model call lacked its cells. | Expose live outputs, linked uploads and saved versions to inventory, search and bounded reads. Recheck file identity and source scope. |
| Excel extraction removed blank cells. Slide extraction flattened presentations. | Columns could shift and page citations could point to the wrong slide. | Preserve column positions, sheet names, typed cell ranges, formula results and slide order. Extract speaker notes and chart values where supported. |
| A real two-page PDF failed with the previous parsing route during the test. | The second-page evidence was silently absent from the first mixed-file result. | Extract page text in the existing isolated PDF.js validation worker. Scanned pages still need an OCR workflow. |
| An older saved workbook could be missed behind newer unrelated files. A replacement could leave its earlier Dev export searchable. | A later answer could quote a retired KPI. | Index passages on retention and use the latest filename version. Exclude stale derived designs and briefings from current evidence. The user can download history separately. |
| Non-streaming response lookup could occur before resolving private references. This was a source-review risk. | A reused answer might omit current evidence. | Bypass that shared answer cache for authenticated project-aware Chat requests. The extraction cache still rechecks access and hashes the bytes before reuse. Benchmark the additional cost in staging. |

### Local acceptance evidence

The PostgreSQL test created an isolated schema and used synthetic records. The final exercise wrote XLSX, DOCX, PDF and PPTX files to a temporary directory. It used the artifact repository to authorize each source and the application’s private file reader to open it. The test supplied the directory and database connection. Tests used the application's inventory, retrieval, parsing, saved-file, revision and approval code. No production account data was read by these tests.

| Iteration | Action | Observed result |
|---|---|---|
| 1 | Put a generated workbook and three uploads in research chat A. Start with unlinked chat B. | Only A could discover the workbook before linking. |
| 2 | Link B, then search with distinctive terms across the four files, a prior user decision, an archived message and a summary. Insert 420 newer messages and add 18 more linked chats. | B found the older threshold, archived agreement, summary, KPI, Word text, second PDF page, second slide and notes. Tool records and unrelated chats stayed out. |
| 3 | Read the KPI worksheet and continue after the first character limit. Inspect a typed Excel range. | First slice covered 112 row starts. Version-checked continuation recovered 129 definitions. A separate cell test preserved a blank, numeric formula result and missing result. |
| 4 | Try another owner, organization, project, expired file, selected-source restriction, stale edit and removed membership. | The tested access paths rejected or omitted each forbidden source. Strict connector conversations were excluded from shared history. |
| 5 | Retain the workbook, delete A, then import in B. | Deleting A cleared its search copies while the generated output record survived. The retained content hash and worksheet text matched. The design used the same workbook hash. |
| 6 | Add six unrelated files, search for K052, then replace the workbook with a dispatch model lacking K052. | Search found the original KPI before replacement. The obsolete workbook and its generated design then disappeared from current evidence. Removing the replacement deleted its indexed passages. |
| 7 | Try release before functional verification and again after changing the model. | PostgreSQL blocked the tested approval and stale promotion. This test supplied a synthetic success record between those checks. |
| 8 | Run both generated dashboards in isolated Chromium. | 36 CBOB question checks, a separate retained-quarter follow-up and one dispatch question passed. The tests visited 13 and five views respectively and checked four initial viewport widths. |
| 9 | Replace live Word bytes, restrict a chat during extraction and delete another file while the worker holds its lease. | Retrieval returned the new text, rejected the revoked read and discarded the deleted file’s passages. A new same-name copy won over an older matching passage. |
| 10 | Change a saved input, pin the older source, then return to the latest. | The current workbook changed as requested. Compatible versions created unapproved designs. The chat output linked to the superseded saved workbook left automatic retrieval. |
| 11 | Create a real private Site with PostgreSQL and temporary SQLite storage, approve an updated design, then refresh. | The rebuilt HTML contained the approved workbook digest. A separately edited draft was untouched and the unverified draft could not generate a briefing. A Site linked from chat was invisible to an unrelated project. |
| 12 | Generate two briefings from the local dashboard exercise. Convert with LibreOffice and inspect both eight-page PDFs. | Both passed the local slide checks. A deliberately incorrect Site revision failed. The dispatch example now shows 186 of 200 deliveries and the six percentage point difference between depots. |

#### Retrieval timing

Two local runs read the four documents before indexing in **2,499 and 2,415 ms**. Six indexed queries took **101–144 ms**. These were different queries. The indexed cases also searched the additional linked chats. The database, files and parser caches were local. The first read exceeded the proposed two-second budget. The worker moves this cost ahead of a question when it can finish in time.

These are elapsed milliseconds for the **whole batch** of concurrent lookups against synthetic, single-passage saved text files. Each lookup requested the same term, returned up to four passages and checked project membership again. The pool allowed ten simultaneous database connections.

| Indexed files | 1 request | 5 requests | 20 requests |
|---:|---:|---:|---:|
| 1 | 38–55 | 221–474 | 596–862 |
| 10 | 40–47 | 125–173 | 429–449 |
| 50 | 38–49 | 148–174 | 442–507 |
| 200 | 58–124 | 194–316 | 637–916 |

Each cell shows the range across two batches. A TypeScript check ran concurrently. These timings exclude inference, browser rendering and cloud storage. They do not establish a service percentile or measure the cost of a large collection of multi-page PDFs. Repeat in staging with realistic file sizes, user distributions and simultaneous uploads. Measure per-request p50 and p95, model tokens and time to first answer separately.

### What ships in the working tree

- **Search and reuse.** Project Chat searches linked conversations, archives and the latest summaries before selecting five excerpts. The query scores the first 64,000 characters per turn, ranks up to 64 candidates and excludes tool messages and restricted conversations. The streaming, non-streaming, autonomous and explicit agent dispatch paths can pass private evidence. The Dev and Sites metadata paths check feature access. Agent and model behavior still needs live acceptance.
- **Source selection.** For identical names the pinned saved revision takes precedence, followed by the latest saved revision and then the newest live file. Different filenames remain separate. The evidence panel reports conflicts, retrieval time, coverage and failures. Linked sources follow the chat’s access and expiry. Saving an independent copy makes it persistent until removal. Validate the organization’s retention policy before rollout.
- **Background extraction.** The second migration backfills eligible sources and adds a PostgreSQL queue. Workers claim jobs with expiring leases, retry failures and discard removed or replaced jobs. Deletion cascades to indexed text. The worker sweeps expired output indexes once per minute. Live retrieval also checks expiry and reopens selected files to compare hashes. Saved files use immutable revisions. The Projects page exposes indexing status and retry for failed or partial saved files.
- **Evidence limits.** The inventory considers up to 1,000 live and 1,000 saved files. The prompt lists up to 16 labels and four excerpts. On-demand reads support pages, versioned continuation and Excel cell ranges. The automatic unindexed parsing budget is 4 MiB per file and 6 MiB total. Indexes keep up to 512 overlapping sections per file. Image-only pages need OCR. Text and synonym search run by default. Optional local vector reranking examines up to 768 sections. The integration test uses a deterministic encoder to verify ranking. It does not evaluate downloaded model weights.
- **Output dependencies.** Project-aware chat output registration stores available reference IDs, versions, page or cell coordinates and chat timestamps in the same transaction. This records evidence made available to the request. It cannot prove which facts the model used. Automatic retrieval excludes outputs with stale direct saved references or inaccessible source links. Earlier untracked outputs, indirect dependency chains and copied answers need separate review. The system does not silently rewrite arbitrary reports.
- **Design and delivery.** The application imports a compatible replacement for the current design workbook as a new draft. It flags changes to observations, filings and actions. An incompatible spreadsheet remains available to inspect. Arbitrary legacy workbooks still require mapping. Explicit design approval can rebuild untouched generated Site drafts. Browser verification is required again. A previously generated briefing can then refresh with its new screenshot. Rendering checks cover notes, selected numeric claims, branding, version, page bounds and screenshot presence. Inspect warnings before sharing. PowerPoint fidelity and visual quality remain separate acceptance items.

### Rollout and remaining acceptance

1. Back up the database and rehearse the private-project and project-search migrations in staging. Budget storage for extracted text and vectors. The migrations and queue triggers are installed during startup even when the feature is hidden.
2. Keep `PRIVATE_PROJECTS_ENABLED=true` and `PROJECT_INDEX_WORKER=true` on at least one application instance with access to the original files. Set `PROJECT_INDEX_WORKER=false` on instances without file access. Enable `PROJECT_SEARCH_METRICS=true` for aggregate durations and counts. Leave `PROJECT_LOCAL_EMBEDDINGS` blank unless local weights and memory are provisioned. Setting it to `bge-m3` or `mxbai-embed-large` can trigger a model download. No remote embedding service is used by this path.
3. Exercise authenticated chat, agent handoff, project switching, selected sources, restored and shared chats, revocation and retention against the real storage and deployed tool configuration. Check that private text never reaches unrelated projects through personal or category memory. Test the deployed browser worker and configured PDF converter. No production deployment or live model evaluation was performed.
4. Monitor queue lag, failed/partial files and latency. Disabling the worker pauses processing while retaining jobs. Disabling private projects stops the retrieval feature. Neither flag removes stored data. Review retained copies and indexes before any separate cleanup.

### Presentation evaluation after user-path acceptance

Use the same source snapshot, executive audience, eight-slide brief and visual reference across the baseline Assistant, revised Assistant and ChatGPT reference. Keep the workbook and evidence frozen. Repeat with the dispatch example to test generality. Record the actual model, generation settings, rendering engine, elapsed time, retries and manual edits.

1. **Retrieval check.** Record whether the deck builder received the correct facts, latest decision, screenshot and source revision. Repeat once using a supplied verified evidence bundle. A material improvement on the second run identifies a retrieval gap.
2. **Story and visual design.** Blind-review the rendered slides in identical order and resolution. Score each from 1 to 5 for decision clarity, hierarchy, chart choice, density, consistency, branding and notes. Record concrete defects by slide.
3. **Renderer isolation.** Render the same PPTX in PowerPoint and the configured PDF renderer. Compare cropping, font substitution, chart labels, line breaks, overlaps and aspect ratios. Distinguish defects present in the authored slide from renderer-specific differences.
4. **Revision test.** Change one KPI and regenerate. Verify every dependent chart, speaker note and screenshot. Ensure unchanged claims and layouts remain stable.
5. **Release proposal.** Require zero unsupported figures, leaked prompts, stale screenshots, clipped text or broken links. Aim for a median reviewer score of at least 4/5 in each dimension and report disagreements. Limit this work to generation and rendering.

### Engineering references

- [Index migration](../../src/lib/db/project-search-migration.ts), [worker](../../src/lib/projects/indexer.ts), [evidence tracking](../../src/lib/projects/provenance.ts), [draft refresh](../../src/lib/projects/refresh.ts), [render checks](../../src/lib/projects/render-review.ts)

- [Project context and retrieval](../../src/lib/projects/context.ts), [project storage](../../src/lib/projects/store.ts), [migration](../../src/lib/db/projects-migration.ts), [API](../../src/app/api/projects/route.ts)
- [Streaming route](../../src/app/api/chat/stream/route.ts), [non-streaming retrieval](../../src/lib/rag.ts), [history query](../../src/lib/db/compat/threads.ts), [Office extraction](../../src/lib/projects/office.ts)
- [PostgreSQL exercise](../../scripts/test-project-continuity.cjs), [structured-read tests](../../src/lib/projects/continuity.test.ts), [dashboard exercise](../../scripts/test-solution-dashboard.cjs)

Reproduce in a disposable environment with Node 20, tsx, Playwright Chromium, LibreOffice and a temporary PostgreSQL cluster. The integration script requires a local Unix socket under `/tmp/<directory>/socket` on port 55481, role `cbob` and database `postgres`. It creates and drops only its randomly named test schema. Do not point it at a production cluster.

```sh
PROJECT_TEST_SOCKET=/tmp/cbob-tools/socket node -r tsx/cjs scripts/test-project-continuity.cjs
node -r tsx/cjs src/lib/projects/continuity.test.ts
SOLUTION_TEST_DIR=/tmp/cbob-tools/evidence node -r tsx/cjs scripts/test-solution-dashboard.cjs
SOLUTION_TEST_DIR=/tmp/cbob-tools/evidence node -r tsx/cjs scripts/test-project-render.cjs
```

The project feature is enabled unless `PRIVATE_PROJECTS_ENABLED=false`. Existing Dev permissions govern the design and hosted build actions. This review did not deploy the migration, switch models, alter the existing pilots or publish a site.

## Local retest

17 December 2026 · Local checkout based on `ec972ca0` · Synthetic data

The [production review](../project-production-browser-review-2026-12-17.md) is the baseline. The new results come from local Chromium, a disposable PostgreSQL instance and offline tests. No production settings, model assignments, workbooks or published Sites changed.

### What changed for users

| Workflow | Production baseline | Local retest |
|---|---|---|
| Embedded form bots | Ask and Enter both left the answer blank. The same symptom was reproduced locally in an unmodified sandbox. | The shared preview dispatches local submit events. All 36 Compass questions passed plus a follow-up that retained Q2. The dispatch dashboard and an independent form bot also answered. |
| CBOB comparison | General chat returned the correct calculation. Embedded ranking and comparisons failed. | Embedded ranking returned Bank A 8%, Bank B 4%, sector 4.8%. Peer comparison, Bank B in Q2, missing-input cases and stress checks passed. |
| New project chats | Two chats needed manual model selection. Their labels stayed identical. | The React selector enabled Send on Auto in both chats with no active default. A valid default and a named choice were respected. Strict-source mode required a compatible named selection. An empty catalogue and a retired override blocked Send. PostgreSQL verified first-message naming preserved the project prefix and could not overwrite a renamed chat. |
| Project context | Chat recovered a prior decision and cited the right workbook. | Source projection returned the same numerator and denominator for each bank. Database tests withheld that projection without Dev access and after replacement. Range references were recorded without copying the cell values into the source manifest. |
| Managed drafts | The production workspace did not expose draft creation. | A local private draft was rebuilt with its manual edit intact. Unverified deck generation stayed blocked. Production permissions remain unchanged. |

The [shared preview](../../src/lib/site-hosting/interactive-preview.ts) runs in Projects, Sites prototypes and HTML artifacts. It keeps the opaque origin and native submission restrictions. The independent form test checked required fields, multiline entry, a non-submit button and zero outbound requests. Existing local JavaScript must handle the submit event. This change does not provision a live AI endpoint or enable forms to post across the sandbox.

### Token comparison

The [benchmark](../../src/lib/projects/grounding.test.ts) uses `o200k_base` on serialized JSON and a single-period workbook question. The three measurements have different scopes and cannot be added together.

| Payload | Before | After |
|---|---:|---:|
| Static autonomous tool definitions plus clarification, assuming all eligible tools enabled | 29 tools, 17,694 tokens | 6 tools, 1,923 tokens |
| Three K052 worksheet reads, including all original cell values and addresses | 388 tokens | 366 tokens |
| Selected K052 evidence in the initial context | No projection | 142 tokens for the facts, excluding the document ID and wrapper |

The 89% reduction applies to tool definitions in this fixture. A live category may enable fewer tools or include custom definitions. The projection spends a small amount up front so the assistant can answer without repeated reads. It requires an authorized, current imported template and a matching metric and period. The original reader remains available for other spreadsheets and missing or disputed inputs. Tool selection stays broad for generation, forced routing and browser tasks.

### Reproduction and release checks

Run in a Node 20 environment with tsx, Chromium and the repository dependencies available. Use an isolated test database only for the final command.

```sh
node -r tsx/cjs scripts/test-interactive-previews.cjs
node -r tsx/cjs scripts/test-chat-model-selection.cjs
SOLUTION_TEST_DIR=/tmp/dashboard-evidence node -r tsx/cjs scripts/test-solution-dashboard.cjs
node -r tsx/cjs --test src/lib/projects/*.test.ts src/lib/connectors/{source-model-policy,strict-chat}.test.ts src/lib/{conversation-context,upload-on-demand-contract,request-budget}.test.ts src/lib/llm/providers/openai-responses.test.ts
PROJECT_TEST_SOCKET=/path/to/disposable/socket node -r tsx/cjs scripts/test-project-continuity.cjs
```

Chromium used the real generated HTML and the real model selector with simulated model API responses. A separate offline run used the production scoring function with simulated catalogue and routing inputs. It chose the only active model for two questions and refused selection after that route was disabled. The standalone suite covered 13 CBOB views and five operations views across four screen sizes. All 79 focused unit tests passed. The file suite exercised Excel, Word, PowerPoint and PDF reads, source preferences, revocation, retention and revision changes.

After deployment, use two fresh chats in the private QA project. Record a new decision in one and request it with the Q3 K052 comparison in the other without pasting the decision or balances. Check the actual selected model, both Send actions, titles, workbook revision and cell references. Repeat the three previously blank questions in the signed-in embedded preview.

For a controlled replay, `PROJECT_SEARCH_METRICS=true` enables request-scoped diagnostic logging. Group input estimates and available OpenAI streaming usage by the random trace. Compare aggregate input, cached input, output, number of calls and latency with the previous UI reading of 195,973 total tokens and 21.6 seconds. Cached input is a subset of input. Tool results are included in message estimates. Missing provider usage stays unknown. The local run cannot establish live savings.
