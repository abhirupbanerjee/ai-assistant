# Connectors

Connect external services (GitHub, Notion, Google Drive, OneDrive) to
your AI assistant workspaces. Each user authenticates with their own account via
OAuth, and the assistant accesses their data with per-user permissions.

## Hosted Notion and authoritative main-chat sources

The legacy REST connector flow below remains distinct from the new, **default-off** hosted capability. Connecting the legacy Notion integration does not authorize hosted Notion MCP or enable writes.

- [Hosted Notion foundation](notion-mcp-foundation.md): separate per-user OAuth/PKCE, encrypted credentials, migrations, feature gates and validation limits.
- [Selected-source main chat](authoritative-kb-readonly.md): explicit Notion pages or Google Drive/OneDrive text-file grants, per-thread source controls, buffered extractive answers and scoped citations. Source selection grants no write permission. Unsupported formats and identities fail explicitly instead of falling back to web, memory or a service account.
- [Notion draft authoring](notion-mcp-foundation.md#draft-authoring): separately granted, exact create/append tasks with durable execution records and readback receipts. General page editing, approval promotion and Proposal KB automation are not implemented by this initial slice.

These paths are not yet production-accepted: live OAuth/catalog, real PostgreSQL concurrency, browser/mobile and standalone runtime checks remain pending. Use the handoffs above for current configuration and limitations; do not infer hosted guarantees from the older microservice descriptions below.

---

## Table of Contents

1. [Overview](#overview)
2. [Supported Connectors](#supported-connectors)
3. [Architecture](#architecture)
4. [Security Model](#security-model)
5. [Token Storage & Encryption](#token-storage--encryption)
6. [Admin Setup](#admin-setup)
7. [User Flow](#user-flow)
8. [Tool Discovery & Auto-Registration](#tool-discovery--auto-registration)
9. [Category Scoping](#category-scoping)
10. [Rate Limiting & Quotas](#rate-limiting--quotas)
11. [Adding a New Connector](#adding-a-new-connector)
12. [Troubleshooting](#troubleshooting)

---

## Overview

Connectors bridge external services into your AI assistant so users can query
their own GitHub repositories, search Notion databases,
read Google Drive files, and more — all from within a chat workspace.

Each connector follows a consistent pattern:

```
User connects account (OAuth) → Token stored encrypted →
  Admin assigns connector to categories → Tools appear in chat →
    LLM calls tools → Connector fetches data with user's permissions
```

Use the per-user flow for personal accounts. The [Drive overlay](../../services/drive-connector/docker-compose.connector.yml) also exposes service-account and app-only configuration. Check the effective identity and provider scopes before enabling tools. Selected-source reads have a separate authorization path.

## Supported Connectors

| Connector | Identity provider | Typical services | Internal port |
| --- | --- | --- | --- |
| Google Drive | Google OAuth | Sheets, Docs, Slides, Drive | 8090 |
| OneDrive and SharePoint | Microsoft Entra ID | OneDrive, Excel, SharePoint | 8090 |
| GitHub | GitHub OAuth | Repositories, issues, pull requests | 8091 |
| Notion REST | Notion OAuth | Pages, databases, search | 8092 |

Available tools depend on [connector registration](../../src/lib/connectors/connector-registry.ts), provider grants and category configuration.

## Architecture

```mermaid
flowchart TD
    subgraph Browser["User Browser"]
        Profile["Profile → Connected Accounts"]
        Chat["Chat Workspace"]
    end

    subgraph App["Next.js App"]
        OAuth["OAuth Routes<br/>start / callback / disconnect"]
        Vault["Vault API<br/>GET /api/connectors/vault/tokens"]
        Registry["Connector Registry<br/>auto-import on startup"]
        FuncAPI["function_api_configs<br/>toolsSchema + endpointMappings"]
        Executor["executeFunction()<br/>bearer + HMAC identity"]
    end

    subgraph DB["PostgreSQL"]
        Accounts["user_connected_accounts<br/>encrypted tokens"]
        Configs["function_api_configs<br/>tool schemas"]
    end

    subgraph Containers["Docker Microservices"]
        Drive["drive-connector :8090"]
        GitHub["github-connector :8091"]
        Notion["notion-connector :8092"]
    end

    Profile -->|"Connect"| OAuth
    OAuth -->|"store encrypted"| Accounts
    Chat -->|"LLM tool call"| Executor
    Executor -->|"bearer + HMAC"| Containers
    Containers -->|"fetch per-user token"| Vault
    Vault -->|"decrypt"| Accounts
    Registry -->|"upsert on startup"| Configs
    FuncAPI -->|"inject into LLM context"| Chat
```

### How a Tool Call Works

1. User sends a message in a workspace assigned to categories with GitHub access
2. LLM sees `github_search_code`, `github_list_repos`, etc. in its tool definitions
3. LLM returns `tool_call: github_search_code(q="auth middleware")`
4. `executeTool("github_search_code", args)` → routes to `functionApiTool.execute()`
5. `executeFunction()` reads `function_api_configs` → finds GitHub Connector config
6. Builds request: `POST http://github-connector:8091/github_search_code` with:
   - `Authorization: Bearer <GITHUB_CONNECTOR_BEARER_TOKEN>` (connector auth)
   - `X-Connector-User-Id: user@example.com` + HMAC signature (identity)
7. GitHub connector verifies HMAC → calls vault → gets user's GitHub token
8. Calls `GET https://api.github.com/search/code?q=...` with user's token
9. Returns results → LLM incorporates into response

---

## Security Model

### Identity Verification

The host app injects signed identity headers on every connector call:

| Header | Value | Purpose |
|---|---|---|
| `X-Connector-User-Id` | User's email | Who is making the request |
| `X-Connector-User-Sig` | HMAC-SHA256(userId, CONNECTOR_HMAC_SECRET) | Prevents spoofing |

The connector verifies the HMAC signature before trusting the identity. This
prevents the LLM from spoofing another user's identity via tool arguments —
the `userId` in the JSON body is stripped when HMAC is configured.

### Token Isolation

- Each user's OAuth tokens are stored in a separate `user_connected_accounts` row
- The vault endpoint verifies HMAC and requires `userId` query param to match the signed header
- Connectors cache tokens in memory only (never persisted to disk)
- Raw tokens are never logged

### Scopes

All connectors request **minimal read-oriented scopes**:

| Connector | Scopes | Access Level |
|---|---|---|
| GitHub | `repo`, `read:org`, `workflow`, `user:email` | Read/write repos, read orgs |
| Notion | Read content, read comments, read user info | Read-only |
| Google Drive | `drive.file`, `spreadsheets`, `documents`, `presentations` | App-created files + shared |
| OneDrive | `Files.Read`, `Files.ReadWrite`, `Sites.Read.All` | Read/write user files |

### Disconnect & Revocation

When a user disconnects:
1. GitHub: token is revoked at the provider via API call
2. Notion: no revocation endpoint — local record deleted (token still valid at Notion, user must revoke manually)
3. Google/Microsoft: refresh token is revoked
4. Local DB row is deleted regardless of revocation outcome

---

## Token Storage & Encryption

### At Rest

Set `DATA_SOURCE_ENCRYPTION_KEY` to an independent 64-character hexadecimal secret before connecting any account. Preserve this key with the protected recovery configuration. The [legacy account store](../../src/lib/db/compat/connected-accounts.ts) uses [safeEncrypt](../../src/lib/encryption.ts), which can store plaintext when the key is absent. Adding the key does not retroactively encrypt those rows. Review legacy connections and reconnect as needed. Strict Drive reads require usable encrypted credentials and explicit grants.

### In Transit

Use HTTPS for provider exchanges. Keep the connector and [vault](../../src/app/api/connectors/vault/tokens/route.ts) on a trusted internal network. Check the shared bearer secret and signed user identity. Treat logs, configuration and in-memory token caches as sensitive. Verify revocation and expiry with the selected connector.

## Admin Setup

### 1. Register OAuth Apps

For each connector you want to enable, register an OAuth application:

| Connector | Registration URL | Callback URL |
|---|---|---|
| GitHub | https://github.com/settings/developers | `{NEXTAUTH_URL}/api/connectors/github/callback` |
| Notion | https://www.notion.so/my-integrations | `{NEXTAUTH_URL}/api/connectors/notion/callback` |
| Google | https://console.cloud.google.com/apis/credentials | `{NEXTAUTH_URL}/api/connectors/google/callback` |
| Microsoft | Azure Portal → App registrations | `{NEXTAUTH_URL}/api/connectors/microsoft/callback` |

### 2. Configure Environment Variables

Use [the environment template](../../.env.example). Generate each independent secret with `openssl rand -hex 32` and save the resulting value in the appropriate environment. Compose does not run command substitutions written in a dotenv file.

- For per-user access configure `CONNECTOR_HMAC_SECRET`, `DATA_SOURCE_ENCRYPTION_KEY` and the internal `APP_BASE_URL`.
- For GitHub set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and `GITHUB_CONNECTOR_BEARER_TOKEN`.
- For Notion REST set `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET` and `NOTION_CONNECTOR_BEARER_TOKEN`.
- For the Drive bridge check `CONNECTOR_BEARER_TOKEN`, the Google or Microsoft registration and the [deployment requirements](../tech/INFRASTRUCTURE.md#start-and-verify).

### 3. Enable Docker Profiles

Add `github` or `notion` to the existing profiles as needed. For example, `COMPOSE_PROFILES=postgres,qdrant,github,notion` enables both alongside the bundled stores. Preserve any other active profiles. Rebuild the selected scope and check connector health.

### 4. Assign Categories

After deployment, go to **Admin → Tools → API**. Each connector auto-registers
as a Function API config (e.g., "GitHub Connector"). Assign it to the categories
(workspaces) where you want those tools available.

---

## User Flow

### Connecting an Account

1. Go to **Profile** (click avatar → Profile)
2. Scroll to **Connected Accounts** section
3. Click **Connect** next to the service you want to link
4. You'll be redirected to the provider's OAuth consent screen
5. Review the requested permissions → **Authorize**
6. Redirected back to Profile with a success message
7. The service now shows as **Connected** with your account name

### Using in Chat

1. Open a workspace that has connector tools assigned
2. Ask questions naturally — the LLM will use connector tools when relevant:
   - "Find open issues labeled 'bug' in my backend repo"
   - "Search my Notion for meeting notes from last week"
   - "What did the team discuss in #general channel yesterday?"
3. The assistant calls the appropriate tools and includes results in its response

### Disconnecting

1. Go to **Profile → Connected Accounts**
2. Click **Disconnect** next to the service
3. The OAuth token is revoked at the provider and deleted locally

---

## Tool Discovery & Auto-Registration

Connector tools are automatically discovered and registered at app startup:

1. `initializeTools()` in [`src/lib/tools.ts`](../../src/lib/tools.ts) calls `syncConnectorTools()`
2. For each provider in [`src/lib/connectors/provider-meta.ts`](../../src/lib/connectors/provider-meta.ts):
   - Pings `GET /health` on the connector container
   - If healthy, fetches `GET /tools` to get OpenAI function schemas
   - Builds `endpointMappings` automatically from tool names
   - Upserts a `function_api_configs` row with `toolsSchema` and credentials
3. Tools appear in the LLM's function definitions for assigned categories

**No manual import needed.** The admin only needs to assign categories.

---

## Category Scoping

Connector tools are scoped to workspace categories via the `function_api_categories`
join table. A superuser can:

1. Go to **Admin → Tools → API**
2. Select a connector config (e.g., "GitHub Connector")
3. Assign it to specific categories
4. Only users in those categories see the connector's tools

This allows:
- An "Engineering" category to have GitHub tools
- A "Research" category to have Notion + Google Drive tools
- A "Management" category to have all connectors

---

## Rate Limiting & Quotas

### Per-User Rate Limits

Since each user connects their own account, rate limits are **per-user** (not shared):

| Connector | Rate Limit | Scope |
|---|---|---|
| GitHub | 5,000 req/hour (authenticated) | Per user token |
| Notion | 3 req/second | Per integration |
| Google Drive | 12,000 req/minute (per user) | Per user token |
| Microsoft Graph | 10,000 req/minute | Per app + user |

This is a significant advantage over shared API keys — one user's heavy usage
does not affect others.

### Connector Timeouts

All connectors have a 30-second default timeout for API calls. This is
configurable via `*_TIMEOUT_MS` env vars.

---

## Adding a New Connector

The connector framework is designed for rapid addition of new services.
See [`services/_connector-template/`](../../services/_connector-template/) for
the reusable scaffolding.

### Steps

1. Copy the template:
   ```bash
   cp -r services/_connector-template services/my-service-connector
   ```

2. Customize:
   - `package.json` → update `name`
   - `src/config.ts` → add service-specific env vars
   - `src/tools.ts` → define 5-12 curated `ToolDef[]` operations
   - `src/ops.ts` → implement each tool calling the external API
   - `src/ops.ts` → set `PROVIDER` constant and add to `VaultProvider` union
   - `src/vault.ts` → add provider to `VaultProvider` union

3. Register in the host app:
   - Add provider to `ConnectedAccountProvider` in [`src/types/connected-accounts.ts`](../../src/types/connected-accounts.ts)
   - Add OAuth routes: `src/app/api/connectors/{provider}/start|c|disconnect/route.ts`
   - Add entry to `CONNECTOR_PROVIDERS` in [`src/lib/connectors/provider-meta.ts`](../../src/lib/connectors/provider-meta.ts)
   - Add to DB constraint in [`src/lib/db/kysely.ts`](../../src/lib/db/kysely.ts)
   - Add to `VALID_PROVIDERS` in [`src/app/api/connectors/vault/tokens/route.ts`](../../src/app/api/connectors/vault/tokens/route.ts)

4. Add Docker Compose service with a profile.

### Files That Never Change

| File | Reason |
|---|---|
| `src/http.ts` | Generic HTTP client — works for any REST API |
| `src/logger.ts` | Structured JSON logger |
| `src/server.ts` | Generic HTTP server with OP_HANDLERS dispatch |

---

## Troubleshooting

### Connector shows "Not connected" but I authorized it

Check server logs: `docker logs policy-bot-app | grep connector`

Common causes:
- `*_CLIENT_ID` / `*_CLIENT_SECRET` not set in `.env`
- Callback URL mismatch between `.env` (`NEXTAUTH_URL`) and OAuth App registration
- DB CHECK constraint failure (provider not in allowed list) — restart after updating `kysely.ts`

### "Connector health check failed" in logs

The connector container isn't running. Check:
- `COMPOSE_PROFILES` includes the connector (e.g., `github`)
- `*_CONNECTOR_BEARER_TOKEN` is set (min 16 chars)
- Container logs: `docker logs policy-bot-github-connector`

### Tools don't appear in chat

1. Verify connector is healthy: `curl http://github-connector:8091/health`
2. Check if `function_api_configs` row exists with correct tools
3. Ensure the workspace's categories are assigned to the connector in Admin → Tools → API

### "RECONNECT_REQUIRED" error in chat

The stored OAuth token is invalid. User should:
1. Go to Profile → Connected Accounts
2. Disconnect the service
3. Reconnect (triggers fresh OAuth flow)
