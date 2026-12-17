# Agent Templates

## Overview

Agent templates are pre-seeded, category-agnostic agents in the Agent Registry that provide domain-specialized execution and review capabilities. They are exposed as OpenAI function tools via the `agent__<id>` naming convention, allowing the LLM to delegate tasks to specialized sub-agents.

## Template catalog

These are seed and migration values. Check the persisted configuration, category and enabled tools before relying on a template. The [Sites migration](../../src/lib/db/site-hosting-migration.ts) adds `site_project` to the site executor. Hosting still requires separate setup and owner approval.

| ID | Name | Role | Tools | Model |
|---|---|---|---|---|
| `tpl-planner` | Planner (template) | planner | — | default |
| `tpl-executor` | Executor (template) | executor | html_gen, image_gen, chart_gen, diagram_gen, doc_gen, pptx_gen, site_gen | default |
| `tpl-critic` | Critic (template) | critic | — | default |
| `tpl-researcher` | Researcher (template) | researcher | web_search, web_extract, kb_summary, kb_search, kb_read, website_analysis, load_testing | default |
| `tpl-presenter` | Presenter (template) | presenter | diagram_gen | default |
| `tpl-code-executor` | Code Executor (template) | executor | code_analysis, diagram_gen | default |
| `tpl-code-critic` | Code Critic (template) | critic | — | default |
| `tpl-doc-executor` | Document Executor (template) | executor | doc_gen, chart_gen | default |
| `tpl-doc-critic` | Document Critic (template) | critic | — | default |
| `tpl-data-executor` | Data Analyst Executor (template) | executor | xlsx_gen, aggregate_data, chart_gen | default |
| `tpl-pptx-executor` | Presentation Executor (template) | executor | pptx_gen, image_gen, chart_gen | default |
| `tpl-site-executor` | Web Builder Executor (template) | executor | site_gen, html_gen, website_analysis, image_gen, site_project | default |
| `tpl-html-executor` | HTML Executor (template) | executor | html_gen, diagram_gen, chart_gen | default |

## Best Practices

### 1. Allowlist = Intersection, Not Denylist

An empty `toolAllowlist` (`[]`) means the agent has **zero tools**. List only the tools the agent should autonomously invoke. The invoker enforces this as an intersection: every `AVAILABLE_TOOLS` key not in the allowlist is excluded. See [`invoker.ts`](../../src/lib/agent-registry/invoker.ts).

### 2. Prefer Focused Executors (2–4 Tools)

More tools dilute LLM selection accuracy. Each executor should target a specific deliverable type:
- **Code Executor:** `code_analysis` + `diagram_gen`
- **Document Executor:** `doc_gen` + `chart_gen`
- **Data Executor:** `xlsx_gen` + `aggregate_data` + `chart_gen`

### 3. Pair Heavy Tools With a Bound Model

Tools marked `subagentSafe: false` (heavy artifact generators like `doc_gen`, `pptx_gen`, `site_gen`, `html_gen`, `xlsx_gen`, `image_gen`, `podcast_gen`) need a capable model. When adding these tools to an agent's allowlist:

- Bind a specific `model_id` that satisfies the tool's `modelRequirements` (large context window, instruction following, code quality).
- The admin UI shows warnings when heavy tools are selected without a bound model.
- Tools with `subagentSafe: null` (youtube, share_thread, send_email, compliance_checker) have no safety opinion — treat as neutral.

### 4. System Prompts: Name the Deliverable, Tools, and Quality Gate

The auto-generated tool description from [`buildToolDefinition()`](../../src/lib/agent-registry/agent-tools.ts) handles LLM discovery. The system prompt handles execution quality. Each prompt should:

1. **Name the role and deliverable type** (e.g., "You are a Code Executor. You produce a code-quality analysis artifact.")
2. **List tool usage** (e.g., "Use code_analysis for SonarCloud metrics, diagram_gen for architecture visuals.")
3. **Set a quality gate** (e.g., "Confidence < 0.7 if metrics are stale.")
4. **Reference the output contract** — the JSON envelope enforced by [`invoker.ts`](../../src/lib/agent-registry/invoker.ts).

### 5. Every Executor Gets a Paired Critic

Critics are domain-specific, not generic:
- **Code Critic** reviews security hotspots, false-positive severity, architecture context.
- **Document Critic** reviews structural completeness, unsupported claims, chart-text alignment.
- **Generic Critic** (`tpl-critic`) serves as fallback for uncategorized executors.

### 6. Global vs. Category-Scoped Templates

- **Global templates** (`category_id = NULL`) are available in all categories.
- **Category-scoped agents** (`category_id` set) only appear in their assigned category.
- Both coexist via [`getAgentsForCategory()`](../../src/lib/db/compat/agents.ts), which returns category agents first, then global templates.

### 7. MAX_AGENT_TOOLS Cap

[`MAX_AGENT_TOOLS = 12`](../../src/lib/agent-registry/agent-tools.ts) caps how many agent-tools appear in a single request. The seed catalog exceeds this cap. Inspect which agents were selected for the current category and role families.

### 8. Idempotent Seeds

See [PostgreSQL startup migrations](../../src/lib/db/kysely.ts) for idempotent seed inserts and additive allowlist updates. Review existing customizations after an upgrade.

### 9. Output JSON Envelope

The invoker enforces a JSON contract envelope at [`invoker.ts`](../../src/lib/agent-registry/invoker.ts). System prompts should reference it ("Return an artifact, a confidence score (0-1), and a suggested_next action") but not redefine it.

### 10. Verification

- Run `npm run type-check`, `npm run lint` and `npx tsx --test src/lib/agent-registry/admin-validation.test.ts`.
- Manual smoke tests: Admin → Settings → Agent Registry → verify templates load with correct allowlists; chat → verify `agent__tpl-*` tools appear.

## Tool permissions

Consult the [registry](../../src/lib/tools.ts) for `subagentSafe` and model requirements. A template is a starting configuration. An allowed tool can still require approval, a credential or an enabled feature. Verify the actual invocation and denial paths with the intended account. See the [tool catalog](Tools.md#find-a-tool) for the current identifiers.

## Model Binding Guidance

When creating or editing an agent:

1. **Heavy tools** (`subagentSafe: false`) — bind a specific model with sufficient context window and instruction-following capability.
2. **32k context tools** (`code_analysis`) — bind a model with `max_input_tokens >= 32000`.
3. **Code-quality tools** (`code_analysis`, `diagram_gen`, `xlsx_gen`, `html_gen`, `site_gen`) — bind a model with strong code generation capability.
4. **Instruction-following tools** (`doc_gen`, `pptx_gen`) — bind a model that reliably follows complex formatting instructions.

The admin UI and API both provide soft warnings when tool requirements may exceed the bound model's capabilities. These are guidance, not hard blocks.
