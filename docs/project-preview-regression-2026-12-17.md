# Project chat and interactive preview regression

17 December 2026 · Local checkout based on `ec972ca0` · Synthetic data

The [production review](project-production-browser-review-2026-12-17.md) is the baseline. The new results come from local Chromium, a disposable PostgreSQL instance and offline tests. No production settings, model assignments, workbooks or published Sites changed.

## What changed for users

| Workflow | Production baseline | Local retest |
|---|---|---|
| Embedded form bots | Ask and Enter both left the answer blank. The same symptom was reproduced locally in an unmodified sandbox. | The shared preview dispatches local submit events. All 36 Compass questions passed plus a follow-up that retained Q2. The dispatch dashboard and an independent form bot also answered. |
| CBOB comparison | General chat returned the correct calculation. Embedded ranking and comparisons failed. | Embedded ranking returned Bank A 8%, Bank B 4%, sector 4.8%. Peer comparison, Bank B in Q2, missing-input cases and stress checks passed. |
| New project chats | Two chats needed manual model selection. Their labels stayed identical. | The React selector enabled Send on Auto in both chats with no active default. A valid default and a named choice were respected. Strict-source mode required a compatible named selection. An empty catalogue and a retired override blocked Send. PostgreSQL verified first-message naming preserved the project prefix and could not overwrite a renamed chat. |
| Project context | Chat recovered a prior decision and cited the right workbook. | Source projection returned the same numerator and denominator for each bank. Database tests withheld that projection without Dev access and after replacement. Range references were recorded without copying the cell values into the source manifest. |
| Managed drafts | The production workspace did not expose draft creation. | A local private draft was rebuilt with its manual edit intact. Unverified deck generation stayed blocked. Production permissions remain unchanged. |

The [shared preview](../src/lib/site-hosting/interactive-preview.ts) runs in Projects, Sites prototypes and HTML artifacts. It keeps the opaque origin and native submission restrictions. The independent form test checked required fields, multiline entry, a non-submit button and zero outbound requests. Existing local JavaScript must handle the submit event. This change does not provision a live AI endpoint or enable forms to post across the sandbox.

## Token comparison

The [benchmark](../src/lib/projects/grounding.test.ts) uses `o200k_base` on serialized JSON and a single-period workbook question. The three measurements have different scopes and cannot be added together.

| Payload | Before | After |
|---|---:|---:|
| Static autonomous tool definitions plus clarification, assuming all eligible tools enabled | 29 tools, 17,694 tokens | 6 tools, 1,923 tokens |
| Three K052 worksheet reads, including all original cell values and addresses | 388 tokens | 366 tokens |
| Selected K052 evidence in the initial context | No projection | 142 tokens for the facts, excluding the document ID and wrapper |

The 89% reduction applies to tool definitions in this fixture. A live category may enable fewer tools or include custom definitions. The projection spends a small amount up front so the assistant can answer without repeated reads. It requires an authorized, current imported template and a matching metric and period. The original reader remains available for other spreadsheets and missing or disputed inputs. Tool selection stays broad for generation, forced routing and browser tasks.

## Reproduction and release checks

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
