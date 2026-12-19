# Performance and KPI architecture

## Which decisions do the measures support?

The prototype tests whether expected quarterly returns arrived by close and whether they had arrived by a later snapshot. A different management question applies to each of the other FIU activities. Their measures describe workload and outputs. They cannot establish intelligence quality or enforcement impact.

| Objective | Catalogue measures | Proposed accountable view | Proposed review decision |
|---|---|---|---|
| Track intake and outstanding work | K01 STR intake, K02 immediate disclosures, K03 open requests | A01 Intake, V01 | Reconcile arrivals, investigate unmatched requests |
| Control processing and filing coverage | K04 handling exceptions, K05 timely coverage, K06 receipt coverage | A02 Coverage, V02 | Check controls and separate late from missing filings |
| Track analysis and dissemination | K07 completed analyses, K08 outbound exchanges | A03 Analysis, V03 | Check mix and bottlenecks, review authorised routes |
| Track governance obligations | K09 governance milestones | A04 Governance, V04 | Review incomplete stages against evidence and applicable dates |
| Decide where coverage needs management attention | Pooled K05 and K06 | A05 Executive, V05 | Compare quarters and commission an exception review |

Only K05 and K06 have sample results. K01–K04 and K07–K09 have definitions only. Each decision requires its own evidence. These measures should never be summed as a performance score.

## How the Q3 2026 decision is made

~~~mermaid
flowchart TD
    R["R03 • Quarterly TPR including nil"] --> E["D03 • 20 expected obligations"]
    E --> T["16 first valid by test close"]
    E --> L["2 first valid after close"]
    E --> M["2 missing at snapshot"]
    T --> W["K05 • 16 / 20 = 80%"]
    T --> S["18 received by snapshot"]
    L --> S
    S --> C["K06 • 18 / 20 = 90%"]
    W --> D{"K05 below 90%?"}
    D -->|Yes| A["A02 reviews sector exceptions"]
    D -->|No| N["Record result and monitor"]
    C --> A
    M --> A
    A --> V["A05 reviews quarterly totals and follow-up"]
    N --> V
~~~

The reviewer counts an expected obligation once, including nil returns. The two late and two missing returns explain the four outside the Q3 window. The pilot rule applies only to unrounded K05. At exactly 90%, the result is clear.

| Synthetic quarter | Expected | Timely | Late | Missing | K05 | K06 | Decision |
|---|---:|---:|---:|---:|---:|---:|---|
| Q2 2026 | 20 | 18 | 2 | 0 | 90% | 100% | Clear |
| Q3 2026 | 20 | 16 | 2 | 2 | 80% | 90% | Review |

The 10 percentage point fall in K05 reflects one fewer timely return each from Banks and Gaming. Gaming accounts for two of the four Q3 exceptions. Insurers and Gaming each have one missing filing. Aggregate data cannot establish why these changes occurred.

## Review cadence and evidence

At close, A02 verifies the eligible cohort, approved window and first valid receipts. At the fixed snapshot A02 separates late and missing returns and records a disposition. A05 reviews pooled trends quarterly. Record who owns the follow-up and when it is due. Require evidence of closure at the next review. No message or filing is sent by the prototype.

The catalogue maps R03 to D03. The Synthetic TPR worksheet uses columns C, D and E for expected, timely and received counts. I and J are K05 and K06. K holds the decision, L the late count and M the missing count. Use rows 2–4 and 6–8. Reconcile to rows 5 and 9. A missing real window must suppress K05, the late count and the flag. The sample uses TEST windows only.
