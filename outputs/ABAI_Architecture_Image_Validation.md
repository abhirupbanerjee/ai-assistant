# Architecture and image generation validation

Local checkout based on `50196b82` · 31 December 2026 · No deployment or production setting changes

## What changed

- [Turn routing](../src/lib/image-gen/intent.ts), [stream entry](../src/app/api/chat/stream/route.ts) and the [tool loop](../src/lib/openai.ts) distinguish images, slides, embedded illustrations, review, diagram source and mixed output. The loop keeps authorized research available and permits one continuation for missing outputs.
- [Delivery](../src/lib/image-gen/delivery.ts) matches requested views with distinct files and review digests. [Checkpoints](../src/lib/docgen/html/recovery.ts) record an attempted dispatch before generation. A stored result is reconciled by file and digest. An interrupted request without a receipt remains unconfirmed.
- [Reviewer selection](../src/lib/pptxgen/reviewer-model.ts), [inspection](../src/lib/artifact-review/media.ts) and [review records](../src/lib/artifact-review/agent.ts) cover chat images, agent images, slide media and replacement diagrams. Under Admin → Settings → Artifacts → Artifact Review → Image reviewer, Global fallback follows the current eligible vision model. Named reviewers retain priority. Backup requires the existing permission and retry budget. A switch uses the same pixels. A material correction requires a new inspection. PowerPoint retains its own policy.
- [Slide normalization](../src/lib/pptxgen/slide-input.ts) handles a single encoded array under the payload limit. Graph validation and the separate Gemini slide contract remain in force.
- [Model catalog](../src/lib/image-gen/catalog.ts), [Gemini adapter](../src/lib/image-gen/providers/gemini-imagen.ts), [storage](../src/lib/image-gen/provider-factory.ts) and [admin settings](../src/components/admin/ImageGenConfig.tsx) align available models, native sizing, listing checks and output estimates. The [OpenAI adapter](../src/lib/image-gen/providers/openai.ts) uses the Images API. [Organization settings](../src/lib/image-gen/settings.ts) keep provider selection separate from the chat model and image reviewer.

## Provider configuration

Under Admin → Tools → Image Generation, choose the provider and save. The tool enable switch is shared. Each organization's saved image settings override its inherited configuration. The test button checks model listings without buying an image. Existing Gemini settings remain in effect until an administrator changes them. A failed generation never transfers the prompt to the other provider.

| Provider | Models and controls | Editable SVG |
| --- | --- | --- |
| Gemini | Nano Banana 2, 2 Lite, 2.1, Pro and 3. Separate standard and text-heavy choices. Native resolution depends on the selected models. | Nano Banana 3 uses the layered SVG task. The adapter chooses the vector response when a flattened preview is also present. |
| OpenAI | GPT Image 2.6 Flare and Sunburst. Select quality, complexity, aspect ratio and size. Uses official OpenAI endpoints with the request's scoped credentials. | The Images API authors a static SVG. Leave the author model empty unless the project has model selection enabled. |

Use “Create an editable SVG of a bicycle” for an explicit vector request, or enable the standalone SVG default. The [SVG processor](../src/lib/image-gen/svg.ts) preserves editable geometry and text, applies configured watermarks, and renders the saved vector for inspection and thumbnail creation. Unsupported markup, including embedded rasters, scripts, external resources, stylesheets and recursive references, fails validation. Slides use raster media. No in-app vector editor is included.

Admin → Settings → Artifacts → Recent reviews shows estimates across generation attempts, separate SVG author usage when returned, and the existing reviewer cost ceiling. The token logger records provider usage by organization. Unknown rates stay unknown. Generated image metadata retains per-attempt diagnostics. The estimates use standard rates and do not reconcile provider invoices, discounts or taxes.

## Evidence

The supplied incident report describes a PowerPoint call, a rejected slides field, then a failed correction on slide 5. The original payload was unavailable.

The [offline replay](../src/lib/openai-tool-loop.test.ts) used the exact five-view follow-up and scripted provider responses. It executed one authorized read, three image calls, then two further image calls. A repeated data view was blocked before dispatch. The streamed and final results included all five links. No presentation tool ran.

| Requested view | Simulated document ID | Fixture dimensions | Scripted review |
| --- | --- | --- | --- |
| Consolidated | 2 | 1024 × 700 | Verified |
| Data | 3 | 1024 × 700 | Verified |
| Technical | 4 | 1024 × 700 | Verified |
| Deployment | 5 | 1024 × 700 | Verified |
| Application | 6 | 1024 × 700 | Verified |

The [provider test](../src/lib/image-gen/provider.test.ts) used a separate synthetic PNG and mocked Google and database boundaries. Real Sharp processing resized 2752 × 1536 to 2048 × 1143. Both PNG and WebP thumbnail responses matched the saved bytes. The private chat route returned 404 for a non-owner. The interrupted-dispatch test made one attempt, restored a registered file and rejected changed bytes.

The provider suite also exercised simulated Gemini and OpenAI responses through the same reviewer and storage pipeline for both raster and SVG output. The reviewer received identical preview bytes after a simulated rate limit. A material correction changed the SVG label, triggered a fresh inspection and retained only the corrected file. The SVG download returned the expected XML, attachment filename and sandbox headers. An unsupported SVG recorded its reported usage without producing a successful file.

In the simulated correction, two image calls reported 2,200 total tokens and estimated costs of $0.001 for input and $0.060 for rendering. The synthetic author returned another 600 tokens at fixture rates, estimated at $0.0044. The resulting $0.0654 excludes review. No provider was billed.

The admin route tests checked save, reload, organization isolation, invalid model, unsupported resolution, missing access and non-admin rejection using simulated storage and model listings. The isolated Chromium component test exercised both providers, size restrictions, model choice, complexity, quality, aspect ratio, SVG author and displayed estimate.

The [review tests](../src/lib/artifact-review/agent.test.ts) sent identical preview pixels to the scripted primary and backup after a rate limit. They recorded a switch and zero regenerations. [Selection tests](../src/lib/pptxgen/reviewer-model.test.ts) changed the global model between checks, verified backup priority over recent history and exercised disabled backup and unavailable reviewers. The evidence checks reject reversed links, unsupported extra labels on an explicit chain, conflicting versions and contradictory database roles. They rely on the vision model to transcribe visible content.

The [five-slide fixture](../src/lib/pptxgen/slide-input.test.ts) retained native shapes, two attached connectors per slide, notes and a review digest. Headless LibreOffice opened it and produced five PDF pages. Extracted text included Browser, API and Database.

## Checks and cost

- TypeScript and isolated production build passed. Next.js warned about the existing middleware convention.
- All 185 TypeScript test files under src completed successfully across the main, nested and Chromium runs. The three browser files passed 23 tests. The expanded tool-loop suite passed 86 tests. Opt-in external integrations were not enabled.
- Standard output estimates from the plan are $0.134 per Pro 2K image and $0.670 for five. One additional generation would bring that to $0.804. A reviewer switch adds no generation charge. Reviewer usage, prompt inputs and actual billed cost require live receipts. No paid API calls were made.

## Migration and release

The [migration](../src/lib/db/kysely.ts) preserves pre-retirement routing flags in `argon_retirement_20261231` and disables Argon. The exact SQL ran twice in a temporary PostgreSQL transaction with synthetic rows. Four prior records were retained, all target and control checks passed, and restoring the flags in the isolated fixture succeeded before rollback. No production pins, credentials or prices were changed. Preview image IDs resolve at read time, leaving existing stored values available.

For rollback, revert affected code groups separately. Preserve the snapshot and keep Argon retired in any serving environment. Use the snapshot only for offline comparison or recovery. Check any stale model assignments before release.

Implementation references include the [Gemini API guide](https://aistudio.google.com/docs/image-generation), [Nano Banana 3](https://aistudio.google.com/docs/models/gemini-nano-banana-3), [Google pricing](https://aistudio.google.com/docs/pricing), [OpenAI image guide](https://developers.openai.com/api/docs/guides/image-generation), [OpenAI generation response](https://developers.openai.com/api/reference/resources/images/methods/generate), [Flare](https://developers.openai.com/api/docs/models/gpt-image-2.6-flare) and [Sunburst](https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst).

Remaining staging checks require an authorized test organization. Confirm model and SVG entitlement for both providers. Save and reload the image reviewer, change the global choice and verify actual dispatch, reopen the chat to check all five downloads, inspect rendered labels and boundaries, and compare provider usage and cost per accepted view. The local checks do not establish live model access or visual accuracy.
