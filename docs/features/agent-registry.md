# Agent Registry

## Agents, teams and commands

| Choice | What it does | Example |
| --- | --- | --- |
| Agent | Performs one role. A specialist is an agent with specific expertise. | Research Analyst compares sources. |
| Team | Runs two to four agents in a published order. An agent can belong to several teams. | Deep Research runs Research Analyst, Fact Checker and Executive Communications Specialist. |
| Command | Requests a tool or format, alone or alongside an agent or team. | `/slide` requests an editable presentation. |

Open **Agents & teams** in a normal Chat composer or type `@` and part of a name. Choose a result to add a green **@ Agent** or **@ Team** chip. For a board presentation, select **Executive Presentation**, then type `/slide` and describe the audience and sources. Check the steps, models and maximum additional tokens before sending.

**Clear selection** removes the agent or team. Removing an indigo command chip removes that command from the message. A suggestion alone starts no model call. The final response uses the original task, authorized evidence, recent conversation context and the agents’ findings.

Multiple typed agent IDs require a published team with those members in that order. Old custom pipeline payloads are rejected. Selected-source conversations and desktop sharing cannot run agents or teams.

A nonempty draft in the main Chat workspace remembers its selection and command text using the existing local draft scope. Reopening a saved draft requires the current selection to be valid. Clear or replace an outdated selection. Sending clears the selection. Later messages require a new choice. The separate legacy mobile component has inline controls and no additional browser storage.

Expand **Agents & teams → Run history** to inspect results after reload. Saved answers retain the individual agent cards. Older conversations have no retroactive receipts. An answer linked to a run does not establish that every suggestion was accepted.

## Admin setup

1. Open **Admin → Agents → Overview**. Check your last ten owned chats in the active organization, ordered by the most recent user request. The summary excludes Champ analyses and test traffic. The larger usage table covers the latest 1,000 registry steps in 30 days across that organization.
2. Select **Agents → Configure** to bind a primary model, change Auto fallback, edit instructions, set the per-step token allowance and choose workspaces. Use **Model & prompt editor** for the base prompt, category, enabled state and allowed tools. Existing agent IDs, bindings and custom prompts survive migration.
3. Leave the primary unbound to inherit the Chat project default or the application default. If neither exists, Auto selects a model. The primary selector requires an active route and a matching legacy model row. A missing credential, route, capability or healthy primary can switch the step to Auto if permitted. A recoverable first-call failure can try one eligible alternative before any recorded output or tool execution. A refusal, access denial, cancellation or partial response stops the step. History shows the configured primary, actual model and fallback reason when applicable.
4. Set **Teams** to draft or published and choose two to four distinct agents in order. Only administrators can publish. Eligibility depends on every step, workspace, role, category, model tier and the Swarm controls. Limited models may serve executor, researcher or presenter roles on a team. Publication does not bypass these checks. Agent Bots and automatic artifact reviews remain separate.
5. **Commands** opens the same command settings as **Admin → Settings → Commands**. Enable the command and its underlying tool.
6. After changing an assignment or team, refresh existing selections and review scheduled briefs. Old versions stop when their permissions or membership no longer match. Use **Usage** for status, measured latency, token counts, cache reads and writes, and recorded provider cost. Missing billing data is unknown. Prices may be partial and the coordinator is billed separately. Token estimates are admission checks, not a fixed invoice guarantee.

The [20 templates](agent-templates.md) include Podcast Specialist and Infographic Designer. Eight teams cover research, consulting, proposals, presentations, competitive intelligence, software, websites and tenders. Research Verification is a separate two-step admin pilot.

## Team revisions and spending limits

In **Admin → Agents → Teams → Edit**, set **Maximum revision rounds** to 0, 1 or 2. Existing and new teams default to 2. Use 0 for a single forward pass. **Token budget per team run** accepts whole numbers from 1,000 to 2,000,000. New teams default to 500,000. Upgrades preserve each saved budget. Select 128K, 250K, 500K, 1M or 2M, or type a custom value. Select **Save version** and refresh affected selections and scheduled Champ briefs.

**Configured** shows the team budget you save. **Effective** shows how much the team can use with the current members. For example, a team set to 500,000 with member limits of 64,000, 128,000 and 64,000 can use up to 256,000. Four agents with allowances of 500,000 each can reach 2,000,000. Changing an agent’s limit affects every team that uses it. Higher budgets can increase spending on scheduled runs.

A completed step advances automatically. A handoff may go only to the next assigned agent. A correction request can return to the current or an earlier step. Without a target it returns one step, or repeats the first step. The target receives the review and prior findings as evidence. The team repeats the remaining steps in order. Only the latest approved findings for each position reach the final writer. For example, a reviewer can send a proposal back to Research Analyst without repeating Business Analyst.

The entire team shares the revision counter and token budget. The effective ceiling is the smaller of the team budget and the sum of the member allowances. Each agent keeps its own cumulative token limit through all revisions. Before each model call, the runner deducts estimated input from the remaining allowance and caps output accordingly. Usage includes model calls following tools. A successful call without usage consumes its full reservation. The runner stops on reported overrun. Provider tokenization can differ from the estimate. The final Chat writer, direct Test lab comparison and separate tool fees are outside this limit.

If a specialist needs clarification, Chat saves its question as an assistant reply, marks the run **Needs input** and skips later steps. Answer in a new turn. Invalid targets and exhausted limits still fail the run. **Usage** shows the requested action, revision, stop reason and budget consumed. In the original Chat, open **Agents & teams → Run history → Review findings** to inspect a validated step and its explanation, even after a later failure. Access requires the current chat owner and an eligible agent. Deleting the original message deletes these saved findings. Organization usage excludes the text. Older runs have no backfill. A new submission starts a separately billed run.

### Model calls per specialist

In **Admin → Agents → Teams → Edit**, choose **Initial calls** (1–12, default 6) and **Additional calls per revision** (0–6, default 3). The preview shows the cumulative allowance at each permitted revision. Saving creates a new team version. Refresh affected selections and scheduled briefs. The upgrade supplies 6 and 3 for existing teams without changing their token or revision limits.

With two revisions, a specialist starts with six calls. The first time it repeats a step its limit rises to nine. The next repeat raises it to twelve. If the first pass used five calls, four are available on the first repeat. Specialists that have yet to run still start with six. Set additional calls to zero to share a fixed allowance across visits, or set revisions to zero to allow only forward progress.

One call means one model request in the specialist loop. Several tools can run from the same model response. The next model request with the tool results counts again. An attempted primary call counts toward the same limit as an Auto fallback. The last available request is reserved for an answer with new tool use disabled. A one-call setting cannot perform web research. Source verification, token budgets and separate tool execution limits still apply. A specialist can stop early or request human review.

**Usage** and **Run history** show the cumulative calls used, the allowance at that step and the remaining calls when the step ended. Older runs lack call counters.

## Specialist output limits

**Agents → Configure** shows the maximum output per model call alongside the total token budget per step. Blank means 4,096 output tokens. The 64,000 default step budget covers input and output across all visits. A standalone agent has six model calls. Team runs use the call limits configured for that team. A model can use at most half the step budget per call. A lower model override, catalogue ceiling, context window or remaining balance reduces that allowance. A larger configured value does not reserve an additional budget. Normal Chat and the final writer keep their own settings.

**Teams → Proposal Development output limits** previews the effect of switching Business Analyst, Research Analyst, Solution Architect and Fact Checker to 16,384 each. Review the listed teams and workspaces, then select **Apply 16,384 to all four agents**. The preset saves all four or none. It leaves their models, fallback policy, step budgets and other agents unchanged. Existing installations keep 4,096 until you opt in. For customized teams, configure the individual agents. To roll back, restore each previous value and refresh affected selections and scheduled briefs.

Review **Usage** for the requested and last effective output ceilings, step totals, elapsed time, finish reason and any failure. A billed incomplete call stops the step. Check the receipt before starting another paid run. Long results stay in the original cards. Handoffs can include marked excerpts with the opening findings, closing issues and a selection of whole source links. Use the full cards for detailed review.

Existing suggestion rules are preserved. In **Teams → Proposal Development → Edit**, use **Add “consulting proposal” suggestion** if the phrase is missing and save the team version. A suggestion still requires explicit selection.

## Model capabilities

Open **Admin → Agents → Model capabilities**. The switch summary shows deployment settings. Actual eligibility also depends on the active organization, role, category, workspace, credentials, tool support and Swarm Control. A published team needs an eligible model for every step.

| Classification | Team roles |
| --- | --- |
| Full | All roles, including planner and critic |
| Limited | Executor, researcher and presenter |
| Unclassified | None. Compatible individual agents can still use the model. |

Super admins can change several classifications together. Review pending rows, then select **Save classifications**. These changes apply across organizations. A stale edit rejects the entire batch. Refresh before retrying. The app records the previous tiers, new tier, administrator ID and time in `agent_capability_history`. It updates matching catalogue and legacy rows together. To reverse a change, select and save the prior tier. Restoring Unclassified excludes that route from team steps.

Use **Agents → Configure** for each primary model and Auto fallback. A primary binding needs a matching legacy entry. For resilience, verify a second eligible route for each role, especially planners and critics. A classification describes team eligibility. It does not grant access, enable a provider, change the default model or verify credentials. Review the models shown on existing selections after changes.

The app process runs Champ analysis. Set `AGENT_REGISTRY_CHAMP=true` for that service and recreate the app to show the selector in eligible responsibilities. The task worker collects evidence. It needs no model credentials. The owner must select and save analysis on the brief, and only complete changed findings can trigger it.

## Other workspaces

- **Champ** lets the owner authorize analysis when previewing and saving a responsibility. Only complete, changed, nonduplicate results enqueue analysis. The app worker checks the schedule, permission, version and report expiry. It uses current findings and a prior authorized report while available. Daily reports may have no prior evidence left within the 24-hour window. Results expire with the report. Analysis has its own token allowance and charges in addition to page checks. It cannot change the schedule, alerts or approvals.
- **Dev** uses the selected revision and file. Only standard messages, sides, line numbers and counts reach the model. Code, paths, export names and the draft objective stay local. A reviewer chooses which findings to add to the change plan. No branch, pull request or review decision is written.
- **Sites** uses the owned draft version and revision, brief, plan, design, requested feedback, changed filenames and recorded preview status. A selected finding opens an editable Chat draft and the private index layout in the artifact panel. The layout is a static snapshot. Interactive checks, approval and publishing stay in Sites.

## Release checks

Compose enables the master switch `AGENT_REGISTRY_ENABLED` and the `_TEAMS`, `_CHAT`, `_DEV` and `_SITES` suffixes by default. Each suffix follows `AGENT_REGISTRY`. Suggestions and scheduled analysis are independently opt-in through `AGENT_REGISTRY_SUGGESTIONS=true` and `AGENT_REGISTRY_CHAMP=true`. To stop routing set the relevant switch to false and recreate the app. Disabling routing preserves receipts. Roll back the app and worker together if reverting the release. Leave the additive tables intact.

Use a disposable local PostgreSQL instance with the usual test user and socket. Run `node -r tsx/cjs scripts/test-agent-registry.cjs` with `TASK_TEST_SOCKET` set to its directory. Run `node scripts/test-agent-picker.cjs`, `node scripts/test-champ.cjs`, `node scripts/test-chat-layout.cjs` and `node scripts/test-phone-chat.cjs` with `TEST_CHROMIUM_PATH` pointing to the test browser.

For the paid pilot use **Test lab** only after authorizing provider spend. Compare all five synthetic cases against Research Analyst, Research Verification and Proposal Development, recording 15 judgments. Each comparison uses a direct control on the first step’s actual model. Findings are evaluated without tools. This measures evidence handling and proposal quality. Separately verify live retrieval, a single export, citations and saved answers using approved staging inputs. Compare first-pass acceptance, unsupported claims, duplicates, median and p95 latency and cost per accepted result. Keep suggestions off until the quality gain justifies added cost and there are no unauthorized calls, duplicate deliveries or skipped steps.
