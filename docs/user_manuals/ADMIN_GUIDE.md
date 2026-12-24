# Administration and access

Use this guide after [deployment](../tech/INFRASTRUCTURE.md). Start with a test organization and a nonprivileged account. Verify changes after reloading the page and again as the intended user.

## Sign-in and roles

| Role | Entry point | Responsibility |
| --- | --- | --- |
| User | `/chat` | Work with accessible categories, conversations and personal files. |
| Superuser | `/superuser` | Manage assigned categories and permitted subscriptions, documents, prompts and overrides. |
| Admin | `/admin` | Manage application settings and users within the scope permitted by each operation. |
| Super Admin | `/admin` | Administer organizations globally, review global credential audits and platform-managed costs. |

Organization roles (`org_admin` and `member`) are separate from application roles. Global authority does not create a membership row. Check explicit assignments when choosing owners and reviewers. An organization administrator can manage the organization's own credentials and associated BYOK costs within the allowed scope.

1. Set `NEXTAUTH_URL` to the public origin and use a stable, private `NEXTAUTH_SECRET`. Set `ACCESS_MODE=allowlist` to admit registered users. For domain admission set `ACCESS_MODE=domain` and explicitly list `ALLOWED_DOMAINS`. Keep `AUTH_DISABLED` unset in production.
2. At initialization, [the user store](../../src/lib/db/compat/users.ts) creates or promotes every address in `ADMIN_EMAILS` to `super_admin`. Only the first address receives `CREDENTIALS_ADMIN_PASSWORD`, and only if it has no existing password hash. To revoke authority, remove the address from the environment and review its persisted role and memberships. Changing the bootstrap password does not reset an existing password.
3. For Google configure `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. For Microsoft configure `AZURE_AD_CLIENT_ID`, `AZURE_AD_CLIENT_SECRET` and `AZURE_AD_TENANT_ID`. Register the sign-in callback under `/api/auth/callback/google` or `/api/auth/callback/azure-ad` at the public origin. Connector callbacks are separate.
4. Test login and logout in a separate session before disabling credentials. If denied, check the exact email, domain or allowlist, provider callback, proxy origin and [authentication options](../../src/lib/auth-options.ts). Keep a verified administrative login available during changes.

## Configure a workspace

1. **Organizations and Users** — Check the active scope, memberships, role and credential mode. For platform-managed or organization-provided keys follow [AI and API setup](../tech/AI-API-Setup-Redesign.md). Verify a capability before enabling a dependent feature. Keep provider secrets out of prompts and screenshots.
2. **Categories** — Define the audience, assign managers and subscribe the intended users. Upload a small document with a unique test phrase. Wait for indexing, then check the citation with an authorized account and verify isolation with a second account.
3. **Prompts and Skills** — Give the category a concise purpose and a starter question. Preview [skill matching and tool routing](../features/Tools.md) with positive and negative examples before widening scope.
4. **Models and Tools** — Enable a [route and model](../features/LLM.md). Check the active default after changing routes. Test chat, retrieval, speech and generation independently. For an external service, confirm the data it will receive and its access scope.
5. **Browser** — Check Cloud or Desktop permissions, allowed hosts, daily limits, screenshots and worker health. [Champ](../tech/champ.md) scheduling and [Dev](../tech/dev.md) execution have independent controls. Test each enabled operation and its denial case.
6. **Workspaces and Agents** — Open **Agents → Agent Bots** for external jobs or **Agents → Agent Registry** to manage [agents, teams and commands](../features/agent-registry.md). Use a [workspace](../features/workspace-chatbot.md) for an interactive audience. Use an [Agent Bot](../features/agent-bot.md) for a versioned API. Internal [agent templates](../features/agent-templates.md) control delegation.

## Superuser workflow

In `/superuser`, check **Categories** for assigned management rights. A subscription alone grants no management rights. Use **Users** to review access and **Documents** to upload or replace material in the intended category. Confirm the new version is searchable before retiring a prior source.

Review **Prompts**, **Skills** and **Tools** in that category. Record inherited settings before overriding them. Test an unrelated category for unintended changes. If an action is unavailable, check assignment, quota and global policy with an administrator. Grant only the access needed for the task.

## Retention and recovery

| Chat group | Default inactivity threshold | Action |
| --- | --- | --- |
| Uncategorized | 30 days | Review and select eligible conversations manually. |
| Categorized | 180 days | Automatic cleanup starts disabled. Review the impact before enabling it. |

[Policy defaults](../../src/lib/retention-policy.ts) protect pins and enable seven-day warnings. Enabling automation, shortening the categorized period or removing pin protection while enabled starts a seven-day grace period. Inactivity includes messages, uploads, outputs and related task and browser activity. See the [eligibility and audit logic](../../src/lib/chat-retention.ts) for exclusions.

In **Admin → Settings → Chat Retention**, select the scope, preview affected and protected counts, save, then reload and inspect the audit. Pausing automation cannot restore deleted records. Browser history, Dev review records, retained project copies and generated files have separate lifecycles. Follow the [restore procedure](../tech/INFRASTRUCTURE.md#upgrade-and-recovery) before a bulk change.

## Diagnose common failures

| Symptom | First checks |
| --- | --- |
| A model disappeared | Enabled route, active catalog, thread selection, capability binding and provider verification. |
| No useful citations | Category subscription, source processing, active index and [retrieval](../features/RAG.md). |
| A browser is online but reads fail | Compare the host in the app and worker policies. Test the actual URL and read the failure reason. |
| A scheduled job stays queued | Check migrations, background profile, task-worker heartbeat, limits and the saved schedule. |
| Unexpected spend | Compare model usage, provider billing and organization scope. Browser cost reservations are estimates. |
