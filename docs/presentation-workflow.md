# Presentation planning and reasoning effort

## Using the two workflows

* In Chat choose **Auto** or a manual setting beside the composer. The tooltip estimates the setting for the selected model and current message. Give the audience, decision, sources, visual comparisons and any required slide order in the request. The presentation tool records the audience, purpose and decision, with evidence and notes on individual slides. Chat and autonomous generation can use the selected model for an additional outline review. The review receives a bounded outline, including series names and source presence. It cannot independently authenticate source facts. Only existing takeaways, approved icons and legend changes can be applied. The result includes the brief, slide outline, output digest, repairs, issues and warnings.
* In Projects approve a design, link the Site and run browser verification. Choose **Create leadership pitch** or **Create operational review**. The plan uses measured results, action deadlines, ownership and workbook evidence. The refresh keeps the purpose and requires a current Site revision. This path does not call an LLM. **Prepare private demo** requests a fresh owner-authorized Site preview. The presentation contains a still image, walkthrough instructions and internal links. It works offline. Live filters and drill-downs run in the separate dashboard.
* Enable the existing preview service using `ARTIFACT_PREVIEW_ENABLED=true` and the configured `ARTIFACT_GOTENBERG_URL` for verified output. With no converter the result stays a draft. Set `PRESENTATION_MODEL_CRITIC=false` to skip the extra outline call. Quick, Minimum and decks under three slides skip it too.

## Editable diagrams

Use `timelineData.events` for roadmaps. Each milestone groups its marker, date, title and optional detail. Set `orientation` to `horizontal` or `vertical`. Roadmaps and linear processes use up to four items per page, fewer when measured text needs more space. Internal slide destinations follow the new page numbers.

Use `processData` for workflows or `swimlaneData` for a swimlane. Give steps unique positive numbers in reading order. For a swimlane, list owner names in `lanes` and assign each step a matching `lane`. Horizontal swimlanes have one row per owner. Vertical swimlanes have one column per owner.

For a branching process, supply every edge with `from` and `to` step numbers. Mark a choice as `kind: "decision"` and give each outgoing edge a distinct label. Use `fork` and `join` for parallel work. A return edge targets an earlier step. Explicit graphs must fit on one page. The generator requests a smaller graph when routing or text placement fails. Connectors attach to step groups. Labels remain separate text objects and may need moving after manual rearrangement.

The critic compares exported objects against the plan, including owner assignments, connector endpoints, branch labels, group transforms and text size. Render checks examine visible text, overlap and page bounds. Request matching can flag common omissions in prose. List required outcomes explicitly for deterministic verification.

Run the structural checks and the editor round trip from the repository root. The second command needs LibreOffice and Python with UNO bindings. Set `UNO_PYTHON` if the interpreter differs from `/usr/bin/python3`. The runner prints its temporary output directory.

```sh
node -r tsx/cjs --test src/lib/pptxgen/diagram.test.ts
node -r tsx/cjs scripts/test-editable-diagrams.cjs
```

## Effort mapping

The [resolver](../src/lib/effort.ts) maps each request by endpoint, model, stage, task and available output allowance. Auto chooses Quick for simple transformations and utilities, Standard for regular drafting, and Deep for planning, presentations and critique. Manual modes take precedence. The former enabled and disabled settings migrate to Standard and Minimum. Minimum selects off where supported and the least available reasoning otherwise. Unknown IDs use provider defaults. Routing and fallback policy remain separate.

These are the application's mappings as reviewed on December 17, 2026. They are not a live model discovery service. Add exact IDs and wire tests when a provider changes behavior. A level is specific to its provider.

| Endpoint and documentation | Selected model controls | Quick / Standard / Deep |
|---|---|---|
| [OpenAI](https://developers.openai.com/api/docs/guides/reasoning) | [Astra 6.3](https://developers.openai.com/api/docs/models/gpt-6.3-astra) supports low, medium, high, xhigh and max. Sol 6.1 and 6.2 also require reasoning. Optional variants allow none. Responses uses `reasoning.effort`. Chat Completions uses `reasoning_effort`. | low / medium / high for Astra |
| [Anthropic](https://platform.claude.com/docs/en/build-with-claude/effort) | Adaptive thinking with `output_config.effort`. Fable 5.2 and Opus 5.5 include xhigh and max. Claude 4.6 excludes xhigh. Legacy thinking uses a bounded token budget. | low / medium / high or 1024 / 2048 / 4096 tokens subject to headroom |
| [DeepSeek](https://api-docs.deepseek.com/guides/thinking_mode/) | Flash and V4 use explicit enabled or disabled thinking and low, high or max effort when enabled. | low / high / high |
| [Moonshot](https://platform.kimi.ai/docs/guide/use-reasoning-effort) | K3 and K3.1 Pro take low, high or max. [K2.x](https://platform.kimi.ai/docs/guide/use-thinking-models) uses separate switching on recognized versions. | low / high / high for K3, disabled / enabled / enabled for K2.5 and K2.6 |
| [Mistral](https://docs.mistral.ai/inference/conversations/reasoning) | Large 4 accepts three levels. Small 4 and Medium 3.5 use none or high. Mistral-hosted GLM 5.3 uses low, high or max. The pinned SDK needs a request hook after serialization. | low / medium / high, none / high / high, or low / high / high respectively |
| [Google Gemini](https://ai.google.dev/gemini-api/docs/thinking) | Model-specific thinking levels for recent families. Gemini 2.5 uses a budget. | minimal or low / medium where offered, otherwise high / high. Budget presets are 512 / 2048 / 8192 |
| [Fireworks](https://docs.fireworks.ai/guides/reasoning) | Allowlisted hosted models use gateway effort parameters. Direct-provider settings are kept separate. | low / medium / high |
| [Ollama local](https://docs.ollama.com/api/openai-compatibility) | Recognized models on the OpenAI-compatible route use effort strings. | low / medium / high |
| [Ollama Cloud](https://docs.ollama.com/capabilities/thinking) | Native `think` supports a level for GPT-OSS and a boolean on switchable models. | low / medium / high or false / true / true |

Deep review stages with at least 16,000 output tokens may select xhigh or, on sparse ranges, max. The routine editorial call is capped at 4096 tokens. That call does not use the higher escalation. A request setting describes the intended API parameter. It does not measure actual reasoning or billing.

## Composition and release checks

The [storyboard](../src/lib/pptxgen/storyboard.ts) measures fonts, paginates text and tables, preserves headers, splits crowded collections and remaps slide destinations. Dense charts can become editable tables. The [renderer](../src/lib/pptxgen/composition.ts) uses contrasting brand colors, locally supplied PNG or JPEG logo data, offline Lucide SVG icons with PNG fallbacks, native editable charts, tables, and grouped process steps with attached connectors. Specialized slide types continue to use the existing builders.

The [critic](../src/lib/pptxgen/critic.ts) compares planned content with PPTX objects and rendered PDF text and geometry. It checks page count, chart data and workbook presence, cells, diagram connections, internal destinations, missing content, page bounds and text collisions. The [production pass](../src/lib/pptxgen/produce.ts) permits one compact reflow for supported layouts. Unsupported or impossible inputs can require rewriting. Projects store the review with the workbook, screenshot, Site revision and deck digest. Drafts have a separate filename and do not advance the verified revision. An autonomous task with unresolved warnings requires review.

## Reproduction and remaining checks

Use Node 20 with tsx, LibreOffice and Poppler. Run the dashboard fixture script first, using a writable temporary directory for both scripts. The render script uses an isolated Office profile and injected local conversion. It exercises the production planner, renderer, package inspection and critic.

```sh
export SOLUTION_TEST_DIR="$(mktemp -d)"
node -r tsx/cjs scripts/test-solution-dashboard.cjs
node -r tsx/cjs scripts/test-project-render.cjs
node -r tsx/cjs --test src/lib/effort.test.ts src/lib/pptxgen/storyboard.test.ts
```

Local fixtures produced eight-slide pitches in both domains, a nine-slide banking review, a seven-slide dispatch review and a five-slide workshop deck. The workshop retained 17 rows over three table pages and remapped the closing link. Negative controls include a wrong source revision, missing PDF pages and a changed chart series. The CBoB pitch distinguishes an illustrative B$2m current gap from B$5m in both loss scenarios. The separate dispatch fixture uses different measures and contains no banking terminology.

The original eight-slide fixtures each had a chart and a table. Neither had an internal navigation link, an editable diagram group or an embedded SVG. After generation, the exported PPTX packages contained the following objects. Internal links are counted by slide destination relationship, since PowerPoint stores more than one click element per link.

| Pitch | Slides | Native tables | Editable charts | SVG icons | Grouped steps | Attached connectors | Slide links |
|---|---:|---:|---:|---:|---:|---:|---:|
| CBoB | 8 | 2 | 1 | 7 | 4 | 3 | 8 |
| Dispatch | 8 | 1 | 1 | 9 | 4 | 3 | 8 |

Local Chromium checks passed for both dashboards at 360, 768, 1280 and 1440 pixels. The script exercised 13 banking views and five dispatch views, with 36 banking questions and one dispatch question. The browser checks exercised the fixture dashboards. The signed-in Projects controls and deployed preview service still need live acceptance.

This exercise tests the renderer and offline request contracts. It does not establish live model quality, deployment readiness or parity with ChatGPT. Before release, verify the production converter and installed fonts, check editing and links in PowerPoint desktop and web, test a private demo after a Site revision, and compare repeated live Chat runs with the same brief and evidence. The [evaluation plan](../plans/cbob-presentation-review-2026-12-17.md) describes that comparison.
