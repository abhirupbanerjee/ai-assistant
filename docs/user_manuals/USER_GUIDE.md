# Using AI Assistant

Sign in at `/auth/signin` with a method offered by your organization. If you see Access Denied, confirm the email and organization with an administrator. Open `/help` for in-app guidance. Available tools, models and workspaces vary by account.

## Ask a question with evidence

1. Start a chat at `/chat`. Choose the category that contains the relevant material. Check the active organization before uploading a file or connecting an account.
2. Pick **Auto** or an available model. If Send is disabled, check for a retired selection or an empty model list. Selected-source questions may require a compatible named model.
3. Attach a file and wait for processing. Try “Using only the attached report, compare Q1 and Q2. Cite each source sheet and identify any missing inputs.” Check citations and calculated totals against the original.
4. If a source is missing, verify the category, file status and access. For an exact page or remote file, use [selected sources](../features/authoritative-kb-readonly.md) when available. A connector login alone does not select a source.
5. Open the artifact panel to inspect uploads and generated outputs. Download important results and check formatting, formulas and citations. A conversion failure can affect the preview while leaving the original downloadable.

## Continue or share work

- Reopen a thread to continue the same conversation. Give it a specific title. Use [Projects](../features/projects.md) for related conversations and retained files. Confirm what will be copied before deleting an original.
- Before creating a share link, review the included messages and files, choose the audience and expiry offered by the dialog, then test with the intended viewer. Revoke access when finished. Do not share secrets or private connector results.
- Review cleanup notices before the due date. Uncategorized cleanup requires manual selection. Categorized chats can expire under an organization policy. Pin protection depends on that policy.
- Use **Profile** to manage account connections. Disconnecting an external account does not recall previously exported content.

## Choose how to run a task

| Goal | Workflow |
| --- | --- |
| Assign work | Type `@` and select an [agent or team](../features/agent-registry.md). Add a command with `/` if you want a specific tool or format. |
| Generate a file | Type `/` to see configured shortcuts, specify the format, audience and source, then inspect the result. For slides see [presentation workflows](../presentation-workflow.md). |
| Dictate a message | If speech is enabled, grant microphone access, record and correct the transcript before sending. |
| Run a multi-step request | Review the [autonomous plan](../features/autonomous-mode.md), cost limits and approval requests. Stop the plan if the scope changes. |
| Sign in privately during a browser session | Use [takeover](../tech/browser-operations.md#private-takeover) and enter credentials directly in the viewer. Check the page before handing control back. |
| Monitor a public page | In [Champ](../tech/champ.md), test the URL and preview the schedule. Check the first report for missing coverage. |
| Review code or a website | Open [Dev](../tech/dev.md), confirm the source revision and record findings. Use [Sites](../features/site-hosting.md) for hosted preview and publication. |

## Install and troubleshoot

Use the browser's install or Add to Home Screen command when available. Installation keeps the same account and permissions. The [service worker](../../public/sw.js) provides an offline fallback. Chat and server-backed files still require a connection.

If controls look stale after an update, finish any unsent work and reload the page. If a tool remains unavailable, record the time, workspace, category, model and displayed error for an administrator. Omit private prompts, tokens and signed URLs.
