# API integration guide

Use the [OpenAPI 3 specification](openapi.yaml) for selected request and response schemas. It covers part of the application. The [route tree](../../src/app/api/) defines the methods and authorization checks for this checkout. A route can exist while the corresponding feature is disabled.

## Choose an interface

| Caller | Interface | Authorization |
| --- | --- | --- |
| Signed-in application | Chat, threads, projects, administration | NextAuth session plus resource-specific checks. Some handlers require the same origin and additional request headers. |
| External system | [Agent Bot](../features/agent-bot.md) invocation, jobs and downloads | Bot-specific bearer key on a trusted server. Consult the bot's generated schema. |
| Embedded or standalone chat | [Workspace](../features/workspace-chatbot.md) routes under `/api/w/{slug}` | Workspace configuration, origin and session controls. |
| Public branding | `GET /api/branding` | Public configuration. |

Use the installation origin plus `/api` once. Examples below include the prefix. Keep session cookies in the browser. The [cookie name](../../src/lib/auth-cookie.ts) varies with hosted Sites. Never embed a bot key in a public page.

## Chat and model selection

For an existing application session, use same-origin requests. This example reads the available catalog without creating a conversation.

```js
const response = await fetch('/api/models', { credentials: 'same-origin' })
if (!response.ok) throw new Error(`Catalog request failed (${response.status})`)
const { models } = await response.json()
console.table(models.map(({ id, strictSourceCompatible }) => ({ id, strictSourceCompatible })))
```

1. [Create a thread](../../src/app/api/threads/route.ts) with `POST /api/threads` and an optional body such as `{"title":"Policy review","selectedModel":"auto"}`. Keep the returned thread ID. List threads with `GET /api/threads?limit=20&offset=0`.
2. [Inspect the selection](../../src/app/api/threads/%5BthreadId%5D/model/route.ts) with `GET /api/threads/{threadId}/model`. Check `effectiveModelValid`. PATCH the same URL with `{"modelId":null}` to inherit the default or supply an eligible ID. See [Auto selection](../features/LLM.md#understand-auto).
3. Send JSON with `threadId` and `message` to [POST /api/chat](../../src/app/api/chat/route.ts) for a single response or [POST /api/chat/stream](../../src/app/api/chat/stream/route.ts) for an event stream. Check HTTP status before decoding. Buffer incomplete event frames across network reads.
4. After a disconnect, reload the thread before retrying. The message or a tool action may already have been saved.

## Agent Bot jobs

Open `/docs/agent-bots/{slug}` on your installation for the bot-specific OpenAPI, Markdown and Postman downloads. Match `input` to the selected bot version. For example, a bot accepting a text field named `topic` can be invoked from a trusted backend with the following request.

```sh
curl --fail-with-body --silent --show-error \
  -H "Authorization: Bearer ${AGENT_BOT_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data '{"input":{"topic":"Leave policy"},"async":true}' \
  "${APP_ORIGIN}/api/agent-bots/${BOT_SLUG}/invoke"
```

A successful asynchronous [invocation](../../src/app/api/agent-bots/%5Bslug%5D/invoke/route.ts) returns HTTP 202 with `jobId` and `status`. Poll `GET /api/agent-bots/{slug}/jobs/{jobId}` with the same authorization. On completion, use the returned output identifiers for downloads. Avoid resubmitting while a job is pending.

## Application routes outside the main schema

| Route | Purpose |
| --- | --- |
| [GET and POST /api/projects](../../src/app/api/projects/route.ts) | Project inventory and owner actions |
| [GET and POST /api/champ](../../src/app/api/champ/route.ts) | My Day, reports, URL tests and responsibility changes |
| [GET and POST /api/task-runs](../../src/app/api/task-runs/route.ts) | Background task state and actions |
| [GET and POST /api/dev](../../src/app/api/dev/route.ts) | Dev catalog and scoped actions |
| [POST /api/dev/reviews](../../src/app/api/dev/reviews/route.ts) | Review projects, submissions and decisions |
| [GET and POST /api/admin/browser](../../src/app/api/admin/browser/route.ts) | Browser operations and policy |
| [GET and POST /api/admin/settings/chat-retention](../../src/app/api/admin/settings/chat-retention/route.ts) | Policy, impact and audit |
| [Website owner API](../../src/app/api/user/sites/route.ts) | [Site lifecycle and revision checks](../features/site-hosting.md) |

## Handle errors

Inspect the status and route-specific body. For a 400 or 422, correct the payload. For a 401, reauthenticate with the appropriate identity. For a 403 or 404, verify ownership, permissions, feature gates and identifiers. For a 409, reload the current revision or policy. Respect retry headers on a 429. On a server or network error, check the stored outcome before retrying a write. Log request IDs and times without cookies, keys or private content.
