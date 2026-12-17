# Compass production retest

17 December 2026 · Default workspace · Fictional data

**The embedded Compass preview passed 36 of 36 standard questions.** A separate conversational sequence exposed a metric switch. The older hosted pilot still missed all three original questions.

## Production browser results

In the [private project](https://ai.abhirup.app/projects?id=9796dfe3-17e7-4af0-a8e1-875da08da585), open **Preview design** under **CBOB Compass · Design 1**. The indexed source was the same Design.xlsx v1 as in the [previous production review](project-production-browser-review-2026-12-17.md), with SHA-256 beginning `7ea12d18ee`. The browser did not expose a server commit ID. The local release reference was `0e3316ed`.

| Question | Embedded preview after deployment | [Older private Site](https://ai.abhirup.app/sites?edit=site-ee83d0c17f2fdb7f) |
|---|---|---|
| Which bank has the highest NPL ratio? | Bank A 8%, Bank B 4%, pooled sector 4.8%. Both return references appeared. | Only the sector ratio of 4.8% and its definition. |
| Compare banks | Both banks appeared. In the standard capital sequence, Bank B 31.6667%, Bank A 15%, sector 27.5%. | Data unavailable. |
| What about Bank B in Q2 2026? | After capital adequacy the answer was 32.6667%. After an explicit NPL comparison it was 3.875%, K052, FR-B-Q22026-v1. | Data unavailable. |

All three previously gave blank output in the embedded preview. The full run alternated Ask and Enter across the 16 questions, 16 variants and four bank-filter checks from [the acceptance suite](../src/lib/projects/acceptance.ts). Scope was set for each question and the displayed answer was checked against the expected values. A separate 20% capital stress follow-up retained Q2 and gave 23.12% sector capital and a B$2.92m shortfall. The liquidity coverage question identified the missing inputs.

The older pilot was reopened via a fresh private preview link for revision `b9c472b9-adb4-40e3-b87f-66981aff592e`. It still uses a separate deterministic simulation. The project offered **Link Site** and **Preview design**. Managed private draft creation was unavailable. Linking by itself does not regenerate the Site. No existing Site was edited, approved or published. No administrative settings changed.

## Chat, workbook and usage

Both new chats started on Auto and selected DeepSeek Flash without intervention. Each took a distinct title from its first message and kept that title after reopening the project. The [first chat](https://ai.abhirup.app/chat?thread=d58d1cbc-a06d-49f2-9473-e9fe27f2610c) recorded a retest-only decision. The [second chat](https://ai.abhirup.app/chat?thread=b1af6dd8-39b4-4264-8c28-980db01bb037) recalled MANGROVE-862 and 19.75% without either value in its prompt, kept the earlier decision separate, and cited Metrics!A4:E4, Rows!A16:D17 and Tests!A5:D5. The inputs were 8/100 and 16/400. Pooling them gives 24/500 or 4.8%.

| UI reading | Previous manual OpenAI selection | Current Auto selection |
|---|---:|---:|
| Decision acknowledgement | 19,818 tokens, 6.0 s | 27,496 tokens, 8.2 s |
| Cross-chat workbook answer | 195,973 tokens, 21.6 s | 28,316 tokens, 6.4 s |
| Combined | 215,791 tokens, 27.6 s | 55,812 tokens, 14.6 s |

The workbook answer used 85.6% fewer displayed tokens and finished 70.4% faster. Its model time was 3.9 s and retrieval was 2.2 s. The short acknowledgement used 38.7% more tokens. The combined token count fell 74.1%. These are single browser observations. The model, project history and prompt wording differed. This test cannot attribute the difference to one change or establish provider billing. The counters apply to project Chat. Embedded Compass computes from the supplied records.

## Additional follow-up fix awaiting deployment

Twice in production, an NPL ranking followed by “Compare banks” silently changed the metric to capital adequacy. The standard sequence asked for capital immediately beforehand and therefore passed. Until the update is released, ask “Compare banks on NPL ratio in Q3 2026” before asking about Bank B in Q2.

The [shared engine](../public/solution-engine.js) now reuses the preceding metric for peer comparisons while giving explicit metric requests priority. A two-metric dispatch test reproduced the previous error before the fix. All 80 focused tests passed afterward. Local Chromium passed the new uninterrupted NPL sequence, 36 standard embedded questions, dispatch, an independent form bot and the model-selector checks. The standalone suite passed 13 CBOB views and five dispatch views at four widths. Recheck the extra sequence in production after the engine update. Existing static Site revisions require a separate rebuild.
