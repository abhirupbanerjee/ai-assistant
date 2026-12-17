# AI Assistant production browser review

17 December 2026 · Authenticated Default workspace · Fictional CBOB records

**Cross-chat retrieval passed. Embedded Ask Compass failed.** Chat retrieved a decision from a different conversation and combined it with the right workbook revision. The new dashboard displayed the correct peer comparison, but submitting a question in its embedded preview gave no visible answer.

[Private QA project](https://ai.abhirup.app/projects?id=9796dfe3-17e7-4af0-a8e1-875da08da585) · [Generated PowerPoint](https://ai.abhirup.app/api/documents/880/download) · [Earlier local acceptance](features/projects.md#continuity-tests)

> This is the initial production baseline. See the [local retest](features/projects.md#local-retest) and [subsequent Compass production retest](compass-production-retest-2026-12-17.md) for later results.

## What changed

The earlier hosted CBOB Compass Pilot remains a separate private preview, revision `b9c472b9-adb4-40e3-b87f-66981aff592e`. The new test used the production Projects interface to generate and approve a fresh sample design inside a separate QA project. No existing design, published Site, production setting or access grant changed. The UI did not establish the exact deployed commit. Implementation references below use the local checkout at `c74a6dd1`.

| Check | Previous evidence | Authenticated production result |
|---|---|---|
| Cross-chat continuity | Earlier local tests used fixture decisions, files and a test encoder. | A second chat recovered SANDPIPER-417 and 18.25% without being given either value. It kept the review threshold separate from the workbook’s illustrative 17% capital floor. |
| Excel grounding | Local tests recovered definitions and ranges. | The downloaded workbook hash matched the project revision. All three cited ranges matched. The answer correctly named Bank A. |
| Dashboard | Older hosted preview had 12 views and only Q2 and Q3. | The new embedded design opened all 13 views with eight quarters. Entity and period filters updated the values. The overview had no horizontal content overflow in the main element at the four offered widths. |
| Stress | The older pilot already supported capital losses. | Moving from 20% to 10% and back changed sector capital adequacy from 22% to 24.75% and back. The gap went from B$5m to B$3.5m and back. This is retained functionality. |
| Ask Compass | The old hosted pilot returned the 4.8% sector value for a ranking and “Data unavailable” for “Compare banks”. The earlier standalone local test passed 36 questions and a follow-up. | New production iframe showed empty output for highest NPL, “Compare banks” and a Bank B Q2 follow-up. Both Enter and Ask were exercised. The separate general Chat calculation succeeded. |
| Presentation | The previous local test rendered two fixed eight-slide examples. | Chat generated a three-slide PPTX from prior work in 17.9 seconds. The production PDF preview displayed all three pages. The PPTX contained a native chart, calculation table and speaker notes. Project search in the first chat retrieved slide 1 with notes and slide 3 for a KPI query. |
| Delivery | Local storage tests exercised the managed draft path. | Dev displayed read-only source access. Preview design was available. Create private Site draft was absent after approval, so the hosted rebuild, verification and managed briefing flow remains unverified. |

## Calculation and performance evidence

The second prompt requested the prior code and threshold plus a Q3 2026 K052 comparison. No source file, threshold, code or bank balances were pasted into that chat. Both project chats required manually selecting the enabled OpenAI option labelled `gpt-6.3-astra`.

- `Metrics!A4:E4` defines K052 as a percentage ratio of non-performing loans to loans.
- `Rows!A16:C17` contains 8/100 for Bank A and 16/400 for Bank B. The pooled ratio is 24/500 or 4.8%. The values in column C are JSON records.
- `Tests!A5:D5` gives the expected sector figure of 4.8. The downloaded workbook SHA-256 was `7ea12d18ee8688b7f2f3829df0c2b35c95395fda3753ce97db2b3540f6a67125`.
- Both source files became ready after an initial queued state. The generated deck appeared as a third indexed file with two file references and two chat excerpts. Check context displayed 87 ms and 84 ms with zero partial, skipped or unavailable files. These two retrieval readings are separate from full answer latency.
- Chat showed 6.0 seconds and 19,818 tokens for the initial acknowledgement. The cross-chat answer displayed 21.6 seconds, including 19.0 seconds LLM and 2.4 seconds RAG, and 195,973 tokens. The deck displayed 21,109 tokens. These are UI counters. Billing and per-call usage were not independently verified.

## Priority fixes and retest

1. **Restore embedded questions.** The [preview iframe](../src/app/%28workspace%29/projects/page.tsx) uses `allow-scripts` only. The [dashboard](../public/solution-dashboard.js) relies on form submission. The [standalone test](../scripts/test-solution-dashboard.cjs) uses page-level content. The sandbox is the leading explanation. Handle click and Enter without native form submission and keep the existing sandbox. Verify the same 36 questions inside the production-equivalent iframe, including ranking, unsupported data and follow-up scope.
2. **Fix new chat startup.** Both chats started on an unavailable route with Send disabled. The [creation path](../src/app/api/projects/route.ts) inserts the thread without a selected model. Check initialization against the enabled organization routes. Require two successive linked chats to send without intervention. Give them distinct titles after the first message.
3. **Investigate usage.** Trace per-call input, cached input, output and tool payload sizes for the same request. Check repeated workbook reads, large JSON cells and duplicate context before attributing the token count to any one cause. Preserve exact cell citations in the retest.
4. **Verify managed delivery access.** Inspect the [Dev feature checks](../src/lib/dev/service.ts) for the intended workspace. Test a new private Site, browser validation, revised workbook, retained manual edit and refreshed deck under an authorized configuration.
5. **Increase data and slide quality.** In the Q3 sector catalogue, 22 of 129 definitions showed values and 107 showed “Awaiting inputs”. Show coverage before presenting the dashboard. The generated slides were legible and consistent, though the opening page was sparse and the final table sat close to its explanatory text. The first speaker note included an internal chat identifier. Review source notes before external distribution.

The test did not cover scanned PDFs, Word uploads, cross-account isolation, live model billing, PowerPoint desktop rendering or a controlled visual comparison with a matched ChatGPT deck. The private QA project, its two conversations and generated artifacts remain available for review.
