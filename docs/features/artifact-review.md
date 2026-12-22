# Generated file review

In Admin → Settings → Artifact Review, choose the global fallback or an eligible reviewer for each format. The server checks administrator permissions and model eligibility. Settings are application-wide. At runtime the catalog uses the request's organization, credentials and route health. Automatic selection prefers the configured fallback when it differs from the author, then a priced eligible alternative. A named reviewer stays fixed unless backup is explicitly allowed. The PowerPoint selector initially inherits Presentation Generator settings. Its tool switches still apply.

AI review, cross-file comparison and corrections start enabled. Related files can be sent to a different approved model than the author. Disable cross-file comparison to omit their excerpts. The model receives the user brief, relevant source material, rendered pages where available, and bounded related-file summaries. Artifacts are treated as evidence. Review responses are strictly parsed and cannot execute tools. No separate copy of inputs is stored by the shared history feature. Existing output retention and the separate opt-in presentation failure capture continue to apply.

## Delivery

Chat generation tools review candidates before registering output. The reviewer has up to two corrections and one replacement reviewer for availability or context failures within global retry settings. PowerPoint keeps its own one-rebuild limit. Image regeneration is capped at one per image and can incur additional costs. Revisions need a fresh pass. Unverified revisions keep the original candidate as a draft. A successful tool response means a file was created. Check the review status and matching digest for approval. Disabling AI review leaves the new file types unverified. PowerPoint retains its existing technical release policy when optional review is off.

| Type | Inspection and allowed changes |
|---|---|
| Excel | Validate the package, calculate arithmetic, references, ranges, SUM, COUNT, MIN, MAX, AVERAGE, PRODUCT, ABS and ROUND, then inspect every print page. Keep native formulas and cached values. Repair narrowly identified totals, interior formula gaps and column widths. Unsupported or ambiguous calculations require review. |
| Word and PDF | Check rendered pages against source, headings, tables, margins and content. Use repeating headers, measured PDF rows and limited source corrections. |
| Markdown | Check actual text, heading, links and fences. Allow constrained spelling and formatting edits. |
| HTML | Inspect offline desktop and mobile screenshots, internal links, images and overflow. External links are not fetched. Script-dependent content that cannot be verified remains a draft. Converted files preserve the supplied content. |
| Images | Decode pixels, compare dimensions, aspect ratio, requested text, prompt and composition. Regenerate with a targeted correction and review the new image. |
| Mermaid | Render locally, check node overlap, flowchart connectors, labels and semantics. Allow direction changes. |
| Interactive charts | Review categories, series and the proposed visualization specification before client rendering. Only enabled chart types may replace the original. |
| PowerPoint | Use the [existing presentation workflow](../presentation-workflow.md) with shared model selection and related-file context. |

The shared review stage has a two-minute deadline and requires coverage of every supplied page, up to 50 pages, five image batches per pass and 160,000 characters of review data. Cancellation bounds the wait. In-flight provider work may continue. Word and Excel need the configured LibreOffice preview service. Chromium and the bundled Mermaid script support offline browser rendering. Missing services or incomplete review cannot approve a file.

## Related files

Within a request, generation is serialized through registration. Only successful reviewed outputs contribute facts. A reviewer compares the next file with prior excerpts and labelled scalar values. Matching labels with incompatible figures force a draft even after a clean AI response. The reviewer may request synchronization of one uniquely labelled scalar with a verified two-column workbook formula result. The application supplies the value, protects explicit request data and rechecks the rebuilt document. It never replaces numbers globally. Order matters. When producing multiple related files, generate the workbook first. Previous downloads, other conversations, uploads and past project revisions are not rewritten. Unrelated scenarios and source accuracy require human judgment.

## Verification and operations

Review history shows the last 100 summaries for the current organization when Redis is configured. The list expires after seven days of inactivity. Model identifiers, review tokens, duration, correction counts and a cost ceiling at catalog rates are operational estimates. Generation, image charges and unreported usage are excluded. Validate live costs against provider billing.

Run each suite in `src/lib/artifact-review/*.test.ts` with Node and tsx. Before release exercise a workbook, two companion reports and a conflicting summary in a fresh chat. Verify the final downloaded bytes, cached formulas, rendered pages, reviewer override and outstanding draft. Repeat with reviewer unavailability, aborted conversion and two organizations. Measure first export, corrections within one request, drafts, latency and spend separately for each serving model.
