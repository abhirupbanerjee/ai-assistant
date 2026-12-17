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

## Slash commands

Type `/` at the start of a message to see commands and aliases enabled on this installation. Select a suggestion and describe the content. A shortcut suggests an approach. It cannot grant access to a disabled tool.

| Example | Expected result |
| --- | --- |
| `/pdf Summarize the attached policy in one page` | A formatted document |
| `/slide Present the main findings in five slides` | A PowerPoint file |
| `/sheet Show the monthly totals and percentage changes` | A workbook |
| `/html Build a filterable table from these rows` | An HTML artifact |

Go to **Admin → Settings → Slash Commands**. Check the [command store](../../src/lib/db/compat/slash-commands.ts) and [admin registry](../../src/components/admin/SlashCommandsTab.tsx) before adding an alias. Test a direct command, an ordinary message and a request with conflicting intent.
