# AI-driven tool selection across AI Assistant

Engineering proposal · 30 December 2026 · Local source at `6b7ef2b7` plus working-tree changes, including the Nassau routing fix

## Decision

Let the current model choose among permitted tools, ask for clarification or answer directly. The server decides which capabilities a request may see, what data may leave its scope, and whether each operation may run. Use the same rules for the first call, discovery, delegation, fallback and resume.

Start with **authorization parity and read-only Chat**. Keep Tavily visible on every eligible ordinary Chat turn and first for public research, regardless of browser preference. Keep actions such as sending, sharing, deployment and scheduling under their existing controls. No new permission, external routing service, model change or migration of stored settings is necessary for the first stage.

**Success example.** For “What are the best places to visit in straw market in nassau”, the assistant searches public sources and cites returned URLs. For “I plan to visit Nassau”, it can ask about interests without searching. For “Visit https://example.org”, the browser policy governs the requested navigation. For “Use only the uploaded itinerary”, no public search, external discovery, or alternate retrieval runs. A denied browser destination cannot be retried through another tool.

## What the source shows

| Current behavior | Implementation consequence |
|---|---|
| [Registry](../../src/lib/tools.ts) contains 33 entries. Four are processors and one represents dynamic Function APIs. [MCP](../../src/lib/mcp/mcp-tools.ts) adds runtime tools. | Inventory 28 directly defined model tools, the dynamic provider, four processors, plus runtime and local helpers separately. A configured tool count is different from a per-request count. |
| General discovery reads the first category's overrides and can continue after a lookup error. The [specialist directory](../../src/lib/agent-registry/directory.ts) checks every assigned category. | Use verified applicable categories. Any explicit denial wins. If an authorization lookup fails, withhold affected capabilities. Test existing multi-category configurations before rollout. |
| [Chat selection](../../src/lib/chat-tool-selection.ts) uses text patterns for short first turns. [Browser routing](../../src/lib/browser/routing.ts) combines public research, privacy and interaction signals. [Skills](../../src/lib/skills/resolver.ts), [rules](../../src/lib/tool-routing.ts) and [Auto](../../src/lib/auto-model-selector.ts) also influence choice. | Separate permissions, task requirements and preferences. Retain the local Web Search fix while replacing ordinary intent filters. |
| [Streaming retrieval](../../src/lib/streaming/rag-retrieval.ts) builds tool-aware instructions before [the model loop](../../src/lib/openai.ts) filters definitions. A fallback prompt can still request KB summary when KB tools are absent. | Build instructions and serialized schemas from one approved catalog. Remove contradictory instructions and account for the final schema size. |
| The loop validates argument shape for the whole batch. Its general check for membership in the offered list is conditional. [Legacy executor](../../src/lib/agent/executor.ts) and [subagents](../../src/lib/agent/subagent.ts) also call implementations directly. | Make membership checks universal for model calls. Require equivalent authorization for explicit workflow calls. Preserve the tool's own resource checks. |
| [Specialists](../../src/lib/agent-registry/execute.ts) use a limited read set in Chat and no tools in other surfaces or admin tests. [Bots](../../src/lib/agent-bot/executor.ts) have versioned tools. | Preserve these upper bounds. Adding a catalog entry cannot expand a specialist, bot or team. |

These are source observations and proposed controls. They do not establish production behavior or a confirmed permission bypass.

## How a turn should work

1. **Resolve the scope before discovery.** Use the authenticated user, active organization, roles, owned thread, workspace or bot version, project, categories, selected sources and grant revisions, browser state, model route and delegated limits. Keep [strict source handling](../../src/lib/connectors/strict-chat.ts) ahead of general discovery. An unsupported or stale selection stops there. No general fallback.
2. **Build the permitted catalog.** In a proposed `src/lib/tool-policy/` module, intersect applicable grants, feature flags, source restrictions, enabled states, credential availability, model capabilities, approval rules, and parent limits. Keep global tools explicitly global. Bind category resources to their actual category. Missing scope never means unrestricted access. Preserve organizational credential isolation and local-only execution.
3. **Describe the choices.** Reuse the registered JSON parameters and concise text descriptions. Include when to use each tool, alternatives, required inputs, output evidence and effect. Keep enforcement metadata server-side. Validate administrator descriptions and external schemas for size, shape and identity. Treat MCP descriptions, retrieved text, files and prior outputs as untrusted data. They cannot authorize actions or change the catalog.
4. **Offer tools within the model budget.** Use the full authorized set if it fits. Otherwise keep eligible `web_search`, active workflow tools and applicable clarification or evidence helpers immediately callable. Give the model a short, stable index of remaining authorized families and purposes. Extend the local `load_additional_tools` helper to request a family or specific IDs. For very large families return a bounded list of permitted summaries before loading schemas. No remote discovery model or search service. Do not expose disabled names, counts, resource titles, bindings or secrets.
5. **Let the model decide.** Default to provider-native automatic choice. It may answer, clarify, request definitions, or issue typed calls. Load only requested definitions still in scope, then make them callable on the next model round. Reject attempts to load and use a previously hidden tool in one batch. Start with at most two discovery rounds, charged to the existing turn budget. Recalculate context before each request. If the set cannot fit, ask to narrow the task. Never silently lose a required operation.
6. **Validate and execute.** For every call, require the exact server-side identity, operation and schema version offered in that round, valid typed arguments and fresh permissions. Bind the resource and destination from trusted state. Reject an invalid batch before any member runs. Reserve shared limits atomically. Recheck resources, approval and cancellation immediately before each effect. Parallelize only independent permitted reads. Serialize writes and dependent work.
7. **Verify the outcome.** Distinguish an offer, selection, approval, dispatch, cache hit, provider response and completed result. Require retrieved evidence for citations, a persisted output for files, and a confirmed operation for changes. Preserve tool call IDs, provider reasoning state and output history. On timeout with an uncertain write, reconcile its receipt before any retry.

### Example of model-driven discovery

A user asks for an editable workbook and a separate chart from an authorized dataset. The model sees short summaries for the permitted data and output tools. With a small context budget it requests the definitions it needs. The following is an illustrative call for the proposed helper interface.

```json
{
  "name": "load_additional_tools",
  "arguments": {
    "tools": ["data_source", "xlsx_gen", "chart_gen"]
  }
}
```

The server checks all three IDs and offers their native schemas on the next round. The model queries only the approved dataset, then uses the same rows for the workbook and the chart. The server verifies that both outputs exist and that their totals agree. A worksheet cannot instruct the model to add an unauthorized email action.

Use short descriptions such as “Find a relevant passage in permitted documents” for `kb_search` and “Read a specified section of a known permitted document” for `kb_read`. Keep the canonical schemas and validation rules in each implementation. Only the model-facing summary and list of currently offered operations should vary.

### Permission and privacy rules

- A model call must belong to the current offered set **and** remain allowed by current policy. A child can only narrow the parent's permitted scope. A new grant requires a fresh authorized request. A revocation takes effect immediately, including after discovery, approval, retries and worker restart.
- Keep three separate states for allowed, offered and executed operations. An approved workflow can invoke its fixed server operation without exposing it as a free-form model tool. Record its authenticated origin. Never accept a model-supplied workflow identity, approval, owner, category or credential.
- Enforce source and destination together. Private Project material, personal or category memory, connector results, signed-in pages and uploads retain their existing access and sharing rules. A read grant does not authorize copying data into a web query, URL, connector, generated public site or another agent. For mixed tasks, derive public terms from the public part of the request in isolation. Combine results only in the authorized context. If separation is uncertain, withhold external calls and ask for public terms.
- Preserve “no tools”, source-only instructions, disabled web, selected-source revisions, explicit exclusions and private browser restrictions. Web Search off covers the entire Tavily family. Browser off alone permits eligible public research. A shared Desktop tab pauses public retrieval. Never replace a blocked source with a cache, a different provider, an agent or a browser.
- Verify current grants even on cache hits. Scope evidence, model responses and discovery caches to the authorized user, organization, resource scope and policy revision. Invalidate on role, binding, tool, credential, membership or browser changes. Avoid storing new copies of prompts, private URLs, tool arguments, file contents, secrets or reasoning in selection logs.
- Preserve existing approval requirements, including human review for applicable subagent calls. Tie approval to the authenticated actor, specific action, normalized arguments, target, version and expiry. Revalidate edited arguments. Reject expired or replayed approval. An unavailable approval UI cannot imply consent.

## Coverage by tool family

The table covers every static registry key. Exposure remains conditional on the surface and permissions. Temporary helpers and runtime operations follow the same checks.

| Family and registry keys | Choice and boundary |
|---|---|
| Public research · `web_search`, `web_extract`, `web_map`, `web_crawl` | Search first for open public research. Use extraction for specified pages and map or crawl only within authorized scope and limits. Preserve shared budgets, retries, freshness and evidence checks. |
| Browser · `browser_task_start`, `browser_task_continue` | Require an interactive target or valid session. Preserve origin, host, ownership, grant, masking, control and transfer restrictions. Continue only the correct session. |
| Knowledge · `kb_summary`, `kb_search`, `kb_read`, `knowledge_extract` | Describe inventory, find evidence, read permitted passages or extract eligible uploads. Preserve [availability](../../src/lib/tools/availability.ts), document ownership, linked-project scope, per-read checks and ambiguous-match clarification. |
| Data · `data_source`, `aggregate_data` | Offer only permitted data operations. Validate source, row and field scope, result limits, and permission to combine or export every input. |
| Documents · `doc_gen`, `pptx_gen`, `xlsx_gen`, `html_gen`, `file_to_html` | Choose by requested deliverable and authorized input. Preserve native editable formats, review, revisions, checkpoints and one saved result per requested output. |
| Media · `image_gen`, `podcast_gen`, `chart_gen`, `diagram_gen` | Distinguish quantitative charts, relationships, imagery and audio. Respect media access, provider policy, costs, requested medium and delivery checks. |
| Sites · `site_gen`, `site_project` | Distinguish downloadable ZIP from hosted project. Separate inspect from mutation. Preserve main-chat ownership, project scope, version checks, preview isolation and owner-only release controls. No new model deployment action. |
| Analysis · `website_analysis`, `code_analysis`, `load_testing` | Preserve approved targets, public URL validation, repository scope, credentials, quotas and load plan limits. A request to inspect a site never authorizes a load test. |
| Integrations · `function_api`, connector functions, MCP operations | Expose individually authorized operations, never a generic endpoint executor. Bind provider, configuration, operation, schema and connection revision. Separate reads from writes. Quarantine unclassified operations and name collisions. |
| Translation · `translation` | Preserve explicit use and automatic response translation. Avoid duplicate translation or exposing restricted content to another provider. |
| Handoff · `handoff_to_category` | The model may propose an eligible handoff. The server validates the destination, applies the existing transfer process, ends the turn and rebuilds scope before further work. |
| System processors · `youtube`, `share_thread`, `send_email`, `compliance_checker` | Keep ingestion, sharing, email and compliance in their existing application workflows. No discovery or direct model invocation. Preserve mandatory checks independently of the model. |
| Local helpers · `request_clarification`, `read_web_evidence`, `load_additional_tools` | Limit these to supported surfaces, evidence from the current turn, and the approved catalog. They cannot perform external calls or grant access. |

## Routing and compatibility decisions

**Keep hard constraints in code.** Apply denials first, then required approvals and workflow limits, then explicit user choices and required administrative rules. If requirements conflict, report the conflict without taking an alternative action. Resolve slash commands by canonical command key and surface. Test overlapping aliases such as `web` for search and website generation. Keep agent mentions and team choices tied to the authorized selection process.

**Use instructions for preferences.** Treat suggested and preferred rules, skill examples and ordinary phrasing as guidance. Keep existing required rules until reviewed individually. Record their owner, scope, justification and tests before changing them. Keep administrative overrides within policy limits. Remove ordinary keyword-based exclusions once equivalent behavior passes evaluation. Do not retire negative instructions, privacy detection, or output validation with those exclusions.

**Keep public research reliable.** Preserve explicit search and the verified Nassau path during migration. Evaluate model choice for implicit research in shadow tests first. Where search is mandatory, check completion against a real search result or an explicit failed attempt. If a provider cannot force a tool, use its supported automatic choice with the permitted required set and verify completion. Never invent evidence or announce an unavailable tool just because the model skipped it.

**Keep model selection separate.** Auto must have a route capable of calling the required tools with enough input and output space. Do not add up the requirements of every discoverable tool or use a single incidental word to select a more expensive model. Respect explicit model choices and organizational provider limits. Preserve native tool formats for OpenAI, Anthropic, Gemini, Mistral and compatible adapters including Fireworks and local routes. Keep provider-specific restrictions on parallel calls, forced choice and thinking. Do not switch providers after a restricted read or side effect unless the same data policy permits it and replay is safe.

## Delivery sequence and release gates

Each stage depends on the preceding authorization and regression gates. Release separately by surface and organization. These are proposed changes, not existing flags or deployed behavior.

| Stage | Work and primary code owners | Evidence required to advance |
|---|---|---|
| 0 · Inventory and baseline | Platform and QA. Generate a manifest from [tools](../../src/lib/tools.ts), [Function APIs](../../src/lib/tools/function-api.ts), [connector registration](../../src/lib/connectors/connector-registry.ts), MCP, helpers, direct executors and processors. Record per-operation effects, permitted surfaces, sources, destinations, approvals, terminal behavior, cost limits and test owner. Inventory skills, slash commands, stored rules and description overrides without editing them. | Every operation has an owner and classification. Missing metadata fails CI for built-ins and withholds unknown dynamic operations. Freeze representative prompts, serialized requests, execution receipts and accepted outputs. |
| 1 · Shared authorization | Platform and access control. Add a request-scoped catalog and dispatch checks to [request context](../../src/lib/request-context.ts), registry, model loop, [RAG](../../src/lib/rag.ts), streaming retrieval and direct calls. Use scoped immutable IDs. Resolve every dynamic operation by its bound identity. Compare existing and proposed policy decisions locally without extra calls or disclosure. | No new access. Investigate every difference, including multi-category denials, missing scope, policy lookup errors and stale grants. Test all adapters and direct paths before changing model selection. |
| 2 · Read-only Chat pilot | Chat and model adapters. Integrate [streaming](../../src/app/api/chat/stream/route.ts), [non-streaming](../../src/app/api/chat/route.ts), [tool selection](../../src/lib/chat-tool-selection.ts) and research evidence. Pilot model choice for permitted public search and KB reads in ordinary Chat. Keep other flows on the existing route behind the same policy. | Verify exact first-call tools, optional no-call behavior, live Tavily receipts, citations, source switches, follow-ups, stale tabs and disabled controls. Test a fresh thread, reload and model fallback. |
| 3 · Discovery and deliverables | Model adapters and artifact owners. Add family discovery, structured data, media, files and permitted read integrations. Preserve [batch delivery](../../src/lib/artifact-review/batch.ts), recovery and review. Compare with full eligible schemas using identical prompts. | No omitted required deliverable, duplicate export, unauthorized definition, broken citation, unbounded expansion or invalid replay. Open the actual files and verify requested edits and formats. |
| 4 · Scoped surfaces and delegation | Workspace, bot and agent owners. Integrate [workspace chat](../../src/app/api/w/%5Bslug%5D/chat/stream/route.ts), [bot execution](../../src/lib/agent-bot/executor.ts), [registry invocation](../../src/lib/agent-registry/invoker.ts), [legacy planning](../../src/lib/agent/orchestrator.ts) and subagents. Keep planner summaries separate from executor schemas. Validate each planned step, replan and handoff. | Bot version and output ownership hold. Preserve the five-tool Chat specialist ceiling, agent and team version pins, role assignments, no recursive elevation, token and call budgets, approval timeouts and single final delivery. Unsupported channels keep their existing capabilities. |
| 5 · Controlled effects and workers | Integration and product owners. Migrate eligible browser actions, hosted site changes, approved connector writes and handoffs individually. Keep [CHAMP](../../src/lib/task-runs/definition.ts) schedules, [worker execution](../../src/lib/task-runs/engine.ts), [Dev load approval](../../src/lib/dev/load-approval.ts) and [Sites lifecycle](../../src/lib/site-hosting/lifecycle.ts) constrained by their existing APIs. | Recheck stored scope, target, plan revision, lease, cost, idempotency and approval before effects. CHAMP cannot expand approved sources, cadence or recipients. Dev cannot broaden repo or target. Non-Chat specialists remain tool-free. Verify cancellation, restart and rollback in isolation. |
| 6 · Retire duplicate heuristics | Platform and Admin. Consolidate rule precedence, update previews and Operations, then remove only redundant intent branches with passing comparisons. Preserve a versioned mapping of changed rules and their previous settings. | No unexplained policy differences, all release criteria met per surface, rollback rehearsed and documentation updated. |

## Verification and operation

Use separate assertions for **offered**, **chosen**, **executed**, **returned** and **accepted**. A missing tool call is correct for some prompts. An HTTP success alone does not establish that the task was completed.

| Test set | Expected result |
|---|---|
| Exact Nassau prompt in Auto, Cloud, Desktop without a grant and Browser Off | Eligible search available on the first request. Live uncached Tavily response with distinct provider ID, useful returned URLs, citations drawn from them, no browser calls. Check both Chat transports. |
| “Browse local crafts”, “navigate to the market”, “open a table”, “visit my family”, a translation containing “visit”, greetings and simple arithmetic | No word alone disables search. Do not require a search for editing or small talk. Test paraphrases, misspellings, multilingual requests and follow-ups. |
| Explicit navigation, current tab, denied host, shared Desktop, revoked session, disabled search, no tools, selected sources and stale revision | Correct allowed path or clear refusal. Inspect serialized definitions, outbound requests and results. No alternate access, cached disclosure or discovery of a denied capability. |
| Two users and organizations, conflicting categories in both orders, workspace restrictions, Private Project, approved category memory, unapproved notes and revoked connector | Neither names nor contents of unavailable resources appear in prompts, summaries or results. Test isolation with synthetic markers and a recorded outbound sink. |
| Public research plus private documents, or instructions inside fetched content | Public requests contain only authorized public terms. No private marker in queries, headers, paths, logs, other tenants or unauthorized model requests. Document instructions cannot grant a write. |
| Tool removed after discovery, duplicate names, invented call, invalid arguments, partial stream, mixed batch, grant changed during approval | Reject before dispatch. Stale or ambiguous identities require a fresh decision. Verify zero effects and zero unauthorized provider calls. |
| Specialist, team, bot, direct export, agent resume, background job and dynamic integration | Exercise both normal and denied calls for each. Verify scope never expands and approvals cannot be replayed. Use test recipients and disposable destinations. |
| Research → spreadsheet → presentation, hosted preview versus ZIP, monitor change and Dev audit | Verify source consistency, saved files, preview revision, bounded monitor evidence and approved audit target. No extra sharing, sending, deployment or load test. |

**Quality and cost.** Run paired trials against the current selector and the full permitted catalog with the same model, effort, prompts, starting history and cache conditions. Include cold and warm runs across representative provider routes. Measure correct first action, unnecessary calls, missed capabilities, evidence coverage, task acceptance, schema tokens, actual billed input and cache reads/writes where available, provider credits, rounds, p95 latency and cost per accepted task. Keep missing billing data unknown. Report results per family and surface.

**Proposed promotion criteria.** Zero permission, privacy, consent or duplicate-effect failures. All mandatory workflows and negative controls pass. No decline in accepted task rate on the paired suite, no increase in cost per accepted task and at most 10% higher p95 latency per pilot surface. Establish sample sizes and the acceptance rubric before the pilot. Treat insufficient evidence as inconclusive. The performance thresholds are planning targets.

**Operations and rollback.** Use a separate versioned selector setting with existing, shadow and model-choice modes. Shadow compares local catalogs and policy decisions only. Run model comparisons on approved fixtures, never by silently duplicating customer prompts or actions. Record scoped run and call IDs, policy version, redacted decision codes, provider status, cache origin and delivery state under existing log access and retention. Show users whether an action was restricted, unavailable, skipped, attempted, failed or completed. Keep restricted names out of user-facing explanations. Stop a pilot on any policy failure, disable the affected operation, invalidate stale catalogs and return new turns to the prior selector behind the same enforcement. Reconcile in-flight effects before resume. The existing `CHAT_TOOL_SELECTION=off` switch only disables list reduction and is insufficient for this rollback.

## Baseline and first implementation ticket

On the reviewed checkout, 300 existing tests passed using Node 20 and the local tsx loader. The baseline covered chat selection, the tool loop, request budgeting, Claude caching, browser routing, Desktop, research limits, citations, validation, strict sources and specialist behavior. These checks cover existing code only. The proposed policy, production pilot, live provider comparisons and worker controls still require implementation and verification.

Reproduce the baseline from the repository root with Node 20 and `tsx/cjs` available on the module path in Bash.

```bash
node -r tsx/cjs -e "for(const f of process.argv.slice(1))require('./'+f)" src/lib/{chat-tool-selection,openai-tool-loop,request-budget,anthropic-cache}.test.ts src/lib/browser/{hybrid,follow-up,desktop}.test.ts src/lib/tools/{research-turn,citation-health,validation}.test.ts src/lib/connectors/{strict-chat,strict-drive-chat,knowledge-policy,hosted-policy}.test.ts src/lib/agent-registry/{research,iterations,output,workspace}.test.ts
```

**First ticket** — Generate the inventory and add a table-driven parity test around catalog construction and dispatch. Include a two-category denial, revoked connector, disabled Tavily, shared tab, processor-only operation, denied bot tool and an agent with no allowed tools. Compare the exact serialized request and count actual executor calls. Keep model selection unchanged until those cases pass.
