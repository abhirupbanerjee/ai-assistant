# Presentation planning and reasoning effort

## Using the two workflows

* In Chat choose **Auto** or a manual setting beside the composer. The tooltip estimates the setting for the selected model and current message. Give the audience, decision, sources, visual comparisons and any required slide order in the request. The presentation tool records the audience, purpose and decision, with evidence and notes on individual slides. For legacy decks, Chat and autonomous generation can use the selected model for an additional outline review. The review receives a bounded outline, including series names and source presence. It cannot independently authenticate source facts. Only existing takeaways, approved icons and legend changes can be applied. The result includes the brief, slide outline, output digest, repairs, issues and warnings.
* In Projects approve a design, link the Site and run browser verification. Choose **Create leadership pitch** or **Create operational review**. The plan uses measured results, action deadlines, ownership and workbook evidence. The refresh keeps the purpose and requires a current Site revision. This path does not call an LLM. **Prepare private demo** requests a fresh owner-authorized Site preview. The presentation contains a still image, walkthrough instructions and internal links. It works offline. Live filters and drill-downs run in the separate dashboard.
* Enable the existing preview service using `ARTIFACT_PREVIEW_ENABLED=true` and the configured `ARTIFACT_GOTENBERG_URL` for verified output. With no converter the result stays a draft. Set `PRESENTATION_MODEL_CRITIC=false` to skip the extra outline call. Quick, Minimum and decks under three slides skip it too.

## PowerPoint slide limit

In **Admin → Settings → Artifacts**, set **Maximum slides per presentation** to a whole number from 5 to 100 and choose **Save slide limit**. The Presentation Generator tool reads and writes the same setting. New installations default to 100. The one-time upgrade raises previous limits of 12 and 15 to 100, leaves other saved values alone and records the change in the tool audit. Later settings survive restarts.

The maximum includes the cover, closing and continuation pages. A smaller count in the request takes precedence. The limit does not change the separate image budget, provider output capacity, review timeouts or memory checks. The visual reviewer must cover all pages before sign-off. Review or rendering failures leave a draft.

In **Admin → Tools → Presentation Generator**, **Maximum reviewer output tokens per call** sets the output ceiling for visual review of rendered slides. The default is 64,000 tokens, including for existing configurations with no saved value. Enter a whole number from 1 to 128,000. Each call respects the selected primary or backup model's output limit and the context remaining after the slide images, instructions and evidence. The Consulting team's Independent Quality Reviewer has a separate budget.

## Revising an existing PowerPoint

Choose the PowerPoint version in Chat. Slide numbers refer to the pages in that file. One table, roadmap or chart can span several pages.

| Request | What the exporter does |
| --- | --- |
| “Revise the deck. Keep it to 50 slides.” | Reflows content within that ceiling and the administrator limit. A whole-deck revision with no new count inherits the saved limit when available. |
| “Revise the deck. Keep the same slide count.” | Keeps the total and can reuse earlier page breaks if shorter content would reduce it. |
| “Update slides #2, #4–#6, and #8.” | Keeps each target’s page allocation and checks the other pages against the saved file, including notes, embedded charts and artwork. Select all pages of each exhibit for a manual edit. |
| “Revise the deck except slide 3.” | Protects slide 3 and every continuation of the same exhibit. An overlapping edit or comment requires clarification. |
| **Retry corrections** | Expands the reviewer’s page list to complete exhibits, including when a saved retry names just one continuation. |

After a recoverable export error, the author can return the affected slides in the reported order. The server restores the remaining slides and deck metadata. A compact repair must keep the affected titles and IDs. For ambiguous duplicate titles, return the full payload in the original order. A layout repair that changes protected data is discarded. The exporter can still try to reflow the original content.

Delivery requires a complete PowerPoint file. If a preliminary reviewer flags a shortened excerpt, the exporter checks the quoted fragment against the actual PowerPoint text and notes. Unresolved source issues still require review.

## When a slide does not fit

With automatic layout repair enabled, `pptx_gen` first tries to fit or reflow the original content. If a specific layout still fails, the exporter can put an editable text hint on that page and keep the original detail and citations in its speaker notes. It checks the rebuilt file, marks the deck as a draft and reports the page in Chat. It can substitute up to eight authored slides per build. Direct Project exports retain their existing checks.

Missing evidence references, invalid data, required visible phrases, linked agenda items and capture slides stay on the existing correction path. A text hint cannot resolve these issues. Storage and registration failures do not trigger another export.

A source warning about missing citations or an incomplete URL can keep a deck in draft even if it renders correctly. If a detailed outline exceeds the review limit, the preliminary reviewer checks headlines and source presence only and cannot edit the slides. This does not establish that each claim is true.

## Composing an editable page

The same [versioned schema](../src/lib/pptxgen/planning.ts) is accepted through Chat and Champ. The Projects adapter uses actual component IDs, trust boundaries and flows. Bots recognize standalone Markdown tables and lists. A bullet list stays unordered. Use the existing single-visual slide types for simpler pages.

For example, this slide keeps the process connected and its evidence table independently editable.

```json
{
  "type": "exhibit",
  "title": "How a purchase request reaches dispatch",
  "exhibit": {
    "version": 1,
    "id": "purchase",
    "layout": "stack",
    "weights": [2, 3],
    "blocks": [
      {
        "kind": "graph",
        "nodes": [
          {"id":"a","label":"Receive order","icon":"source"},
          {"id":"b","label":"Confirm stock","icon":"verify"},
          {"id":"c","label":"Dispatch","icon":"transport"}
        ],
        "edges": [{"from":"a","to":"b"},{"from":"b","to":"c"}]
      },
      {
        "kind":"table",
        "headers":["Stage","Evidence"],
        "rows":[["Order","Request ID"],["Stock","Allocation"],["Dispatch","Carrier receipt"]]
      }
    ]
  }
}
```

Use one to four blocks. Available kinds are statement, list, steps, table, chart, graph, layers, metrics, equation, screen and phone. Use columns, stack, grid, left or top for a preferred composition. Auto measures alternatives. Describe the relationship using actual IDs and labels. A layers block records membership only. Use graph for explicit dependencies. A graph uses the local ELK worker for branching placement and the native router for attached connectors. A linear flow needs no worker. A graph that cannot be routed or fitted must be simplified or split at a meaningful boundary.

The brief supports live, reading and workshop modes. All-exhibit decks use the wide canvas by default, with standard (4:3) and compact options. Mixed decks keep the existing compact canvas. Cover, section, body, comparison, diagram and closing layouts provide a title placeholder. Native icons come from the bundled Lucide subset. Existing SVG artwork can be replaced. User-provided XML, drawing instructions and remote assets are outside this schema. Existing deck templates cannot be imported as masters.

Use block refs to bind evidenceMap entries. Every entry identifies its source, revision, locator, scenario, entity, period, unit, status and display text. Put inputs before calculated entries. Difference means first less second. The ratio is a fraction. Use required to keep essential phrases visible. The checks establish consistency with supplied values and do not authenticate the underlying source. External links are excluded by preview policy. Cite public URLs as text in the notes.

The exhibit renderer uses installed open-source libraries and skips image generation and the optional model critic. Existing upstream text planning still uses the configured model in Chat and Champ. Both render and structural checks are required for technical release. Setting brief.reviewRequired keeps a deck in draft pending independent review. There is no automatic design approval.

For trusted local output bundles use `node scripts/review-presentation.cjs /path/to/base` with matching `.pptx`, `.pdf` and `-review.json` files. The local script needs Poppler. It checks both hashes and creates an overview, individual page images and an index in a digest-specific directory. Keep the folder with the private project. Run `node -r tsx/cjs --test src/lib/pptxgen/*.test.ts` for the shared planner, routing, export and negative checks. Keep private customer examples outside the repository.

### Server controls

Set any of the following environment variables to `false` to disable the capability at server startup. Unset children inherit their parent. A child explicitly enabled while its parent is disabled causes a configuration error.

* `PRESENTATION_EXHIBITS` controls versioned input. `PRESENTATION_REGIONS` controls composition underneath it.
* `PRESENTATION_GRAPHS` and `PRESENTATION_NATIVE_ICONS` depend on regions. Unavailable explicit objects return an error. Existing files remain readable.
* `PRESENTATION_AUTO_REPAIR` controls the extra export attempt. `PRESENTATION_RENDER_REVIEW` controls conversion and rendered checks. Disabling rendering leaves a draft.

## Choosing a layout

Chat and delegated PowerPoint authors get up to three short [layout suggestions](../src/lib/pptxgen/layout-guidance.ts) matched to the brief. They describe structure and a common failure for that question. They add no required slides, model calls or format quotas. A redesign can receive suggestions within the selected pages. A spelling fix or automatic correction keeps its existing scope. Explicit formats, supplied diagrams, templates and page limits take precedence.

| Reader’s question | Useful layout | What to check |
| --- | --- | --- |
| What can we learn from other implementations? | Native table with the case, observed practice and proposed local use | Distinguish a proposal from a verified result. Keep the qualification next to the claim. |
| What already works? | Confirmed capabilities beside open questions | Use matched rows when each capability needs a specific test. A product name alone proves little about readiness. |
| What should enter the pilot? | Narrow comparison matrix with the selection rule alongside | Show mandatory conditions separately. Explain tied scores, deferrals and why a lower-ranked candidate might move first. Repeat headers on longer tables. |
| Who can approve release? | Table with the check, evidence and owner | Mark open checks and distinguish current obligations from proposed controls. |
| How does a person complete the task? | Native process with named outcomes | Separate the main path, exceptions and owner handoffs when space permits. Connect returns to their actual destination. A note alone cannot show the route. |
| Who handles the next step? | Native swimlane with attached connectors | A role-by-stage matrix supports lookup. It cannot show a correction loop on its own. |
| Which systems connect? | Native graph with directed, labelled interfaces | Use layers to group components. A line between two tiers leaves the specific endpoints ambiguous. |
| Which request or reply comes next? | Mermaid sequence with named participants | Check reply labels at slide size. Preserve the source. A vector does not provide individually editable arrows. |
| When can the next phase start? | Timeline for dates, process for phases and decisions | Mark estimates and exit conditions. Only include dates the evidence supports. |
| How will outcomes be measured? | Table of outcome, definition and source | Identify missing baselines and label proposed targets. |
| What changed over time? | Editable chart with a short interpretation | Compare like units and periods. Check the embedded workbook. Avoid unsupported explanations of cause. |
| What needs approval today? | Two columns for the action and remaining conditions | Separate permission to investigate from permission to launch. |
| What will someone see? | Verified capture for an existing control, labelled editable mockup for a proposed screen, photo for physical context | Keep instructions editable. Never invent a screenshot as evidence. The renderer accepts captures from trusted workflows. Image-generation slides cannot share a deck with exhibits. |

The [fictional examples](../scripts/fixtures/presentation-layouts.ts) exercise the renderer without putting project slide text, scores, screenshots or sources into other users’ prompts. When changing an example, run the [layout tests](../src/lib/pptxgen/layout-guidance.test.ts) and check the rendered page at presentation size. Inspect the exported objects as well. Rows of rectangles can resemble a table and loose lines can resemble connected steps.

## Editable diagrams

For a mixed deck, ask for “editable PowerPoint diagrams and Mermaid where the content calls for it.” Supported flows, owner lanes, timelines, Kanban boards and pie charts can become native objects. Sequence diagrams and specialized notation can stay in Mermaid. The choice depends on the content and whether the conversion preserves its meaning. There is no fixed ratio.

Choose the diagram by the audience's question. For ownership, approval paths and transfers between teams, author a native `swimlane` with `swimlaneData`. For the current status of independent work items, author a native `kanban` with `kanbanData.columns`. Include supplied assignees and priority in the card text. For a sequence with no owner lanes use `process`. For dated dependencies use a Gantt chart.

Both native slide types work directly without calling Mermaid. Omit `mermaid` and `mermaidMode` on these slides. Use this form when someone needs to move a step and keep its connectors attached.

```json
{
  "title": "Review handoff",
  "type": "swimlane",
  "swimlaneData": {
    "lanes": ["Sales", "Legal"],
    "steps": [
      {"number": 1, "title": "Submit terms", "lane": "Sales"},
      {"number": 2, "title": "Check terms", "lane": "Legal"}
    ],
    "edges": [{"from": 1, "to": 2}]
  }
}
```

For supplied Mermaid, use a `mermaid` slide. The pinned engine uses `swimlane-beta` or `kanban`. Auto mode converts simple flat owner lanes and standard boards into editable objects when supported. Vector mode preserves Mermaid layout as a picture. Native mode rejects unsupported conversions. The generated slides retain the original source in speaker notes. Chat and HTML support the same two Mermaid types. Standard HTML boards offer local card moves by drag or status selector. Reloading resets the board.

The [Mermaid swimlane syntax](https://mermaid.js.org/syntax/swimlanes) and [Kanban syntax](https://mermaid.js.org/syntax/kanban.html) explain the grouping rules. [Microsoft’s PowerPoint connector guide](https://support.microsoft.com/en-us/powerpoint/draw-or-delete-a-line-or-connector) describes attachment when shapes move.

Use `timelineData.events` for dated roadmaps. Each milestone groups its marker, date, title and optional detail. Set `orientation` to `horizontal` or `vertical`. Roadmaps and linear processes use up to four items per page, fewer when measured text needs more space. Internal slide destinations follow the new page numbers.

Use `processData` for workflows or `swimlaneData` for a swimlane. Give steps unique positive numbers in reading order. For a swimlane, list owner names in `lanes` and assign each step a matching `lane`. Horizontal swimlanes have one row per owner. Vertical swimlanes have one column per owner.

For a branching process, supply every edge with `from` and `to` step numbers. Mark a choice as `kind: "decision"` and give each outgoing edge a distinct label. Use `fork` and `join` for parallel work. A return edge targets an earlier step. Explicit graphs must fit on one page. The generator requests a smaller graph when routing or text placement fails. Connectors attach to step groups. Labels remain separate text objects and may need moving after manual rearrangement.

The critic compares exported objects against the plan, including owner assignments, connector endpoints, branch labels, group transforms and text size. Render checks examine visible text, overlap and page bounds. Request matching can flag common omissions in prose. List required outcomes explicitly for deterministic verification.

Run the structural checks and the editor round trip from the repository root. The second command needs LibreOffice and Python with UNO bindings. Set `UNO_PYTHON` if the interpreter differs from `/usr/bin/python3`. The runner prints its temporary output directory.

```sh
node -r tsx/cjs --test src/lib/pptxgen/diagram.test.ts
node -r tsx/cjs scripts/test-editable-diagrams.cjs
```

For the complete diagram regression, run these commands from the project root with Chromium, LibreOffice and the PDF tools installed. The viewer test opens the converted slide PDFs in the chat workspace. It checks the 21 examples and the two direct native slides at four browser widths. The editor test checks connector clearance after a save without edits and again after moving a step.

```sh
out=$(mktemp -d)
DIAGRAM_PREVIEWS="$out/chat" node scripts/test-chat-diagrams.cjs
DIAGRAM_PREVIEWS="$out/docs" node -r tsx/cjs scripts/test-document-diagrams.cjs
node -r tsx/cjs scripts/test-diagram-preview.cjs "$out/docs"
node scripts/test-diagram-slides.cjs "$out/docs"
/usr/bin/python3 scripts/test-editable-diagrams.py "$out/docs" --mermaid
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

The [storyboard](../src/lib/pptxgen/storyboard.ts) measures fonts, paginates text and tables, preserves headers and remaps slide destinations. It measures KPI cards and team profiles before splitting them. Kanban continuations repeat the status columns and retain each task under its original status. Review checks the **Next** link between successive pages of a linear process and the step labels on either side of the break.

Long comparison charts split by category. The pages share one value scale and each has an editable workbook with the corresponding series values. Pie and doughnut charts must fit on a single page to preserve their denominator. The [renderer](../src/lib/pptxgen/composition.ts) uses contrasting brand colors, locally supplied PNG or JPEG logo data, offline Lucide SVG icons with PNG fallbacks, native editable charts, tables and grouped process steps with attached connectors.

The [critic](../src/lib/pptxgen/critic.ts) compares planned content with PPTX objects and rendered PDF text and geometry. It checks page count, chart caches and cells in the active embedded workbook, cells, diagram connections, internal destinations, missing content, page bounds and text collisions. The [production pass](../src/lib/pptxgen/produce.ts) permits one compact reflow for supported layouts. Unsupported or impossible inputs can require rewriting. Projects store the review with the workbook, screenshot, Site revision and deck digest. Drafts have a separate filename and do not advance the verified revision. An autonomous task with unresolved warnings requires review.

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
