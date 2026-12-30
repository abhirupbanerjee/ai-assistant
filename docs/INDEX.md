# AI Assistant documentation

Start with the [README](../README.md) to run the application locally. These guides describe the repository as reviewed on 17 December 2026. Check the active deployment, permissions and feature switches before relying on an optional capability.

## Use the application

| I want to… | Guide |
| --- | --- |
| Ask questions, use files or install the app | [User guide](user_manuals/USER_GUIDE.md) |
| Assign an agent or team, configure Auto fallback or review usage | [Agent Registry](features/agent-registry.md) |
| Continue a private project across chats | [Projects, evidence and preview tests](features/projects.md) |
| Monitor a public page or schedule a comparison | [Champ and background tasks](tech/champ.md) |
| Inspect a revision or prepare a change | [Dev](tech/dev.md) and [review submissions](features/dev-reviews.md) |
| Build and deploy a website | [Hosted Sites](features/site-hosting.md) and [Pocket Notes build example](examples/pocket-notes.build.json) |
| Review generated files and configure reviewers | [Artifact review](features/artifact-review.md) |
| Create a presentation or check editable diagrams | [Presentation workflow](presentation-workflow.md) |

## Administer and operate

| Area | Guides |
| --- | --- |
| Roles, sign-in, category management and retention | [Administrator and superuser guide](user_manuals/ADMIN_GUIDE.md) |
| Installation, upgrades, backup and recovery | [Infrastructure](tech/INFRASTRUCTURE.md) |
| Application architecture, schema, storage and scaling | [Data and capacity](tech/DB-techstack.md) |
| Organizations, provider keys and tenancy rollout | [AI and API setup](tech/AI-API-Setup-Redesign.md) |
| Chat models, routes, Auto and local inference | [Model setup](features/LLM.md) |
| Ingestion, citations and index changes | [Retrieval](features/RAG.md) |
| Browser access and sign-in | [Operations, supervision and takeover](tech/browser-operations.md) and [saved cloud profiles](tech/cloud-profiles.md) |
| Dev execution and measurements | [Desktop and cloud environments](tech/dev-environments.md) and [audits and performance](tech/dev-audits.md) |

## Configure and integrate

| Area | Guides |
| --- | --- |
| Prompts, skills, commands and routing | [Tools](features/Tools.md) and [AI-driven tool selection proposal](tech/ai-driven-tool-selection.md) |
| Multi-step plans and delegation | [Autonomous mode](features/autonomous-mode.md) and [agent templates](features/agent-templates.md) |
| External chat and programmatic jobs | [Workspace chatbots](features/workspace-chatbot.md) and [Agent Bots](features/agent-bot.md) |
| HTTP interfaces | [Integration guide](API/API_SPECIFICATION.md) and [OpenAPI subset](API/openapi.yaml) |
| Accounts and external content | [Connectors](features/connectors.md), [selected sources](features/authoritative-kb-readonly.md) and [hosted Notion](features/notion-mcp-foundation.md) |

## Historical evidence and proposals

- [Mobile Chat continuity](tech/chat-agent-background-recovery.md) covers screen lock, app switching and automatic progress recovery for prompts, agents and teams.
- [BFIU implementation plan](tech/bfiu-implementation-plan.md) covers shared project context, editable architecture presentations, iterative file reviews, Site verification and exports to ZIP, GitHub, Google Drive and OneDrive.
- [May 2026 security audit](tech/Security-Audit.md) records findings for the audited version.
- [Champ monitoring redesign](tech/champ-monitoring-redesign.md) describes proposed work and acceptance criteria.
- [December project review](features/projects.md#evidence-from-17-december-2026) includes local tests. Compare the [production baseline](project-production-browser-review-2026-12-17.md) with the [Compass retest](compass-production-retest-2026-12-17.md).

## Maintain these guides

Update the guide that owns the workflow and link to it from related pages. Keep environment names aligned with [the template](../.env.example), commands with [package scripts](../package.json) and [Make targets](../Makefile), and API methods with [the handlers](../src/app/api/). Keep dated observations separate from setup instructions.
