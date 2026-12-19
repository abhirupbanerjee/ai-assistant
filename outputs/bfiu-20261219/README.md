# Bahamas FIU cross-workspace validation

19 December 2026 · AI Assistant at `6528cc7e` · Integration change `ad1e8df9`

**Verdict — partial pass.** A deliberately reconciled K05 reached all four consumers. I would hold production rollout until a source revision reliably invalidates every dependent metric and Dev checks the actual calculation. The result is a local integration test with synthetic data.

[Standalone prototype](BFIU-Intelligence.html) · [Connected draft](index.html) · [Data catalogue](BFIU-catalogue.xlsx) · [Performance architecture](BFIU-Performance.html) · [Solution architecture](BFIU-Solution.html) · [Test output](evidence.txt)

## What ran

I used the same research, catalogue, performance measures, design and interactive prototype sequence as the earlier CBOB and GBB cases. The [performance architecture](BFIU-Performance.html) maps statutory duties to owners, actions and KPIs and includes links to the source documents. The [solution architecture](BFIU-Solution.html) separates restricted records from approved aggregates. It describes a proposed approach. The test does not establish how the FIU operates internally.

The workbook contains 20 routes and controls, 12 measures, 5 roles, 5 views, 11 datasets, 98 field definitions and 9 sources. The eight tabs include a synthetic snapshot. The first row and column are reserved for the application’s exact import headers. The general register tab is called Other reporting routes because the specialised inbound and outbound tabs are named for GBB in the importer. The example data is fictional throughout. Rates use counts from the snapshot. The workbook is a definition register, with calculations in the [executable model](BFIU-design.json) and site.

I prepared the research, model and prototype outside the app. The harness checked the saved workbook against every model row and imported the actual catalogue into PostgreSQL. It used two project chats, the project design workbook round-trip, a schema-valid Dev draft, a simulated Champ schedule and real private Site revision storage. The approvals and successful source-check timestamp were test fixtures. No signed-in browser session was available. No live model, external monitor, notification delivery, remote worker verification, production deployment or publication was tested. The stored previews are exported copies from a temporary database. The connected widget shows the sector-wide metric independently of the custom page filters. Changes in the local files do not synchronise with a running server.

## The test case

K05 measures the share of expected institutions with a valid quarterly terrorist property report by the confirmed portal close, including nil returns. K06 includes later valid receipts up to the snapshot. The cutoff is a separate input from the management threshold. [FIU Notice 2 of 2025](https://www.fiubahamas.org.bs/wp-content/uploads/2025/03/Public-notice-2-2025.pdf) gives 15 working days and 5 pm. [FIU training slide 10](https://www.fiubahamas.org.bs/wp-content/uploads/2025/08/MLRO-2025-Terrorist-Property-Timely-STR-Filing.pdf#page=10) instead refers to the 15th of the following month. I used the specific notice as the planning basis. Validate the portal calendar for each cycle before scoring actual receipts. No operational due date or breach of law was inferred.

| Q3 2026 fixture | By close | Received by snapshot | Late | Missing |
|---|---:|---:|---:|---:|
| Banks | 9/10 | 10/10 | 1 | 0 |
| Insurers | 5/6 | 5/6 | 0 | 1 |
| Gaming | 2/4 | 3/4 | 1 | 1 |
| All sectors | **16/20 (80%)** | **18/20 (90%)** | **2** | **2** |

The Q3 difference would reverse the Champ decision. With the illustrative rule strictly below 90%, K05 triggers an exception and K06 would not. The inputs are classified aggregate counts. Raw eFiling events, calendar computation, nil-return classification and duplicate removal remain proposed upstream controls.

## Observations

| Test | Observed result |
|---|---|
| Chat continuity | The delivery chat retrieved the prior research chat’s Coral decision and the original K05 meaning at KPI definitions!A6:I6. After model approval it received the formula at Metrics!A6:J6 and all three inputs at Rows!A8:D10. Removing Dev access withheld the structured numeric projection. This verifies input to the model, not a generated reply. |
| Model handoff | The catalogue alone could not drive a Site calculation. The separate design proposed 10 conflicts for 10 matching KPI codes. The harness compared names, units and decision text before revising and approving the executable versions. All 14 numeric checks and 12 question checks passed. |
| Champ | Binding failed without a successful source check. After seeding success, the monitor returned K05 v2 at 80%, below 90%. The baseline continuity suite also exercised report change detection, deduplication and partial reads. |
| Dev | An unbound coded review was blocked. A subsequent edit invalidated the binding. The first binding still accepted a different numerator, described below. |
| Sites | The private revision preserved the custom page and appended only the selected sector series to the project widget. No evidence IDs or Gaming rows were present in the widget. The custom page already contains fictional sector rows. Release failed before verification as expected. |
| Conflict and recovery | A competing K05 meaning including late receipts withheld the rule in Chat, blocked Dev and Champ and flagged all four bindings. Choosing the existing version restored the checks. A new design revision blocked Dev and Champ. |
| Browser | At 390 and 1360 pixels, both versions passed 120 comparisons each against the common engine. These are 10 KPIs × 4 scopes × 3 quarters, repeated over four renderings. The browser also checked filters, evidence, rule expansion, the connected widget’s three periods and follow-ups. It observed no page errors or HTTP requests. K11 and K12 have no observations. |
| Regression baseline | The five project and Champ test files passed, as did the repository continuity suite and the mounted definition controls at 390 and 1280 pixels. The controls used simulated API responses. |

## Findings and release gates

1. **High — upstream changes stop at the executable version.** Replacing the catalogue with changed IN06 timing and a changed K05 business rule made IN06 stale. Chat, Dev, Champ and Site bindings all remained unflagged and Champ still returned 80%. The design replaced the source dependencies with TIMELY and EXPECTED. Preserve the approved catalogue term, source digest, lineage and field mappings when creating executable terms. In `src/lib/projects/catalogue.ts`, `definitions.ts` and `src/lib/db/definitions-migration.ts`, require current upstream versions for calculations. Repeat the replacement and require all consumers to signal review before reuse.
2. **High — the initial Dev comparison accepts a different numerator.** A valid draft with K05 and its exact title, all valid receipts including late as numerator and expected filers as denominator passed submission checks, binding and the project guard. That definition would calculate 90%. No real approval was submitted. In `src/lib/projects/definitions.ts` and `src/lib/dev/reviews/model.ts`, bind a structured calculation contract or require an explicit reviewed mapping. Reject the K06 numerator under K05 and retain the existing draft-change guard.
3. **High — the shared question engine can answer for the wrong population.** “K05 for Abaco?” returned the sector 80% even though the fixture contains no geography. “K05 by geography” correctly declined. “K05 on time?” fell into the generic K094 timing branch and reported missing inputs. Resolve explicit IDs before keyword routing in `public/solution-engine.js` and ask for clarification on unsupported scopes. Extend `src/lib/projects/acceptance.ts` with actual value, scope and unavailability checks. The custom prototype handles these examples independently. Its calculator supports a limited vocabulary and is not a live AI assistant.
4. **Medium — silent omission and limited lookup.** Renaming the supported general register to Submissions to BFIU reduced import from 160 to 140 without a warning. Direct definition lookup for IN06 returned no matches because that path selects metrics only. This does not rule out ordinary document search. Add a generic register mapping and report skipped sheets before import. Test exact source, obligation, field and KPI queries with coordinates.
5. **Compatibility — Excel reader.** The first generated XLSX used namespace-prefixed worksheet and workbook elements. The app’s ExcelJS reader failed during load. I normalised namespace notation on the delivered copy, then reran worksheet checks and the actual import. I reviewed all eight sheets via LibreOffice because the spreadsheet renderer stalled. Native Microsoft Excel was not tested.

## Replay

Run from the AI Assistant repository root with Node 20, tsx, the repository dependencies and Playwright Chromium. Use an isolated disposable PostgreSQL cluster with a local socket under `/tmp/<directory>/socket`, port 55481, user cbob and database postgres. The test creates and drops a uniquely named schema. The optional BFIU_PREVIEW setting regenerates index.html and project-metric.js. Omit it to keep the exports unchanged.

```sh
node -r tsx/cjs --test src/lib/projects/*.test.ts src/lib/task-runs/champ*.test.ts
node -r tsx/cjs scripts/test-project-definitions-ui.cjs
export PROJECT_TEST_SOCKET=/tmp/your-test-cluster/socket
node -r tsx/cjs scripts/test-project-continuity.cjs
node -r tsx/cjs outputs/bfiu-20261219/test-bfiu.cjs
node outputs/bfiu-20261219/test-browser.cjs
```

The harness records current defects to make them reproducible. Once fixed, update the assertions for the incompatible numerator and catalogue replacement. A successful harness exit today means the described behaviour was reproduced.

For a deployed acceptance test, run with the app and task worker on the same build and feature settings. Start two new private project chats, record a unique decision in one, and ask the other to explain K05 for Q3 without repeating the numbers. Inspect citations and actual model output. Verify the monitor with an authorised test source and capture notification delivery. Change only the approved reporting rule, then verify that every dependent review, draft and monitor requests reconciliation. Keep all data fictional.
