# GBB output review and release priorities

17 December 2026 · Gaming Board for The Bahamas · Private prototypes using fictional records

## Decision

Prioritise agreement on what each KPI means and how each Site answers questions. AI Assistant covers most of the navigation in the reference and its sample balances reconcile. A user can still move from a draft Dev mapping to a workbook and get a different definition for the same identifier. A working menu and a successful render both missed that problem.

## What was compared

- [Original ChatGPT prompts and deliverables](https://chatgpt.com/c/6b245502-7b30-83ea-bab9-896b767830bc) and [GBB Gaming Supervision](https://gbb-supervision.abhirupbanerjee.chatgpt.site). The hosted login required sign-in. I tested the saved version 1 locally after matching its source commit `b59eaf98` to the Sites version record. The original deck and workbook files were unavailable for independent rendering or recounting. Figures specific to them below come from the original delivery messages.
- [AI Assistant project](https://ai.abhirup.app/projects?id=051a92ba-6515-4347-91f6-1b0f947b61da), [prototype and deck chat](https://ai.abhirup.app/chat?thread=66335e1a-e99d-448c-b566-6c9ce3c0ba25), [research chat](https://ai.abhirup.app/chat?thread=c783c444-ee9c-4abe-9492-0a4aa0c66614), [Dev draft](https://ai.abhirup.app/dev?review=4d41cea2-0dc6-4ae8-9cde-21bfb4d14ddf) and [production-hosted private preview](https://ai.abhirup.app/sites?edit=site-7245520ecc02129e), revision `40c38b8f`. I inspected the exported code, workbooks, revised PDF and all nine slides rendered with LibreOffice. The previous comparison reported testing all 47 destinations. This review sampled functionality and checked the catalogue.
- These are outcomes from a real workflow with retries and changed instructions. The UI shows an initial DeepSeek Flash attempt, followed by Astra 6.3. The final deck was explicitly constrained. Neither a controlled model comparison nor a legal validation of the underlying obligations was performed.

## Coverage and usefulness

| Area | ChatGPT | AI Assistant | Interpretation |
|---|---|---|---|
| Reporting entries | 37 incoming, 20 outgoing or related, 7 supporting | 23 incoming, 10 outgoing, 8 other | 64 and 41 include different groupings. Reconcile by purpose, sender, trigger and evidence before calling a requirement missing. |
| KPIs | 20 definitions accessible from the Site | 9 register definitions. The catalogue separately lists 22 dashboard measures and components | Definitions, proxies and working calculations need distinct status. |
| Roles and menu destinations | 16 roles, 53 combinations | 15 roles, 47 combinations | AI Assistant splits casino and gaming house operators. ChatGPT has distinct enforcement, secretariat and administrator workspaces. |
| Catalogue | 33 datasets, 257 fields reported | 16 datasets, 89 fields or expressions inspected | AI Assistant documents limitations well. Its 29 episode rows describe six guided scenarios and four supporting features, so they cannot be compared directly to the reported 34 ChatGPT workflows. |
| Assistant | Beacon available to 10 role views including Board. Catalogue lookup, evidence, case explanations, scenarios | 5 role views including Executive but excluding Board. Four question types, evidence cards, review history | Both use local rules. The strongest AI Assistant feature here is tracing an exception back to an individual return. |
| Presentation | 19 slides, eight illustrative interfaces and two worked cases reported | Nine slides with notes and navigation. Slide 5 describes a Board dashboard without showing one. Slides 2–5 and 8 repeat the same three-icon list | A deck can pass visual checks and still leave the audience unable to see how the solution works. |

The AI Assistant catalogue's **Register map** identifies 19 entries as unbuilt, nine partial, eight outside scope, four simulated and one token only. That is honest documentation of prototype coverage. The **Measures** sheet maps unmatched tax to K03, on-time filing and inspection completion to partial K01 and K06 implementations, and reserve days to a K04 proxy. Five definitions remain register-only.

## What broke across the workflow

**K05 has two meanings inside one project.** The AI Assistant register, KPI definitions row 6, the revised brief and the catalogue, Measures row 26, agree on betting net win. The pending Dev design uses fully remitted receipts within seven days, matching ChatGPT. The AI Assistant catalogue puts remittance under RT06 and says it is unbuilt. Both measures can coexist. Matching references by ID alone could attach a currency value to a timeliness ratio. The review is still a draft and there is no evidence that the wrong calculation was published.

**The timing matters.** The deck was ready at 9:04 pm, Site generation began at 9:05 pm, the Excel register arrived at 9:06 pm and the revised brief at 9:08 pm. The catalogue followed the Site. The deck could not have used the completed workbook. Project links make material discoverable, but downstream work needs to recognise changes to its inputs. A context preview for K05 returned both workbooks, the presentation, PDF and chat messages. The UI showed generic page or sheet 1 labels and partial PDF indexing. This does not prove the correct records were retrieved.

**The presentation was expensive to recover.** The first request attempted 18 slides against a configured maximum of 15. The next request using `/slide` hit a layout error. The successful request specified nine slides, simple layouts, at most three short points per slide and detail in notes. The interface reported local checks and an unavailable model review. The two failed turns displayed 308,024 and 209,383 tokens, then 174,832 for delivery. That is 517,407 of 692,239 displayed tokens on unsuccessful turns, or 74.7%. These are UI counts, with no verified billable amounts or matched ChatGPT usage. The 15-slide limit is a configuration value observed in this run.

## Browser and data checks

| Test | Observed result |
|---|---|
| AI Assistant Q4 reconciliation | Workbook reset rows give 7 of 12 on time, 5 of 8 visits completed and one open reserve case. The dashboard shows 58%, 63% and one. TX-412 contributes B$3,200 and TX-420 contributes B$800, agreeing with the B$4,000 assistant answer. Two missing returns were explicitly excluded. |
| AI Assistant scope change | After “Which tax payments need matching?”, “And for casinos?” fell back to the topic list. Selecting Casino manually and repeating the full question returned B$3,200. “And for gaming houses?” also failed. The underlying data supports B$800. |
| KPI lookup and remittance | Beacon explained K05 and separated B$100,000 received from B$90,000 transferred and B$10,000 outstanding. AI Assistant declined both K05 and the transfer question. Its operator payment matching is a different process. |
| Two additional inspections in Abaco | Beacon calculated 20/24 or 83%. AI Assistant substituted the current overdue list and 5/8 or 63%. Its scenario lacks geography. An explicit missing-data answer would be safer. |
| Beacon follow-up limit | A hypothetical B$5,000 transfer left B$5,000. “And another 2000?” showed B$8,000 against the original B$10,000. The topic persisted, but the hypothetical did not accumulate. The UI should distinguish a new scenario from a cumulative one. |
| Walkthrough integrity | AI Assistant's second tour points to TX-415. The data generator uses a final digit of 0–2. The catalogue flags the defect. TX-412 is the actual casino example. |

## What changed in the last release

Compared committed `608eadde` with `0e3316ed`. The production UI did not expose its build hash. Uncommitted local changes are excluded. There is no matched earlier GBB run for a before-and-after percentage.

- [Shared calculations](../public/solution-engine.js) retain an unnamed measure through a peer comparison. [Regression cases](../src/lib/projects/acceptance.ts) cover the follow-up. The [CBOB hosted retest](compass-hosted-production-rebuild-2026-12-17.md) recorded 39/39 after rebuild. The GBB export implements its own four-topic matcher in `review.js`. That is why a platform fix can pass Compass and leave this workflow exposed.
- [Project refresh](../src/lib/projects/refresh.ts) supports explicit adoption or refresh with revision checks. GBB is linked. A link alone establishes neither use of the managed engine nor approval of a common design. Preserve custom layouts and workflows when upgrading the assistant.
- [Presentation checks](presentation-quality-remediation-2026-12-17.md) improved collision detection and delivery verification. [Research reuse](../src/lib/pptxgen/turn.ts) is limited to one tool loop, and [automatic deck routing](../src/lib/auto-model-selector.ts) is opt-in. A manually selected Astra run cannot demonstrate Auto quality or cost savings.
- CHAMP gained [URL handling](../src/lib/task-runs/champ-urls.ts) and monitoring changes. The earlier GBB run reported a host restriction and no active schedule. No recurring monitoring result is credited here.

## Recommended release sequence

| Order | Shared change | Acceptance test |
|---|---|---|
| 1 | Version definitions in Projects and Dev. Store source revision, identifier, unit, formula, owner and approval. Check for incompatible matches before generating or approving dependent outputs. | Import both K05 definitions. Surface both sources, preserve distinct meanings and identify affected views, slides and monitors when one changes. A new linked chat finds the exact cell or page without reattaching files. |
| 2 | Provide a common Site assistant for custom and managed Sites. Supply role, period, scope, measure, prior scenario and allowed evidence to verified calculations. Keep optional language generation separate. | B$4,000 → casinos B$3,200 → gaming houses B$800. Reject missing geography explicitly, distinguish cumulative scenarios, clear scope on role changes and rerun the Compass tests. |
| 3 | Plan presentations against live limits before generation. Reuse project evidence by revision and repair only the failing layout. Show a real dashboard, data flow and two worked cases within the permitted length. | Original brief produces one editable deck without a rewritten prompt. Render every slide, check notes and links, verify at least one calculation against the register, compare first-pass delivery and provider usage over repeated matched runs. |
| 4 | Run data-aware Site tests and CHAMP readiness checks. | Resolve every tour ID, verify handoffs and role restrictions, reconcile filters to the workbook, preflight both app and worker access and prove one changed source produces one reviewable alert before enabling a schedule. |

Use the same generic tests on a second project. The goal is for a fresh chat or Site to inherit the right approved data with minimal rework, even when artifacts finish out of order.
