# CBOB Compass Pilot production rebuild

17 December 2026 · Default workspace · Fictional bank data

The [existing Pilot](https://ai.abhirup.app/sites?edit=site-ee83d0c17f2fdb7f) now serves a new private preview. No public release was approved or deployed.

| Item | Evidence |
|---|---|
| Site ID | `4a14103f-c45c-49ff-aa5d-19ff78031428` |
| Previous draft | `b9c472b9-adb4-40e3-b87f-66981aff592e` |
| Rebuilt draft | `72bcd557-b8b1-4d58-926b-9473661dae80` |
| Source | [CBOB Compass Design 1](https://ai.abhirup.app/projects?id=9796dfe3-17e7-4af0-a8e1-875da08da585), Design.xlsx v1 |
| Verified workbook SHA-256 | `7ea12d18ee8688b7f2f3829df0c2b35c95395fda3753ce97db2b3540f6a67125` |
| Prior front-end export SHA-256 | `695c3f1f6686c842e3a66763d522bc7686814e25aba17aef2e8f92dad65cff4c` |

Production reported that Dev file changes were disabled. The Sites owner editor allowed a private build. I exported the previous front end, checked its manifest for login and collections, and used **Build isolated preview** with the approved production dashboard as the new index page. I excluded the additional iframe-only script. The new preview retains the Site ID and subdomain. It uses the project dashboard layout in place of the original custom layout. No workspace settings changed. This build does not establish automatic project refresh.

## Browser results

The Sites server browser check reported **passed** on the new revision. I separately ran all 39 [acceptance questions](../src/lib/projects/acceptance.ts) in the signed hosted preview, alternating the Ask button and Enter. All 39 answers contained the expected values. These results were observed directly in the browser, separate from the managed project test report.

All 13 views opened with the expected heading. The catalogue showed 129 measures and filtered to one K052 row with the pooled ratio formula. The Overview page and Ask controls fit at 360, 768, 1280 and 1440 pixels with no horizontal page overflow.

## Follow-up context

The [prior hosted revision](compass-production-retest-2026-12-17.md) returned only the sector value for a ranking and could not answer the next two questions. The new revision passed this sequence without manually changing the filters.

| Turn | Observed answer |
|---|---|
| Which bank has the highest NPL ratio? | Q3 2026, Bank A 8%, Bank B 4%, sector 4.8% |
| Compare banks | Retained NPL and Q3, with the same ranking and sector value |
| What about Bank B in Q2 2026? | K052, 3.875%, evidence FR-B-Q22026-v1 |
| And Bank A? | Retained NPL and Q2, 7.5% |
| Compare banks | Retained NPL and Q2, pooled sector 4.6% |
| What about capital adequacy for Bank B? | Switched to K021, retained Q2, 32.6667% |
| And in Q1 2026? | Retained Bank B and K021, 33.6667% |
| What about Bank A? | Retained Q1 and K021, 18% |
| Compare banks | Retained Q1 and K021, sector 29.75% |

The downloaded workbook confirms the NPL inputs in Rows 14–17. The Q2 pooled value is (7.5 + 15.5) / (100 + 400), or 4.6%. Q3 is (8 + 16) / (100 + 400), or 4.8%. A separate 20% capital loss question after the Bank B Q2 NPL turn retained Q2 and returned 23.12% sector capital and B$2.92m shortfall.

## Additional cases outside the 39 checks

- After Bank B's Q3 NPL result, “And Q2?” silently repeated Q3 at 4%. “What about Bank B in Q2 2026?” correctly returned 3.875%. Use a full quarter and year for now.
- “What about the previous quarter?” returned the correct Q2-to-Q3 comparison, but “Which was higher?” returned an unsupported-question message.

These tests cover in-session follow-ups within the hosted calculation engine. Persistence across reloads and open-ended language understanding were not established. To reopen the interactive Site after the temporary preview expires, use **Create private preview link** in the Pilot editor and **Open isolated preview**.
