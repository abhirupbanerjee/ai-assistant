# Shared project context — release review

19 December 2026 · AI Assistant main at `6528cc7e` · Local synthetic BFIU pilot

**Hold broad rollout.** A direct conflict on K05 correctly flagged Chat, Dev, Champ and Sites. Changing just its source reporting rule left every binding marked current. The distinction matters because two valid measures lead to opposite decisions. In Q3, K05 counts 16 of 20 returns within the window (80%). K06 counts 18 of 20 including late returns (90%). Only K05 triggers the pilot alert set to strictly below 90%.

[Integration results](results.txt) · [Scope and SQLite results](scope-and-storage.txt) · [Original BFIU exercise](../bfiu-20261219/README.md)

## Release blockers, in recommended fix order

| Priority | Reproduced behaviour | Required change and acceptance test |
|---|---|---|
| 1. Preserve dependencies | The approved executable K05 records TIMELY and EXPECTED. It loses the original IN06, S05, D01 and D05 links. Editing only IN06 timing in the source workbook made IN06 stale. All four consumers remained clear, the Dev guard accepted the review, Champ returned 80% and the Site projection still worked. | Keep the business definition and calculation as separate linked versions. Retain source digest, row, typed field mappings and upstream revisions. Use the same dependency check for the impact list and every consumer. Change only IN06 and require review before reuse. Verify an independent metric from a separate source stays usable. Keep historic answers and released files intact. |
| 2. Validate meaning in Dev | The wrong numerator passed draft validation, initial binding and the review guard. Using only the exact metric name without a binding also passed the guard and produced zero review warnings. Editing a bound draft correctly required rebinding. | Select a stable definition ID and version. Display the approved numerator, denominator, unit, scope and cutoff. Compare structured mappings. Require recorded reconciliation for free text. Reject the K06 numerator under K05. Apply identical checks to code, name and combined labels. |
| 3. Separate drafts in Chat | With the catalogue unchanged, a draft changed Gaming from 2/4 to 3/4. Its tests failed, approval was false and no active definition was returned. The Chat context still included the changed rows, implying 17/20 instead of 16/20. | Require a current approved design, matching active mapping and checks before presenting verified numerical inputs. Keep explicit draft review possible with clear status. For a normal query with this draft, withhold the figures or explicitly identify an approved historical snapshot. Test raw excerpts as well as structured facts. |
| 4. Validate periods in Champ | An approved test model with periods Q1, Q3, Q2 passed verification. The actual monitor selected Q2 at 90% and returned breach=false. The same observations in order selected Q3 at 80% and breach=true. | Require a sortable period end and a confirmed observation date or reject ambiguous ordering. Reuse the same latest-complete-period rule across consumers. Test reordered, duplicate, future, partial and overdue data, plus equality at the threshold. Keep page-read success separate from metric freshness. |
| 5. Strengthen design verification | Changing K05 to use all receipts and omitting its numeric tests still passed verification at 90%. Generic question checks look for metric names and a small subset of scopes. | Require independent expected values for every metric used by a monitor or Site. Test period, population, value and unit. Require K05 = 80%, K06 = 90%, and Gaming Q3 K05 = 50%. Reject missing coverage. The earlier 480 browser comparisons establish renderer consistency with the shared engine, not independent correctness of that engine. |
| 6. Honour explicit question scope | The shared engine answered “K05 in Q2” with Q3, “K05 for the gaming sector in Q2 2026” with 90% across all sectors instead of 75%, and “K05 for Abaco?” with 80%. K050 matched K05. “K05 on time?” used a different timing route. | Match whole IDs first. Interpret available short periods and ask for clarification if ambiguous. Preserve explicit sector and geography. Refuse unavailable breakdowns and periods. Add these exact questions to the common engine tests and test each separately implemented Site calculator. |

## Coverage and product limitations

- **Catalogue import.** Renaming Other reporting routes to Submissions to BFIU silently reduced 160 entries to 140. Add generic inbound and outbound mappings, show skipped tabs and counts before approval, and test the saved XLSX with the production reader. The earlier workbook needed XML namespace normalisation.
- **Knowledge retrieval.** Exact definition lookup for IN06 returned zero. The dedicated lookup selects metrics only. General document search remains a separate path. Extend approved retrieval to obligations, fields, datasets, sources and roles, with their locations and revision status.
- **Site refresh.** The custom connector intentionally handles one sector widget on a static private draft. It excludes login and collections, replaces the prior widget binding and verifies the widget by period. The custom page keeps its embedded values and calculator. Show which content is connected. To promise full refresh, use a managed dashboard or explicitly remap each chart and calculator to the approved data. Verify a changed value across all three before release.
- **Storage.** Keep PostgreSQL for project state and SQLite for per-site records. Separate SQLite runtime tests passed create, read, update, delete, reopen and isolation across users, revisions and the live store. The BFIU dashboard uses embedded aggregates. Testing a database-backed app through authenticated HTTP, deployment and restoration remains separate work if that capability is required.

## Engineering map

| Scope | Starting points |
|---|---|
| Version history and impact | [catalogue.ts](../../src/lib/projects/catalogue.ts#L108), [definitions.ts](../../src/lib/projects/definitions.ts#L190), [definitions migration](../../src/lib/db/definitions-migration.ts#L29) |
| Dev binding, approval and review UI | [binding and guard](../../src/lib/projects/definitions.ts#L321), [draft schema](../../src/lib/dev/reviews/model.ts#L24), [Definitions panel](../../src/app/(workspace)/projects/Definitions.tsx#L223) |
| Chat facts and retrieval | [context.ts](../../src/lib/projects/context.ts#L515), [lookup](../../src/lib/projects/definitions.ts#L43), [design metadata](../../src/lib/projects/provenance.ts#L84) |
| Latest period, thresholds and alert delivery | [model.ts](../../src/lib/projects/model.ts#L107), [monitor-check.ts](../../src/lib/projects/monitor-check.ts#L41), [champ-report.ts](../../src/lib/task-runs/champ-report.ts#L80) |
| Calculations and Site release | [acceptance.ts](../../src/lib/projects/acceptance.ts#L57), [shared engine](../../public/solution-engine.js#L59), [custom connection](../../src/lib/projects/connected.ts#L112), [design approval](../../src/app/api/projects/route.ts#L286) |

## Verification boundary and replay

The local run used the [existing BFIU files](../bfiu-20261219/), application functions, an isolated PostgreSQL schema and synthetic approval and schedule records. Chat observations concern data supplied to the model. Dev observations concern the project guard. No actual LLM response, reviewer sign-off, delivered notification or public release was claimed. The project test files also passed. The scripts below reproduce current behaviour, including defects. Convert the observed failures to explicit regression assertions as fixes land.

Run from the repository root with Node 20, tsx and the repository dependencies. For the final script use only a disposable cluster on port 55481 with database postgres and user cbob. Set PROJECT_TEST_SOCKET to its /tmp/<directory>/socket path. The script removes its own random schema at exit.

```sh
node -r tsx/cjs --test src/lib/projects/*.test.ts
node -r tsx/cjs outputs/bfiu-review-20261219/scope-and-storage.cjs
node -r tsx/cjs outputs/bfiu-review-20261219/replay.cjs
```

**Staging exit test.** Use matching app and worker builds with the feature enabled. Record a decision in one chat and retrieve it in another. Check the exact approved source and period. Bind the review, monitor and draft. Confirm one real test alert and suppression of its unchanged repeat. Change only the upstream rule, then require visible review on every dependent consumer. Reconcile and reapprove. Verify the new Site revision through the preview worker, test removal of project access, and repeat the earlier GBB independent-metric and CBOB sector-comparison cases.
