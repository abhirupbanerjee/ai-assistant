# Prompts, skills and tools

## Choose the right control

| Need | Configure | Check |
| --- | --- | --- |
| Consistent instructions | Global prompt for shared behavior, category prompt for local rules and vocabulary | Ask the same question in two categories. Keep secrets out of prompts. |
| Discoverable examples | Starter prompts with a specific task and expected output | Open a fresh conversation as the intended user. |
| Reusable instructions | A skill triggered by `always`, `category` or `keyword` | Check active state, priority, category restriction, trigger and token budget. |
| Tool selection | A keyword or regex rule, target tool and `suggested`, `preferred` or `required` mode | Test positive, negative and overlapping rules with [routing](../../src/lib/tool-routing.ts). |
| Access | Global and category tool settings, account authorization and applicable approvals | Repeat the test as a user without access. Prompt wording cannot grant permission. |

For example, add a policy skill that says “Give the effective date, quote the relevant section and flag missing evidence.” Restrict it to the policy category. Preview it with “What is the travel allowance?” and an unrelated request. Inspect matched skills before changing priority. An elevated session can send `{"category_ids":[1],"test_message":"What is the travel allowance?"}` to `POST /api/admin/skills/preview` using an actual test category ID.

See [skill fields](../../src/lib/skills/types.ts), [resolution](../../src/lib/skills/resolver.ts) and [seed definitions](../../src/lib/skills/seed.ts). Use `npm run eval:routing:mock` for offline routing checks. Live evaluations can call paid services.

## Chat tool selection and prompt cost

Chat and workspace requests start with the registry after authorization, provider limits, routing and exclusions. The [selector](../../src/lib/chat-tool-selection.ts) can narrow a clear first request to a stable set of tools in registry order. Every shortened list retains `web_search` when authorized. A chart request also offers the chart generator and a local fallback. A knowledge request retains clarification. Naming both `kb_search` and `kb_read` avoids a competing inventory call. If the model needs more capabilities, `load_additional_tools` restores the same permitted catalog once for the rest of that turn. This costs a model round trip. It cannot enable an excluded capability.

The [browser router](../../src/lib/browser/routing.ts) prioritizes Tavily for public research and visitor recommendations such as “What are the best places to visit in Nassau?” Words like “visit” and “browse” alone leave search available. A command such as “Visit https://example.org” stays on the browser route. Shared Desktop tabs, selected-source restrictions and disabled search still prevent public lookups.

A standalone “Do not use tools.” instruction omits tool definitions, including the fallback. Search and retrieval performed by the app before model generation have separate controls. Mixed requests, categories, history-dependent requests, active browser sessions, projects, attachments and delegated work keep their existing routing unless the user explicitly disables tools in chat. The selector does not change tool permissions, provider cache settings or tool execution limits. Set `CHAT_TOOL_SELECTION=off` in the app environment to restore the previous behavior.

When evaluating a change, compare the same questions, model, tools, effort and starting cache state. Record input, reads, writes, outputs, cost, tool arguments, number of model rounds and latency. Test both a fresh prompt and a follow-up. A short prompt may have fewer cache hits and still cost less. Run the selector, tool loop, request budget, cache and provider tests before release.

Keep reusable rules in one place. Reserve global instructions for behavior shared by all requests. Keep task-specific examples in keyword or category skills. The [skill resolver](../../src/lib/skills/resolver.ts) skips a whole prompt when its estimated tokens exceed the remaining budget, while tool routing and source filters can still match. Verify inclusion in the skill preview and check overlapping matches before editing a production skill. Shorten repeated examples before changing mandatory instructions, compliance sections or output requirements. Tool descriptions are also used by the autonomous planner. Preserve admin overrides and verify both planning and execution when shortening them.

## Find a tool

The [registry](../../src/lib/tools.ts) holds the built-in definitions, safety metadata and model requirements. [Implementations](../../src/lib/tools/) define inputs and output handling. Connector and MCP discovery can expand the available set. The model may see only a subset for the current request.

| Task | Tool identifiers | Verify |
| --- | --- | --- |
| Search or read | `web_search`, `web_extract`, `web_crawl`, `web_map`, `youtube` | Source URL, coverage, quotas and recency |
| Use knowledge | `kb_summary`, `kb_search`, `kb_read`, `knowledge_extract`, `compliance_checker` | Scope, original passage and citation |
| Produce files | `doc_gen`, `pptx_gen`, `xlsx_gen` | Download the file, inspect page breaks, [slide layout](../presentation-workflow.md) and totals |
| Build for the web | `html_gen`, `file_to_html`, `site_gen`, `site_project` | Distinguish a page, converted file, static ZIP and [hosted revision](site-hosting.md) |
| Create media | `image_gen`, `chart_gen`, `diagram_gen`, `podcast_gen`, `translation` | Check labels, source values, language and output format |
| Work with structured data | `data_source`, `aggregate_data`, `function_api` | Source filter, credentials, schema, row count and permitted operations |
| Inspect a system | `website_analysis`, `code_analysis`, `load_testing` | Confirm authorized target, revision and timestamp. [Dev audits](../tech/dev-audits.md) have separate controls. |
| Browse | `browser_task_start`, `browser_task_continue` | Check [session permissions](../tech/browser-operations.md), host and handback state |
| Communicate | `share_thread`, `send_email`, `handoff_to_category` | Confirm the audience, content and destination before proceeding |

For a new tool, define the schema and executor, register metadata and defaults, enforce authorization at execution, and specify whether the result ends the turn. Test malformed input, missing credentials, denial, retries and output retrieval. For delegation also check the [agent allowlist](agent-templates.md) and [autonomous approvals](autonomous-mode.md).

## Searches per chat turn

Under **Admin → Tools → Web & Search → Web Search**, set each search allowance to an integer from 1 to 50. Each user message starts one shared allowance. Retries and specialist revisions draw from the same balance. Tool Call Limits, provider restrictions, model call limits and token budgets still apply.

| Profile | Default searches | Review after | Default with two team revisions, by stage |
| --- | ---: | ---: | --- |
| Quick | 3 | 2 | 1 → 1 → 2 → 3 |
| Standard | 10 | 5 | 7 → 8 → 9 → 10 |
| Comparative / Deep | 24 | 8 | 12 → 16 → 20 → 24 |

The stage numbers are cumulative ceilings for the initial pass, each revision and the writer. Each remaining revision and final verification get one sixth of the allowance rounded down, with a minimum of one when possible. The first lookup always remains available. Unused searches carry forward. The writer can use the entire remaining balance even if the team skips a revision. For a request that only switches retrieval methods, the maximum is two.

OECD and multi-nation research prompts use Comparative. After the review threshold, each batch allows up to two targeted searches for missing coverage, conflicting sources or weak evidence. Web Extract batches and results per query have their own controls. If a Chat website map fails or exceeds 15 seconds, the tool reports the failure and can return earlier search links for the same site and path. It does not start a new search automatically.

The previous default of 12 searches migrates to the new profile defaults. A lower legacy limit continues to restrict each profile until an administrator sets that profile explicitly. No database migration is required.

## Slash commands

Type `/` at the start of a message to see commands and aliases enabled on this installation. Select a suggestion and describe the content. A shortcut suggests an approach. It cannot grant access to a disabled tool.

| Example | Expected result |
| --- | --- |
| `/pdf Summarize the attached policy in one page` | A formatted document |
| `/slide Present the main findings in five slides` | A PowerPoint file |
| `/sheet Show the monthly totals and percentage changes` | A workbook |
| `/html Build a filterable table from these rows` | An HTML artifact |

Go to **Admin → Agents → Commands** or **Admin → Settings → Commands**. Check the [command store](../../src/lib/db/compat/slash-commands.ts) and [admin registry](../../src/components/admin/SlashCommandsTab.tsx) before adding an alias. Test a direct command, an ordinary message and a request with conflicting intent.
