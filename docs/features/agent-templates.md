# Agent templates

The [Agent Registry](agent-registry.md) starts with 20 agents, including specialists for presentations, podcasts and infographics. A specialist is an agent with a specific area of expertise.

## Template catalog

These defaults come from the [catalogue](../../src/lib/agent-registry/catalogue.ts) and the [registry migration](../../src/lib/agent-registry/migrate.ts). Check **Admin → Agents → Agent Registry → Agents** for current assignments. Existing custom names, model bindings, prompts and tool settings can differ.

| ID | Agent | Role | Default workspaces | Seed tool allowlist |
| --- | --- | --- | --- | --- |
| `tpl-planner` | Lead Orchestrator | planner | Chat, Dev, Sites | — |
| `tpl-executor` | General Executor | executor | Chat | html_gen, image_gen, chart_gen, diagram_gen, doc_gen, pptx_gen, site_gen |
| `tpl-critic` | Independent Quality Reviewer | critic | Chat, Champ, Dev, Sites | — |
| `tpl-researcher` | Research Analyst | researcher | Chat, Champ | web_search, web_extract, kb_summary, kb_search, kb_read, website_analysis, load_testing |
| `tpl-presenter` | Executive Communications Specialist | presenter | Chat, Champ | diagram_gen |
| `tpl-code-executor` | Software Engineer | executor | Chat, Dev | code_analysis, diagram_gen |
| `tpl-code-critic` | Code Reviewer | critic | Chat, Dev, Sites | — |
| `tpl-doc-executor` | Document Specialist | executor | Chat | doc_gen, chart_gen |
| `tpl-doc-critic` | Editorial Reviewer | critic | Chat, Champ | — |
| `tpl-data-executor` | Data & Insights Analyst | executor | Chat, Champ | xlsx_gen, aggregate_data, chart_gen |
| `tpl-pptx-executor` | Presentation Specialist | executor | Chat | pptx_gen, image_gen, chart_gen |
| `tpl-podcast-executor` | Podcast Specialist | executor | Chat | podcast_gen |
| `tpl-infographic-executor` | Infographic Designer | executor | Chat | image_gen |
| `tpl-site-executor` | Website Developer | executor | Chat, Sites | site_gen, html_gen, website_analysis, image_gen, site_project |
| `tpl-html-executor` | Interactive Report Designer | executor | Chat, Sites | html_gen, diagram_gen, chart_gen |
| `tpl-fact-checker` | Fact Checker | critic | Chat, Champ, Sites | — |
| `tpl-business-analyst` | Business Analyst | planner | Chat, Champ, Dev, Sites | — |
| `tpl-solution-architect` | Solution Architect | planner | Chat, Dev, Sites | — |
| `tpl-monitoring-analyst` | Monitoring Analyst | researcher | Champ, Chat | — |
| `tpl-qa-engineer` | QA & Test Engineer | critic | Dev, Sites, Champ | — |

## Teams

Each team reuses agents in a defined order. All members must be eligible for the workspace and request. Review publication status and the current order under **Teams**.

| Team | Default workspaces | Steps |
| --- | --- | --- |
| Deep Research | Chat | Research Analyst → Fact Checker → Executive Communications Specialist |
| Consulting | Chat | Business Analyst → Research Analyst → Independent Quality Reviewer |
| Proposal Development | Chat | Business Analyst → Research Analyst → Solution Architect → Fact Checker |
| Executive Presentation | Chat | Research Analyst → Data & Insights Analyst → Fact Checker → Presentation Specialist |
| Competitive Intelligence | Champ, Chat | Monitoring Analyst → Research Analyst → Data & Insights Analyst |
| Software Development | Dev | Solution Architect → Software Engineer → Code Reviewer → QA & Test Engineer |
| Website Studio | Sites | Business Analyst → Solution Architect → Website Developer → QA & Test Engineer |
| Tender Evaluation | Champ, Chat | Monitoring Analyst → Business Analyst → Fact Checker → Independent Quality Reviewer |

The separate **Research Verification** pilot pairs Research Analyst with Fact Checker for administrator testing.

## Following a Chat team run

The activity panel shows the current specialist, step and revision. Each handover replaces the previous one with a short finding and the next specialist. A return to an earlier step shows the requested correction. When the team finishes, the writer consolidates the findings. The activity panel clears when the response completes.

Open **Agents & teams → Run history** in the original conversation to inspect individual findings and revision reasons. Admin usage reports call and token counts separately. With the default settings, a specialist can make six initial model calls and gains three calls per repeat, up to twelve calls after two revisions. [Search allowances](Tools.md#searches-per-chat-turn) are shared across specialists.

For a presentation, the final note summarizes what was delivered and any material review needs. Check the visible draft status before sharing. Open **Review details** on the attachment to inspect page-level findings. The presentation checker can reuse retrieved public references labelled by country during this turn. Missing evidence still blocks approval.

## Tool permissions

Standalone Chat agents and each team member receive the active category instructions and applicable skills. Categorized chats inherit permitted knowledge and web reads and [reviewed connector operations](../../src/lib/agent-registry/permissions.ts) for GitHub, Drive, Microsoft and Notion. Each connector must be linked to a category in the chat. Disabled tools, unsupported endpoints, writes and conflicting mappings are excluded. A category name alone grants no access.

Presentation, podcast and infographic specialists can submit matching generation requests for host delivery. The host checks the current tool catalog and handles the attachment once the selected run completes. In Dev, agents can check change counts and check statuses for the pinned Git revision. Source text stays local. Champ, Sites and Test lab use supplied evidence. A [command](Tools.md) such as `/slide` requests a format and leaves the chosen agent or team in place.

The [Sites migration](../../src/lib/db/site-hosting-migration.ts) adds `site_project` to the Website Developer allowlist. Hosting still requires separate setup and owner approval. The registry review itself cannot publish a site.

## Configuration and verification

1. Open **Agents → Configure** to select the primary model, Auto fallback, workspaces and token allowance. Describe the expected deliverable, required evidence and how to handle missing information.
2. Use **Model & prompt editor** for the base prompt, category, enabled state and tool permissions. Check model capabilities against [tool requirements](../../src/lib/tools.ts). The [directory](../../src/lib/agent-registry/directory.ts) also checks category, role and workspace eligibility.
3. In **Teams**, choose two to four distinct agents. For example, combine evidence gathering, fact checking and a short executive summary. Review the total allowance and changes to any scheduled work before publishing.
4. In **Commands**, check that the command and its underlying tool are enabled. Follow the [release checks](agent-registry.md#release-checks) to verify draft restoration, authorization, actual model selection, saved results and failure handling.
