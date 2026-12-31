# AI Assistant | Architecture exports and image APIs

**Codex implementation plan · Revision 2 · 30 December 2026 · Planning only**

Repository [abhirupbanerjee/ai-assistant](https://github.com/abhirupbanerjee/ai-assistant) · [Reviewed source at 65717de](https://github.com/abhirupbanerjee/ai-assistant/commit/65717de7b3c24f2716fdce67310c19fbfc8b64f2)

## Objective for Codex

Make the latest explicit output request control delivery. Preserve repository research and access restrictions. Produce each requested image separately, keep PowerPoint editable when selected, and report missing or unverified results accurately. Reconcile the image service catalog with the providers the application actually calls.

This handoff contains no patch. Start by checking the current branch, applicable project instructions and changes since the reviewed revision. The deployed build was not independently identified. Keep live configuration, historical chats and credentials intact. Use the public fixture below for automated tests. Keep private conversations, credentials, screenshots and request identifiers out of version control.

## Reproduce the incident

Start with a Git AI assistant conversation that already contains a solution overview, repository facts and a previous diagram or slide request. Send exactly this follow-up without a slash command.

> Let's prepare simpler images for data, technical, deployment, application architectures. One consolidated and rest individual architecture images

The expected set contains one consolidated overview and four separate views covering data, technical, deployment and application architecture. It applies to this fixture only.

| Observation | Interpretation for engineering |
| --- | --- |
| The original turn called `pptx_gen`. Its first rejection concerned the type of `slides`. The attempted correction failed on slide 5 because a decision had only one outgoing edge. | Investigate routing and input validation separately. The original raw payload was unavailable. A serialized array is one possible cause, still unconfirmed. |
| The original chat switched from Gemini 4 Argon to Claude Haiku 5.5. On reinspection Argon was already retired and Carbon active. Carbon completed a short reply and an image-tool turn, both under Carbon. | Keep text model selection, image generation and artifact review as three independently observable steps. |
| The replay on Astra 6.3 Deep produced five separate 2,048 × 1,143 images without a deck. The first, second and fourth passed. The technical and application drafts included unsupported dashboard content. | The output format improved. Generic infographic enhancement can still inject extra charts, statistics and sources. |
| Regenerating only those two views with illustration style passed both Sonnet checks. Manual inspection found “SQLite or PostgreSQL” in the technical drawing. | Automated review missed a cross-view contradiction. The [README](https://github.com/abhirupbanerjee/ai-assistant/blob/65717de7b3c24f2716fdce67310c19fbfc8b64f2/README.md) requires PostgreSQL for the application. Verify and distinguish hosted-site SQLite stores. |
| A separate `/slide` test on Sol 6.2 initially had a detached node. Its correction produced five slides, all approved and visible in preview. | The live control shows recovery can work. It does not establish the original schema defect is fixed. Inspect native shapes and connectors in a generated test file. |

### Browser baseline already applied or verified

- The Git AI assistant category now prioritizes the latest format, source checks and a separate illustration per architecture view. The unconditional ASCII instruction was removed. The limited category prompt had 741 characters available.
- The image reviewer is Claude Sonnet 5.6. Reviewer fallback remains available. The stored image maximum was raised from 1,024 to 2,048 pixels. The aspect ratio was changed from 9:16 to 16:9. PNG, 2K, Auto style and 400-pixel thumbnails remain selected.
- Both the speed and text-heavy image selectors showed Nano Banana Pro. Imagen 4 was disabled. The five updated hints are `/image`, `/infographic`, `/slide`, `/diagram` and `/c4`. The Mermaid architecture template retains its syntax guidance and adds density and labeling advice.
- Keep existing aliases, shared model defaults and review limits. No keyword rule should force generation before source checks. Keep failed-deck payload capture off. Verify any new guidance against the current UI before modifying it.

## Implementation sequence

### P0 · 1. Decide the deliverable once per turn

**Inspect** `src/lib/pptxgen/architecture.ts`, `turn.ts` and `author-model.ts` in that directory, `src/lib/chat-tool-selection.ts`, `src/lib/openai.ts` and `src/app/api/chat/stream/route.ts`.

1. Resolve explicit commands and the latest user message before selecting a presentation author, export retry, tool set or token budget. Parse the whole request before splitting lists at commas. Carry forward facts from earlier messages. Drop a superseded output preference.
2. Distinguish standalone images, native slides, interactive Mermaid/C4, review-only requests, images supplied as input, alternative formats and multiple requested outputs. A deck containing an image stays a deck. A request for both PNG and PPTX requires two receipts. Preserve the established default for genuinely unspecified architecture work.
3. On an unambiguous standalone image turn, retain authorized repository, retrieval and clarification tools. Suppress competing final exports at selection and execution. Never restore a tool excluded by policy, category, user preferences or model capability. If image generation is unavailable, report that and ask before substituting a different format.
4. Preserve the decision through provider fallback, summarization, resume and correction. An explicit format change must supersede a pending failed-deck retry. Preserve explicit edits to selected presentations.

### P0 · 2. Track requested views through delivery

**Inspect** `src/lib/artifact-review/batch.ts`, `src/lib/artifact-review/media.ts`, `src/lib/tools/image-gen.ts`, `src/types/image-gen.ts` and the terminal tool loop in `src/lib/openai.ts`.

- Extract named outputs separately from the components within each drawing. Support one view, arbitrary named sets, a consolidated view plus details, and explicit counts. Ask about material ambiguity. Do not hardcode five views or infer extra billable outputs from subject nouns.
- Give every requested view a stable key. Build one source-backed inventory of exact labels, versions, boundaries, directed relationships and optional services. Include which source supports each fact. Reuse it for drawing and review.
- Reserve each view before dispatch. Preserve the existing total, per-tool and concurrency limits. Match persisted receipts by view, document ID, download URL and content digest. A duplicate, text placeholder, missing file or failed review cannot satisfy a second verified view. Keep drafts available with a visible warning.
- Allow one bounded continuation for missing, unattempted views. Reconcile uncertain writes with storage before any retry. Never regenerate an accepted view. Use the existing review correction budget for invalid drafts. Show a final per-view status and download link. Test both streamed output and the reopened thread.

### P0 · 3. Ground images and remove false success

**Inspect** `src/lib/image-gen/provider-factory.ts`, `src/lib/image-gen/providers/gemini-imagen.ts`, `src/lib/image-gen/image-processor.ts`, `src/lib/pptxgen/pptx-builder.ts` and `src/lib/agent-bot/output-generator.ts`.

- Add architecture-specific prompt handling ahead of generic infographic and chart enhancement. Keep workplace safeguards. Use only supported labels and arrows. Avoid required KPIs, made-up quantities, extra panels, false citations or decorative dashboards. Preserve genuine metrics when the user requested them and evidence exists.
- Verify the rendered text, arrow direction and dependency boundaries against the shared inventory. Check across views before approving the set. For this fixture, PostgreSQL is the core application store. Hosted-site SQLite belongs only within its verified scope. A model approval alone must not resolve a contradictory label.
- Apply explicit size and aspect ratio first, then configured defaults. Send the supported native image configuration and report the returned and saved dimensions. Verify the file signature, MIME type, download and thumbnail. If no provider returns valid image bytes, return an actionable failure. Do not save ASCII as a successful PNG. Preserve reading of historical artifacts.
- Cover standalone, embedded-slide and agent-generated images. A provider error must not generate a misleading success receipt in any path.

### P0 · 3a. Review generated images with the global fallback model

Use the same reviewer selection service as PowerPoint. Keep the image reviewer independently configurable under **Admin → Settings → Artifacts → Artifact Review → Images**. Leave existing saved choices intact. The global fallback is a vision reviewer for the generated file. Selecting it does not change the chat model, the image generator or the PowerPoint reviewer.

| Images setting or event | Required behavior |
| --- | --- |
| Global fallback (default for an unset image reviewer) | Resolve the current global model at review time. Check vision capability, health, credentials and organization permissions. Follow the existing automatic selection policy if no eligible global model is configured. |
| Named image reviewer | Use that reviewer first. Preserve existing pins, including the reported Sonnet setting. |
| Named reviewer unavailable or retryable review failure | When backup and retry policy allow, prefer the eligible global fallback for the same image. A backup with recent visual review history must not displace an eligible global choice for images. Exclude failed models and the generator. Limit the switch to one and retain the existing eligibility rules for any automatic alternative. |
| No permitted reviewer completes the check | Keep the output visibly marked as an unverified draft with a reason. Never claim approval. A provider placeholder is a generation failure. |
| Reviewer finds a material defect | Keep the finding. Correct only the affected view within the existing image retry budget and review the corrected pixels again. Cosmetic preferences do not trigger regeneration. |

Review the actual rendered image against its own brief and the shared source inventory. Include standalone chat images, agent-generated images, slide images and generated diagram replacements. Keep the final PowerPoint review independent. Reuse a review only for the same bytes, brief and scope. Switching reviewers must never generate another image or consume a regeneration attempt.

Record the requested reviewer, resolved reviewer, switch reason, image digest, result, corrections and usage in the existing review records. Show the reviewer and switch in Recent reviews. Keep prompts, image bytes and credentials out of logs.

**Implementation points.** Reuse `src/lib/artifact-review/{agent,media,settings}.ts`, `src/lib/pptxgen/reviewer-model.ts` and `src/components/admin/settings/ArtifactReviewSettings.tsx`. Standalone images and ordinary slide images already call `reviewImage`. Check the direct buffer calls in `src/lib/agent-bot/output-generator.ts` and `src/lib/tools/pptx-gen.ts` for equivalent coverage. Preserve cancellation, category restrictions and the PowerPoint image budget.

### P0 · 4. Repair PowerPoint inputs before spending the correction attempt

**Inspect** `src/lib/tools/pptx-gen.ts`, `src/lib/pptxgen/turn.ts`, `src/lib/pptxgen/planning.ts` and `src/lib/llm/providers/gemini-schema.ts`.

1. Preserve the payload size guard before conversion. Accept the normal array of slide objects. For a bounded string containing a single JSON array of objects, decode once and run the same schema, slide, graph and policy validators. Reject malformed, double-encoded, empty and mixed arrays. Preserve the dedicated Gemini `slidesJson` wire contract and its per-slide decoding.
2. Use the same normalized representation for first validation and targeted repair. Report field path, expected type, actual type and affected slide without logging payloads. Preserve unaffected slides, figures, notes, identifiers and evidence.
3. Use component nodes for services and tasks for linear actions. Decisions require two or more distinct labeled outcomes. Connect all required nodes. Do not invent edges or business branches to satisfy validation. Preserve the existing correction limit, review and recheck.

### P1 · 5. Bring provider settings, discovery and pricing into agreement

**Inspect** `src/components/admin/ImageGenConfig.tsx`, `src/lib/provider-registry.ts`, `src/lib/tools/dependencies.ts`, `src/lib/health-evaluator.ts`, `src/lib/services/model-discovery.ts`, `src/lib/db/{kysely,tool-config,utils}.ts`, `src/components/chat/{WelcomeScreen,ImageDisplay}.tsx` and the image adapter files in step 3.

**Gemini.** The reviewed generation path calls Google. Its two browser choices use preview IDs. Google lists both previews as retired on 25 June 2026, but live ABAI receipts still showed `gemini-3-pro-image-preview` on successful images. This proves the recorded label and the output, not the upstream model version or the cause of the original PPTX call.

- Resolve old Flash and Pro preview settings to supported same-family IDs at read time. Preserve original stored values for rollback. Offer Nano Banana 3 as an explicit pilot. Check project access before enabling or changing a default. Keep Imagen 4 out of new configurations. Google retired its Fast, Standard and Ultra generation models on 17 August 2026.
- Verify the selected model and method in the model listing. A generic text model supporting `generateContent` cannot prove image access. Distinguish a listing check from a separately authorized real image test. Record requested model, resolved model, provider-reported version when available, returned usage, effective style and reviewer switch. Never log keys, image bytes or full prompts.
- Keep Argon retired on fresh installations, migrations and discovery refresh. Google began routing existing Argon projects to Carbon on 15 December 2026. New projects cannot call Argon. Check saved pins, fallback and reviewer assignments. Carbon is a chat model. Its standard price is $4 input and $20 output per million tokens, including thinking on output. Confirm the account tier before filling blank catalog prices.

**OpenAI.** The reviewed application advertises DALL·E in places, but has no working OpenAI image adapter in the inspected generation path. Selecting Astra or Sol for chat does not activate GPT Image. Correct stale labels and readiness checks immediately. Keep OpenAI image generation as a separate, optional feature behind a disabled organization-level switch.

- For a future pilot, evaluate `gpt-image-2.6-flare` for iteration and `gpt-image-2.6-sunburst` for detailed editing. Use the Images API for direct generation and edits. Use the Responses image tool only if multi-turn generation is required. Keep the chat model and image tool model distinct. Verify access, supported output types and sizes, quality, and complexity. Consider SVG separately for editable graphics. Account for reference-image and authoring costs.
- Resolve credentials in the existing organization or user scope. Require explicit permitted routing before any provider change. Never silently transfer repository-derived prompts to a second provider. Preserve the same review, storage, cancellation, quota and error behavior. Test provider-specific timeouts, invalid models, rate limits and moderation refusals.
- DALL·E 2 and 3 retired on 12 May 2026. GPT Image 1 retired on 23 October 2026. GPT Image 1.5, 1 Mini and ChatGPT Image Latest retired on 1 December 2026. GPT Image 2 is scheduled to retire on 10 February 2027. Retain historical display metadata.

## Cost comparison for architecture images

**Standard USD image output only, checked 30 December 2026.** Treat the table as a planning estimate. Add prompt and reference inputs, reasoning, chat model usage, review, corrections, retries and storage separately. Actual billing requires the provider usage records and applicable account rates. The ABAI review dashboard estimates reviewer costs only.

| Google model | 1K | 2K | 4K | Five 2K images |
| --- | ---: | ---: | ---: | ---: |
| Nano Banana Pro · `gemini-3-pro-image` | $0.134 | $0.134 | $0.240 | $0.670 |
| Nano Banana 2 · `gemini-3.1-flash-image` | $0.067 | $0.101 | $0.151 | $0.505 |
| Nano Banana 2.1 · `gemini-nano-banana-2.1` | $0.0336 | $0.0504 | $0.113 | $0.252 |
| Nano Banana 3 · `gemini-nano-banana-3` | $0.0336 | $0.0504 | $0.113 | $0.252 |

Nano Banana 2 supports 512 px for $0.045. Nano Banana 3 also offers 8K for $0.3402. Keep unsupported sizes disabled. Nano Banana 2 Lite is limited to 1K at $0.0336. The legacy 2.5 Flash Image rate is $0.039 for up to 1,024 × 1,024, with retirement scheduled for 15 March 2027.

At the Google 2K 16:9 setting, Pro can return 2,752 × 1,536 pixels. A 2,048-pixel storage cap yields about 2,048 × 1,143. Resizing after generation does not reduce the provider charge. Show both dimensions in admin diagnostics.

| OpenAI GPT Image 2.6 Sunburst or Flare at 2,048 × 1,152 | Output tokens | One image | Five images |
| --- | ---: | ---: | ---: |
| Low | 660 | $0.01980 | $0.09900 |
| Medium | 1,212 | $0.03636 | $0.18180 |
| High | 1,413 | $0.04239 | $0.21195 |
| Extra high | 2,511 | $0.07533 | $0.37665 |
| Max | 5,650 | $0.16950 | $0.84750 |

These are results from the official interactive calculator, not a live OpenAI generation test. Standard prices per million tokens are $5 for text input, $1.25 for cached text input, $8 for image input, $2 for cached image input and $30 for image output. Verify caching eligibility. Do not assume equal visual fidelity across providers or quality levels.

**Pilot recommendation.** Compare the current Pro family with Nano Banana 3 on the same five verified briefs first. At published rates, five base outputs would cost about $0.418 less, a 62% reduction. Compare actual cost per accepted view, including unsuccessful attempts, with label accuracy, correct connections, time to completion and reviewer findings. Keep the working route until the candidate passes.

## Acceptance tests and rollout

| Test | Required result |
| --- | --- |
| Exact follow-up, including after summary or failed PPTX | Five distinct downloadable images, correct view titles, no deck, diagram-source or ASCII substitution. Show any draft or missing result. |
| Research before generation | Retain authorized repository reads. Do not force an image call before required facts are known. |
| Partial set, duplicate, interrupted save, reload | Do not double-bill an accepted view. Finish only confirmed missing work within limits. Reopening preserves links and status. |
| Negative and mixed requests | Review an existing image without generation. Honor explicit Mermaid, C4, embedded images, exclusions, alternate formats and a request for both images and a deck. |
| Provider or reviewer unavailable | Clear reason, no placeholder success, no unauthorized provider switch. A chat fallback and a reviewer fallback have separate audit records. |
| Global image reviewer | Save Global fallback, reload, change the global model in a test organization and verify the next image reaches that eligible model with the actual pixels. Existing PowerPoint settings stay unchanged. |
| Named reviewer and backup | Test healthy, unavailable, rate-limited and backup-disabled cases. Confirm the eligible global model takes precedence over another recently successful reviewer when switching is allowed. Verify one generation, the same image digest and the recorded switch. |
| Image review coverage | Exercise chat, agent output, slide media and diagram replacement. Verify failed review stays visible, a material correction gets rechecked and an accepted sibling is never regenerated. |
| Exact labels and relationships | Browser → API → Database has exactly those labels and direction. No fabricated facts. Reject contradictory storage roles across the five views. |
| Five editable slides | Exercise normal, encoded and invalid inputs plus detached nodes and single-branch decisions. Verify the saved PPTX opens, has five pages, native shapes and connectors, intact notes and a review receipt. |
| Price and migration checks | Test old settings, fresh defaults, selected model listing, supported resolutions, reviewer and retry charges, and uncertain usage. An unknown rate must remain unknown. |

Start with offline fixtures, adapter mocks and the existing tool-loop tests. Check repository scripts for current type checks, unit tests and production build. Use a staging organization for explicitly authorized paid tests. Roll out routing, PowerPoint repair and provider changes separately. Preserve unrelated settings and include a reversible migration. Roll back one change group if it causes format drift, duplicate billing, lost access or lower factual accuracy. Never restore a retired model as a working fallback.

**Evidence to return after implementation** — changed paths, checks actually run, before-and-after tool traces with sensitive content removed, per-view file IDs and dimensions, reviewer decisions, cost breakdown, unresolved failures and deployment status.

## Primary references

- [Google image generation and dimensions](https://aistudio.google.com/docs/image-generation) · [Google pricing](https://aistudio.google.com/docs/pricing) · [Model lifecycle](https://aistudio.google.com/docs/deprecations) · [Nano Banana 3 API capabilities](https://aistudio.google.com/docs/models/gemini-nano-banana-3)
- [OpenAI Images API and cost calculator](https://developers.openai.com/api/docs/guides/image-generation#calculating-costs) · [Pricing](https://developers.openai.com/api/docs/pricing) · [Deprecations](https://developers.openai.com/api/docs/deprecations) · [Sunburst](https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst) · [Flare](https://developers.openai.com/api/docs/models/gpt-image-2.6-flare)
