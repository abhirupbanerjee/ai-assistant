# Presentation quality improvement plan

17 December 2026 · Local implementation and validation · Baseline `0e3316ed`

## Local implementation and retest

The six changes are in the working tree. The following tests used the updated code. Deployment and a matched live provider trial remain open.

| Area | Evidence |
|---|---|
| Delivery | The PowerPoint tool rejected an overlong right column on slide 5 before writing. After correction, a PostgreSQL test using temporary tables verified a single saved file byte for byte and recovered its ID after a simulated lost acknowledgement. A duplicate workspace receipt failed validation. Chat allows one corrective tool call for a safe pre-write error. Uncertain writes never trigger that retry. |
| Render critic | The original page now fails for overflow and a line through “Labeled”. The fresh page 5 divider ends at 41.62 pt. The one-line title starts at 64.60 pt and ends at 93.61 pt. The subtitle begins at 118.54 pt. The 25-layout test rendered a clean copy, a copy with a line across each heading and a copy with each heading narrowed to one inch. The critic reported 25 of 25 collisions and 25 of 25 overflows. Clean controls had no layout errors. The synthetic inventory also produced 20 editorial warnings from repeated titles and incomplete source and brief metadata. |
| Evidence | The two series in the chart workbook contain all six values. Three NPS release links appear in the notes. Totals are 2,775,223 and 2,785,295. The 10,072 increase rounds to 0.36%. The 17-run feasibility scenario is illustrative. Checks validate submitted fields and calculations. External truth still requires source review. |
| Story | The original comparison fixture and a second adapted brief each produced 12 pages. In the adapted deck, the overview links to pages 3, 5, 7, 10 and 12. Both process diagrams link back to page 2. The board is asked to authorize quotes and a demand test. Launch funding remains undecided. |
| Native editing | LibreOffice Impress reopened the adapted export with all five edited labels and dates, the two moved steps and all eight attached connectors. The original PPTX contained the embedded workbook. The independent 15-case diagram suite also passed, including three save and reopen exercises. Microsoft PowerPoint and the updated deployed preview were not tested. |
| Routing and cost | The deployed Auto control chose Fireworks GLM-5.3 and reported 335.6 seconds, 130 sources and 966,975 tokens. It returned no verified presentation. The UI count does not establish cost. Its follow-up lost the evidence. Supplying the six values and source links again yielded a fresh outline, edited for this local replay. The automatic ranking experiment remains opt-in with PRESENTATION_AUTO_ROUTING=true. Both chat entry points record selection. Provider logs keep cached input and reasoning separate and leave unsupported counts unknown. |

### Reproduction

With the project Node runtime, tsx, fonts and LibreOffice available, run these from the repository root. Use a disposable PostgreSQL socket for the delivery test. The project rendering test also requires dashboard fixtures in SOLUTION_TEST_DIR.

```sh
node -r tsx/cjs scripts/test-presentation-quality.cjs
PROJECT_TEST_SOCKET=/tmp/cbob-tools/socket node -r tsx/cjs scripts/test-presentation-delivery.cjs
node -r tsx/cjs scripts/test-editable-diagrams.cjs
node -r tsx/cjs scripts/test-project-render.cjs
node -r tsx/cjs scripts/test-chat-model-selection.cjs
```

The focused unit, provider, export and tool-loop run passed 163 tests. The local renderer used an isolated LibreOffice profile. The local provider credential failed authentication, so no claim of an end-to-end model pass or comparative cost improvement is warranted.

## Original investigation and acceptance plan

### What failed on slide 5

The [Yellowstone production export](https://ai.abhirup.app/api/documents/881/download) shows a short green underline cutting through “Labeled” in “Facts Measured, Assumptions Labeled.” The defect appeared in the deployed preview and in a separate LibreOffice render of the downloaded PowerPoint. The original file's SHA-256 digest is `ab001fcf875db5a42674f47452839f8bc37f2338361adad465d3122b162987a3`. The running server revision and first export error were unavailable.

| Evidence | Finding |
|---|---|
| Original slide XML | The 36 pt bold Arial title is centered vertically in a 9 × 0.8 inch box starting 0.30 inches from the top. Wrapping is enabled. The green rectangle starts at 1.05 inches and ends at 1.09 inches, inside the title box, which ends at 1.10 inches. It is drawn after the title. |
| Rendered page 5 | Measured from the page top, “Labeled” occupies approximately 53.8–94.0 pt in the PDF word bounds. The underline occupies 75.6–78.5 pt. Their horizontal ranges also overlap. The preview shows the line through the letters. |
| Local reproduction | Used the original slide 5 XML and relationships in the first slot of an in-memory, one-page critic input with the corresponding PDF page. The current `critique` returned `passed: true`, `verified: 'render'`, no issues and no warnings. This isolates the critic from the live model and delivery path. |
| Fit control | The existing `fit` helper rejected the title at 36 pt for that box using the local Liberation Sans fallback. Its largest passing size in a 28–36 pt sweep was 32 pt. This was a measurement experiment. Re-rendering is required before accepting any new layout. |

Three code paths explain the miss.

1. [Comparison renderer](../src/lib/pptxgen/pptx-builder.ts#L431) hardcodes the title and underline. Comparison slides bypass the [measured layout path](../src/lib/pptxgen/composition.ts#L7).
2. [Export critic](../src/lib/pptxgen/critic.ts#L146) compares an entire shape's text to one PDF fragment. The PDF extractor returned “Facts Measured, Assumptions” and “Labeled” separately. Neither matched. Paragraph presence still passed because all words were visible. The overlap loop compares text with text and misses the filled rectangle.
3. [Reflow eligibility](../src/lib/pptxgen/produce.ts#L52) requires every slide to use the supported renderer or comparison matrix. Both the agenda and comparison in this deck prevent that retry. Fixing detection alone would therefore risk another failed export.

## Implementation order and acceptance criteria

### 1. P0 — Capture export failures and recover safely

Change [presentation tool](../src/lib/tools/pptx-gen.ts), [tool loop](../src/lib/openai.ts#L2490), [document receipt validation](../src/lib/docgen/delivery.ts) and [production coordinator](../src/lib/pptxgen/produce.ts). Preserve a safe failure category, stage, slide, object and suggested correction. Distinguish invalid slide data, insufficient room, render failure, write failure and unverified receipts. Record a request ID and attempt count without logging raw source documents. Keep delivery validation strict.

Allow one bounded correction before persistence for a recoverable slide failure. Reuse the approved data and assets. If the write outcome is uncertain, look up the existing result by request ID before any retry. Never repeat image generation or a document write blindly. Report unresolved issues in the UI and preserve draft status when verification is unavailable.

**Pass when** a repairable error produces exactly one saved file, a malformed or duplicate receipt never claims success, a failed write does not create duplicates, and an unrepairable error names the affected slide and next action. Extend `openai-tool-loop.test.ts` and `production-qa.test.ts`. The previous generic delivery message alone cannot establish why the first export failed.

### 2. P0 — Repair the comparison header and catch visual collisions

Start with a failing regression using the exact Yellowstone heading, subtitle and two columns. In [measurement](../src/lib/pptxgen/measure.ts), [composition](../src/lib/pptxgen/composition.ts) and [builder](../src/lib/pptxgen/pptx-builder.ts), compute the title's wrapped lines with the resolved font, margins and line spacing. Derive the underline, subtitle and body positions from the measured title bottom. Omit the decorative underline when space is tight. Enforce a readable type floor and reflow or split content before clipping.

In [PDF extraction](../src/lib/artifact-preview/validation.ts#L283) and [critic](../src/lib/pptxgen/critic.ts), convert text and shape bounds to the same page coordinates. Match ordered adjacent text fragments to their source shape using text and position. Check the union against all four sides of the available text area. Compare rendered glyph regions with foreground rules, lines and connectors using actual segments, transformed coordinates and stacking order. Exclude intended backgrounds, lane bands and legitimate attachments. Treat ambiguous matches as unverified. Re-render the repaired page, then verify the entire exported deck.

**Pass when** the unmodified failing slide is rejected with the title and underline identified, the repaired title clears the underline by at least 4 pt, and neither the subtitle nor columns overlap. Test one-, two- and three-line titles, a substituted font, repeated labels, dark backgrounds, an underline through text, a line just below text and a connector through a label. No false alarms on intentional fills or the existing diagram fixtures.

### 3. P0 — Validate evidence and decision logic

Extend [slide types](../src/types/pptx-gen.ts), [tool schema](../src/lib/tools/pptx-gen.ts), [editorial review](../src/lib/pptxgen/editorial.ts) and the final report. Record source, period, unit and status for material figures. Distinguish observations, calculations, assumptions and unknowns. Recompute totals, rates and capacity from structured inputs. Flag unsupported causal claims, stale time labels, missing limits and conflicts between decision authority and operating responsibility. Use the model to review meaning and code to verify arithmetic. Never invent missing figures.

**Pass when** the Yellowstone case retains all six official values and the 0.36% increase, identifies the comparison as year over year, and flags the unsupported budget cap and service frequency. In a one-boarding-per-seat scenario, 120 boardings require 10 full 12-seat departures or approximately 17 departures at 60% average occupancy. Require the schedule, definition of a rider and funding limit before recommending unconditional approval. Check conflicting figures, absent sources and an unrelated non-transport case.

### 4. P1 — Review the story after pagination

Update [planner instructions](../src/lib/agent/executor.ts), [editorial review](../src/lib/pptxgen/editorial.ts) and [storyboard](../src/lib/pptxgen/storyboard.ts). For decision briefs, lead with the requested decision and the strongest supporting fact. Put limitations beside the evidence, then options, feasibility, execution, milestones and the final vote. Preserve user-defined order and other presentation types. Use stable slide identifiers and resolve links, overview labels and note references only after pagination. Rerun the story checks on the final outline.

**Pass when** the cover identifies Yellowstone and the decision, the limits of park counts precede operating details, January authorization and October evaluation have distinct owners and criteria, and all references remain correct when 11 planned slides become 12. Check hard slide limits separately from approximate targets.

### 5. P1 — Standardize layouts and improve icons and charts

Extend the shared header from item 2 to agenda, two-column and remaining specialist layouts in stages. Inventory every slide type and migrate only after comparison with its current fixtures. Keep native charts, groups, notes and links. In [icons](../src/lib/pptxgen/icons.ts) and [composition](../src/lib/pptxgen/composition.ts), map concepts to approved icons, detect accidental repeated fallbacks and omit an irrelevant icon. Support readable number formatting, zero-based magnitude bars by default and clearly explained alternative scales.

**Pass when** the deck has consistent headers, margins and page numbering, four distinct concepts no longer produce four fallback bulbs, and all six monthly values remain editable in the workbook. Confirm attached arrows, lane ownership, fork and join topology, editable milestone groups and navigation after save and reopen.

### 6. P1 — Measure model choice and research cost

Instrument both [streaming](../src/app/api/chat/stream/route.ts#L697) and [non-streaming](../src/app/api/chat/route.ts) entry points, [Auto selection](../src/lib/auto-model-selector.ts), [effort mapping](../src/lib/effort.ts), [research](../src/lib/tools/tavily.ts) and [tool-loop accounting](../src/lib/openai.ts). Record model, requested and effective effort, input, cached input, output, reasoning and tool rounds per stage where supported. Reconcile provider usage before treating UI counters as cost. Preserve explicit model choices and organization routing restrictions.

Deduplicate URLs and repeated extracts, keep source references with compact evidence, stop research once required facts reconcile, and reuse evidence on export-only retries. Reserve capacity for generation and review. Compare Auto with supported alternatives on identical briefs under matched budgets. A failed request alone does not establish a model-quality problem.

**Pass when** per-call totals reconcile without double-counting, unsupported counters remain unknown, export-only retries avoid redundant searches, and complex briefs retain primary evidence and editable visuals. Compare first-pass success, manual interventions, median and tail latency, verified cost per successful deck and quality before changing routing defaults.

## Release sequence

1. Capture the failure fixtures and baseline usage before behavior changes. Develop items 1 and 2 together. Roll out detection with repair so a newly detected defect cannot silently disappear into a generic failure.
2. Add item 3 before the final story review in item 4. Expand layout coverage in item 5 after the header regression passes. Enable routing changes in item 6 only after matching quality and cost against the baseline.
3. Run the existing storyboard, diagram, effort, tool-loop and receipt tests plus `scripts/test-editable-diagrams.cjs`, `scripts/test-project-render.cjs` and `scripts/test-chat-model-selection.cjs`. Retain all existing negative controls. Add the exact comparison-title defect and an unrelated long-heading example to automated render tests.
4. In staging, repeat Yellowstone, CBoB, dispatch and a new unseen brief three times each with Auto. Record first-pass and repaired results separately. Inspect exported files, compare the deployed preview, and exercise editing in Impress and PowerPoint desktop or web. Record any untested editor explicitly. A small trial supports a pilot decision only.
5. Block rollout on a false verified status, missing requested branch, duplicate write, broken link, clipped text, unsupported critical figure or loss of editability. Roll back routing or layout changes independently if regressions appear. Retain safe diagnostics and verification requirements.
