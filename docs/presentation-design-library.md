# PowerPoint design library

## Using the library

An explicit chat or project model writes new presentations and revisions. The configured PowerPoint author still applies to Auto and unselected chat defaults. The independent review and editorial models keep their separate roles. Existing access, availability and tool checks still apply.

For the final review, the checker looks for required labels on each matching PowerPoint page. It can verify native chart labels against the corresponding PDF render when the file and preview hashes match. It never treats a workbook cache or speaker note as proof of a visible label. A reviewer claiming an on-slide citation must quote the printed source from the affected page. Missing labels appear in review details.

The library has 56 templates. The Executive, Consulting and Government Proposal presentations are examples of how to combine them. Executive has 19 slides and Consulting has 21. The 19-slide proposal uses the same phase layout four times. The presenter can request a different length or combine layouts from any family. Templates carry one or more family tags. An author can suggest a template with `storyboard[].templateId` and a family with `storyboard[].familyTag`. These fields are optional. The native slide data remains authoritative.

For example, for a government bid, ask the author to use the tender's requested sections and scoring criteria. Identify the submission reference and client. Show the proposed reporting lines, give evidence for each CV, list deliverables and approval dates, explain exceptions in the system diagram and reconcile the price with milestone payments. Do not fill missing credentials or prices with content from the example.

| Requirement | Author input | Editable output |
| --- | --- | --- |
| Reporting lines | `project-team`, an exhibit graph with direction down, nodes and edges | Named roles and attached connectors |
| CV | `key-personnel-cv`, content with one line each for name, role, qualification, availability and two pairs of assignment and responsibility lines | Profile and dated assignments when they fit |
| Approach | `delivery-approach`, process steps with icon, title and description | Grouped process symbols, text and arrows |
| Phase detail | `delivery-phase`, an icon grid with Objective, Activities, Deliverables and Outcomes | A named lead, timing and effort above four editable sections with icons |
| Schedule | `project-timeline` for weeks or `implementation-waves` for months, both with `timelineData.gantt` | An editable Gantt with named phases, activity bars, meetings, deliveries and milestones |
| Architecture | `solution-design`, exhibit graph with explicit decisions and exception edges | Native graph with return paths |
| Risks | `delivery-risks`, table with a RAG, RAG status or Risk rating column | Red, Amber and Green stay visible as text on coloured cells |
| Cost | `cost-proposal`, table with units, quantities, rates and totals | Editable rows with numeric amounts aligned to the right |

## Architecture views

A technical architecture brief can draw from all eight views. An executive brief usually needs the overview and one transaction. A specific request such as a data flow can use just that view. Follow the requested slide count and format. Keep examples out of the authored content and use only supported relationships. For an editable flow include at least one connected graph.

| Question | Template ID | Editable exhibit |
|---|---|---|
| How does the solution fit together? | `solution-overview` | Entry points converge on a common application, then branch to services and their dependencies |
| What crosses the system boundary? | `system-context` | Actors, owned system and external providers with labelled exchanges |
| Who owns each function? | `service-architecture` | Approval steps lead to a shared service and its consumers |
| How do systems exchange messages? | `integration-architecture` | Transport, queue, worker, retry and receipt checks |
| Which records enter reporting? | `data-architecture` | Parallel rows show preparation, verification and evidence from each source |
| Where does the service run? | `deployment-architecture` | Public entry, private boundary, storage, workers and recovery requirements |
| How is access enforced? | `security-architecture` | Identity, authorization and denial handling |
| What happens to one transaction? | `solution-design` | An end-to-end case with a decision and return path |

The four additional analysis templates are `priority-actions` (table and actions), `measure-definition` (equation and counting rules), `explain-difference` (chart and drivers) and `role-interaction` (steps and exceptions). All twelve templates can use any family palette. A mismatched exhibit falls back to a compatible layout. To export the review deck and PDF locally, run `node -r tsx/cjs scripts/preview-solution-views.cjs` with LibreOffice installed.

### Six reusable architecture patterns

Supply one native graph with real links and one short responsibility per node. Include an explanatory subtitle and a practical takeaway. The author selects the existing view ID. The renderer checks the topology, retains the supplied edges and falls back to the general solver if the pattern cannot fit. Existing layer-based inputs remain supported.

| Pattern | Views | Accepted arrangement |
|---|---|---|
| Layered architecture | Overview and context | Two to four entry points, one common service and two to four branches. Each branch can have a corresponding dependency. |
| End-to-end transaction | Security and solution design | Four to ten ordered nodes with explicit return paths and labelled decisions where relevant. |
| Parallel data pipelines | Data | Two to four independent paths with two to five common stages. Use a graph title such as `Source → Preparation → Verification → Evidence` for aligned headings. |
| Operational workflow | Integration | Four to eight sequential steps in two rows. Name the recovery owner or exception in the takeaway. |
| Shared service | Functional | Two to four approval steps, a common service and two to five consumers. |
| Deployment | Deployment | Two to four ingress components, a network or runtime boundary and two to five dependencies. |

Generate the eight-view review set with `node -r tsx/cjs scripts/preview-solution-views.cjs /tmp/architecture-review --architecture`. The six compositions are alternatives within the 56-template catalogue. They do not add six mandatory slides.

## Delivery plans and Gantt charts

Use a process overview and a detail slide for each phase when the brief allows. Use `description` for the period, accountable lead and team effort. In `iconGridData.items`, give each of the four items an icon, title and description. Separate work performed from the document or service handed over. State who accepts the result and what they will verify. Leave unsupported commitments out.

For the 12-week example, slides 8–11 cover the four phases. Slide 12 puts each approval after its supporting activities and deliverables. The week 6 demonstration is a meeting. Only weeks 2, 10 and 12 trigger payments after acceptance. The example fees, dates and names are fictional.

Use a weekly axis for three to six months, up to 26 weeks, and a monthly axis for a year. Use the actual project periods. Set `startMonth` only if the starting calendar month is known, with January as 1. Ordinary dated roadmaps keep their existing layout. Use this input structure for a Gantt.

```json
{
  "type": "timeline",
  "title": "East Wharf delivery by week",
  "timelineData": {
    "gantt": { "unit": "week", "periods": 12 },
    "events": [
      { "phase": "1. Define", "title": "Check renewal rules", "kind": "work", "date": "1-2" },
      { "phase": "1. Define", "title": "Scope and checklist", "kind": "delivery", "date": "2" },
      { "phase": "1. Define", "title": "Scope approval", "kind": "milestone", "date": "2" },
      { "phase": "2. Build", "title": "Build the form", "kind": "work", "date": "3-4" },
      { "phase": "2. Build", "title": "Link the registry", "kind": "work", "date": "5-6" },
      { "title": "Friday review", "kind": "meeting", "date": "1-12" }
    ]
  }
}
```

Repeat each short phase name on its rows. The renderer sorts phases by their first period and activities by start within each phase. Ties keep author order. Omit phase on project-wide meetings. Dates use one-based period numbers, inclusive ranges or lists such as `3,6,9,12`. A range draws a bar for work and repeated markers for other kinds. The renderer rejects invalid ranges and preserves the axis when a long schedule needs another slide. Rows are editable PowerPoint groups. Changing dates in the source and exporting again will recalculate positions.

The offline gallery includes the three reference decks and a separate six-month illustration. Its Gantt filter shows examples for 12 weeks, 26 weeks and one year. The export script also produces a three-slide `gantt.pptx` with the matching source data in `gantt.json`.

## Design specification

The catalog defines composition recipes, heading sizes in points, spacing, proportions, emphasis and colour tokens. A shared family keeps a single brand across the presentation. Explicit fonts, logos, accents, palettes and layouts have priority. The renderer uses the existing canvas, footer and navigation rules. Text is measured with the installed font before drawing. Standard slides use a 5% margin, a 23–29 point headline and up to 42 points for covers. Editable evidence uses the existing chart, table, exhibit and routing engines. Status colours retain white labels on dark fills. The compact native canvas remains 10 by 5.625 inches. Alternate and standard-aspect exhibits retain their existing measurements.

The selector chooses only compatible native types, takes density and repeated choices into account, and preserves user constraints. A failed custom fit returns to the existing measured native composition. The server records the family, version and physical layout in the manifest. The encrypted edit snapshot pins actual definitions by source slide and continuation, including native fallbacks. A scoped redesign refreshes only selected pages. Projects pass the actual page plan to render review. CHAMP keeps one private page per source with timestamp and URL.

## Pilot and administration

**Already approved installations** can use **Refresh gallery previews** in Design Library after upgrading both the app and worker. This super-admin action regenerates the built-in previews and downloadable example decks locally. It preserves blind comparisons, sign-off, research settings, paid usage and published variants. Existing previews stay available until all replacements pass render checks.

1. Deploy the application with its existing preview service enabled and working. The additive database migration installs the library disabled. The CHAMP worker and application should run the same release. Compose waits for the application health check before starting the task worker. A GET to `/api/ready` initializes the database and returns 204 after migrations and design tables are ready, or 503 if initialization fails. The standalone scheduler also checks for those tables.
2. A super administrator opens **Admin → Settings → Artifacts → Design Library** and chooses **Render pilot and gallery**. The application processes one job at a time. It validates 177 short, normal and dense examples, 59 controls and ten storytelling examples and stores the render receipts, previews and editable reference decks. A failed conversion leaves the pilot blocked. Rebuild after fixing the reported issue.
3. Compare each of the 12 anonymous pairs for hierarchy, alignment, readability and completeness. Check the title, verify all numbers and qualifiers, follow the arrows and confirm that the evidence remains editable. Prefer a version only if the visible result is stronger and preserves the facts. Select a tie when neither is stronger. Verify the local workload tests and any organisation-specific model trial before submitting the single sign-off. Nine wins and no more than two losses in any family activate Auto. Automated test votes never count as a production decision.
4. Start with Chat and delegated generation. Advance through Agent Bots, CHAMP and Projects after checking each path. Pausing prevents new selections and paid work. Disable a template or restore an earlier certified version from the gallery. Existing revisions keep their snapshots. The downloads are the original reference decks, while the gallery shows the active version of each template.

## Storytelling and visualization

Ten worked examples are separate from the 56 layout definitions. The first four form a proposal sequence. The other six trace a service problem from the initial signal through a proposed pilot. Open **Admin → Settings → Artifacts → Design Library → Storytelling and visualization examples** for the questions, transitions, previews and editable PowerPoint. The ten-slide deck and previews are built with the pilot. Fictional details stay in the gallery.

| Audience question | Example | Connection |
|---|---|---|
| What explains the delay? | Evidence and response | A chart of delayed cases motivates the checklist and a correction process. Preserve the denominator. |
| How does a person correct a case? | Case walkthrough | A proposed screen and ordered steps keep the same case number. |
| How will we verify it? | Requirement and proof | A native table connects each exception to the action and expected result. |
| What can we approve now? | Outcomes and decision | Separate acceptance from a future comparison of repeat visits and a decision on expansion. |
| Which signal warrants action? | Signal and response | Compare a consistent sample to the threshold and assign the response. |
| What does the rate mean? | Measure definition | Link inputs, exclusions and ownership to a worked calculation. |
| What explains the change? | Explaining a difference | Reconcile the total difference with its components. |
| Which option addresses the baseline? | Baseline and choice | Compare alternatives using the same starting point. |
| What transfers to a new setting? | Comparison and adaptation | Connect observed practice to local changes and owners. |
| What would justify a wider trial? | Idea and pilot | Pair a hypothesis with a measurable decision rule. |

Chat and delegated authors receive relevant, optional structure and transitions. Explicit templates, exclusions, slide limits and edit scope take precedence. Built-in advice works without a database. After approval, new presentations use the latest published example per matching topic. Disabling it restores the previous choice or built-in advice. Pausing suppresses learned suggestions. A normal edit keeps its existing slides. The author never receives another user’s presentation or generated example prose from this library.

## Browser updates with ChatGPT, Codex or Claude

Open **Admin → Settings → Artifacts → Design Library → Template and storyboard studio** as a super-admin. New designs use a separate PostgreSQL catalogue. The 56 built-ins and ten starter examples remain available. Each new ID binds one native rendering recipe to a sequence of two to five slides, with a question, evidence requirement, missing-evidence rule and transition for each step. The sequence also specifies one shared identifier or measure. Use **Keep the visual style** for storyboard-only changes.

1. Choose a starter or a published design. Enter a generic brief and confirm that it contains no client information. **Run CHAMP now** requests a draft without waiting for weekly demand. The existing pause, pilot approval, pricing and budget controls apply. The manual brief goes only to the configured model calls, never to public search. The job drops the brief when it finishes or expires.
2. To work in a separate ChatGPT, Codex or Claude conversation, select **Export for ChatGPT or Claude**. The download contains only controlled definitions, available template names and editing instructions. Attach it and ask for the revised template object. For example, ask “Keep the solution overview. Add a transaction, a recovery scenario and a deployment decision. Link the steps with one case ID. Return only the revised template JSON.” The file contains no credentials or permission to publish.
3. Choose **Import a revised definition** in the same starting template, upload or paste the JSON, enter the review brief and run CHAMP. Imports skip Tavily and model authoring. The configured vision reviewer still needs an active, priced API model and credentials. The server rejects unsupported fields, bad versions, bindings and recipes. Explicitly select storyboard-only mode if the style should remain unchanged.
4. Inspect the before and after slides, the story questions, links, review scores, costs and editable PowerPoint. The slides use fictional built-in examples. Speaker notes include the question, evidence and transition. Reject a weak draft. **Approve and publish** makes the version available to new work under the rollout settings. The gallery also offers disable and restore controls. New catalogue entries never self-publish.

Weekly and manual runs share one queue. Subject to consent and recurring demand, the weekly worker chooses one need and drafts a new template and sequence or revises a published pair. The draft pipeline defaults to OpenAI `gpt-6.3-astra` for authoring and Anthropic `claude-sonnet-4-6` for independent review. Reverse the roles or choose another supported pair in the automation settings. Verify both models, pricing, vision and API credentials after release. Missing capabilities block a run. There is no silent provider substitution. Turn off **Send weekly template and storyboard drafts for approval** to retain the classic weekly workflow described below. Manual work remains available with weekly scheduling off.

The additive migration preserves the existing pilot, organisation consent, pause, cost settings and classic model choices. It enables the new weekly draft mode under the existing master switch. Publication changes future eligible selections. Ordinary edits use the saved template and storyboard versions. The server checks active referenced templates and their versions when publishing and selecting. A disabled or changed dependency suppresses the affected entry until the matching dependency is restored or the design is recreated.

Supported paired regions include headline and detail, claim and evidence, left and right, lead and supporting measures, and activities and deliverables. Their first region can occupy 35–65 percent. The renderer retains control of native objects, readable sizes and safe fallbacks. An entirely new diagram engine, new data field or unsupported geometry still requires code.

## Weekly CHAMP operation

New installations preselect weekly research and prioritise storytelling. The library starts paused, with no organisation opted in and no search price. No paid weekly calls run until the pilot passes, the library is active, a nonzero price and budget are configured and a recurring need qualifies. Existing master switches and model choices are preserved. An organisation administrator can opt the current organisation in. Only new qualifying owned chat presentations contribute. Workspace outputs, shared copies and Private Project chats are excluded. The application checks eligibility again at aggregation, groups inside each organisation and requires at least three distinct decks per story topic within 28 days. Layout improvement requests group by template, density and outcome instead. A revision of the same deck does not count twice. Opting out cascades to the counters. No transcript, customer data, organisation identifier, file or source slide is sent for research. Stored local joins allow rechecking and deletion.

Set the actual USD price per basic Tavily credit and choose two distinct active platform models, one with vision for review. In classic mode, new installations default to `gpt-6.3-astra` for authoring and `gpt-6.2-sol` for independent vision review. Confirm **Run weekly CHAMP research** and **Prioritise new storytelling and visualization examples** in the same panel. Configure platform search and provider credentials using the existing application settings. The application uses the active global model catalog and pricing. No organisation key is required for the global job. The task worker has no model credentials. Its only new duty is to queue a unique Monday slot, by default at 03:00 in America/Nassau. The application polls every 30 seconds unless `DESIGN_LIBRARY_WORKER=false`.

### Classic weekly variations and examples

Each classic run considers one recurring need. Positive cues in the current presentation brief are mapped locally to fixed topic names. Story research rotates among eligible needs, including risk response, delivery results, cost decisions and service handoffs. Tavily receives a generic query. The configured author receives public excerpts and available visual and transition combinations. For a Sol-led workflow, choose GPT-6.2 Sol as the design author and GPT-6.3 Astra as the independent vision reviewer. It drafts a new fictional example with native blocks. The application checks the structure, dimensions, text limits, duplicate content, editable objects and rendered preview. The independent reviewer must pass clarity, accuracy, linkage, readability, originality and safety. The worker rechecks eligibility and model settings before publishing. An accepted example adds a gallery entry and downloadable PowerPoint. Its trusted visual and transition codes inform future prompts. The job history records the decision, sources and model choices. Quarantined examples cannot be activated. Invalid proposals and duplicate combinations are skipped or fail without changing author guidance.

If story research is unchecked or there is no unused eligible combination, the existing layout workflow can run. Its search uses a generic layout query. Public excerpts are untrusted. The author returns only the permitted recipe, heading, spacing, emphasis, split and density fields. No XML, code, copy or external assets can enter the layout. The server validates the definition and renders independent synthetic comparisons. The vision reviewer must prefer the candidate in at least two of three pairs with no losses or regressions. A passing variant becomes the next immutable version of its template. New primitive types still require engineering. Ineligible, unpriced, duplicate and unaffordable runs can skip publication. Review failures are quarantined. Runs, sources, decisions and restore actions appear in the history.

For architecture candidates CHAMP selects the applicable benchmark in `architecture-patterns.ts`. It uses the pattern name in public research and sends its criteria to the author and reviewer. The worker requires the expected layout in all three density tests. It renders a separate synthetic starter as image seven after the three blind pairs. The independent reviewer grades both sides against this reference. A missing grade or a candidate miss at any density prevents publication even if the pairwise score passes. Evidence contains the benchmark key, render digest and per-density grades. The normal usage meter counts the reference image. The worker never sends the supplied sample deck or user chats. Story research retains its separate checks.

### Shared budget

Weekly and on-demand design research share a USD 10 hard cap per Nassau calendar month across participating organisations. A lower administrator limit is respected. Set zero to stop paid calls. A run can start only below USD 7.50 and below the configured limit. A started run can use the entire remaining monthly balance. The scheduler and the app both check the start threshold. Each call locks the budget and counts unsettled reservations in full. The next month starts with a new balance while the previous ledger remains available for audit. The pilot uses local rendering and human votes. Regular deck generation is outside this ledger. Search and model calls are metered. This release makes no image-generation requests for library research. The application counts the submitted multimodal request using OpenAI Responses input tokens or Claude Messages token counting. It reserves input and maximum output, including headroom for Claude estimates. If the endpoint fails or the count is invalid, generation stops before a paid vision request. Unknown usage keeps the reservation. There is no automatic retry of an ambiguous charge.

## Local reproduction

Use the project's Node 20 environment with tsx, installed application dependencies, LibreOffice and the existing fonts. Use a disposable PostgreSQL database for the integration suite. The local tests make no paid calls.

```sh
npx tsx --test src/lib/design-library/*.test.ts src/lib/pptxgen/*.test.ts
npx tsx scripts/test-design-library.cjs /tmp/design-output
npx tsx scripts/design-gallery.cjs /tmp/design-output
npx tsx scripts/benchmark-design-library.cjs /tmp/design-benchmark /path/to/frozen-story.json
DESIGN_TEST_BROWSER=1 DESIGN_TEST_DATABASE_URL=postgresql:///disposable npx tsx scripts/test-design-library-db.cjs
```

The optional frozen benchmark input is the original ten-slide Last Call story. The 50-page PDF test exercises extraction and deterministic slide mapping. The 50-section Markdown test uses the Agent Bot parser. The integration test uses synthetic content and simulated provider decisions. Evaluate a live lower-cost author independently before claiming model quality or paid throughput.
