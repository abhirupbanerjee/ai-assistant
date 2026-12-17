# Hosted Notion connections and authoring

The connection, [selected-source reads](authoritative-kb-readonly.md) and [draft authoring](#draft-authoring) each have separate authorization checks. The first section covers the connection layer.

**Follow-up:** a default-off Notion-only read/binding/main-chat slice is implemented in the [read-only handoff](authoritative-kb-readonly.md), followed by a narrow [task-authorized draft slice](#draft-authoring). The remainder below records the original foundation boundary; its “not implemented” integration notes are historical where those follow-ups explicitly supersede them. Production acceptance, legacy strict hardening and broader authoring workflows remain outstanding.

**2026-10-25: implemented, default-off foundation; not a completed KB, authoritative-answer, or authoring feature.** No live OAuth, provider discovery, identity read, page read, or mutation was performed. The approved [implementation plan](../../plans/notion-authoring-and-authoritative-connectors.md) remains **Phase 0 partial** because live/server acceptance and legacy connector hardening are outstanding.

## Dependencies and compatibility

- Official MCP SDK **1.32.2**, AJV **8.20.0**, standard AJV formats **3.0.1**, exactly pinned in [package.json](../../package.json) and [package-lock.json](../../package-lock.json).
- Tested locally on Node **24.16.0**, with the repository's Next **16.3.6** dependency. The SDK declares Node **>=18**; the existing [Dockerfile](../../Dockerfile) uses Node 20. Docker/Node-20 and standalone-image smoke tests were **not** run.
- SDK and AJV are runtime externals in [next.config.ts](../../next.config.ts). They are statically imported Node packages, not runtime-read assets; no blanket tracing inclusion was added. A standalone build remains an acceptance requirement.
- Public [Notion client documentation](https://developers.notion.com/guides/mcp/build-mcp-client) was re-read. The resource is fixed to the documented **https://mcp.notion.com/mcp**. OAuth issuer and all discovery/authorization/token/registration hosts are conservatively restricted to **https://mcp.notion.com**, with no redirects on server-side HTTP. Actual production metadata has **not** been fetched. If official metadata uses another issuer/host, this implementation refuses it; revalidate the official delegation before changing the allowlist, rather than accepting arbitrary metadata.

## Activation and routes

The [environment template](../../.env.example) documents independent hosted-KB, read-authority and task-write flags. All three default off. Hosted capability also intersects the existing MCP master gate, which retains its legacy default-on-unless-false behavior. Authority/write flags report capability intent only: they do **not** install any chat tools or activate a dispatcher in Phase 0.

OAuth requires PostgreSQL storage, a valid 64-hex encryption key, a fixed application origin, a real signed-in NextAuth session cookie, and an active numeric user/organization scope. Organization selection follows the established membership fallback or explicit super-admin representation; private connector data has no default-organization inference or authentication-disabled shortcut. Legacy SQLite is explicitly unsupported for these stores/routes.

| Route | Interface |
|---|---|
| [POST /api/connectors/notion-mcp/start](../../src/app/api/connectors/notion-mcp/start/route.ts) | Same-origin JSON request. Empty object creates a separately identified connection; optional **connectionId** explicitly reconnects one owned connection. Returns only **connectionId** and **authorizationUrl**. The caller navigates to that URL. No arbitrary endpoint, token, scope or return URL is accepted. |
| [GET /api/connectors/notion-mcp/callback](../../src/app/api/connectors/notion-mcp/callback/route.ts) | Provider callback with state and code, or error. Requires the original session cookie and current active organization. Exchanges once and redirects only to the fixed profile destination. No credentials/provider error bodies in responses. |
| [GET /api/connectors/notion-mcp/status](../../src/app/api/connectors/notion-mcp/status/route.ts) | Returns provider, flag intersection, sanitized owned connections and **executionAvailable: false**. Connection rows expose ID, status, remote IDs, generation, expiry and update time only. Authorization completion is not a claim that strict reads or authoring are available. |
| [POST /api/connectors/notion-mcp/disconnect](../../src/app/api/connectors/notion-mcp/disconnect/route.ts) | Same-origin JSON with **connectionId**. Checks ownership, clears the grant and increments generation. Explicitly reports remote revocation unconfirmed. Registration is retained for reconnect. |

All four reject agent-bot/workspace headers, including empty supplied headers. Responses are private/no-store with no-referrer policy. Mutating requests require an exact trusted Origin; forwarded host headers and user redirect parameters are not used to build the callback. Chunked request bodies are bounded before parsing. Disabled routes return an explicit unavailable code, not a REST or Auto fallback.

## OAuth, encryption, and lifecycle

Implementation: [notion-oauth.ts](../../src/lib/mcp/notion-oauth.ts) and [notion-mcp-routes.ts](../../src/lib/connectors/notion-mcp-routes.ts).

- SDK protected-resource/authorization discovery, dynamic registration, S256 PKCE, authorization-code exchange, and refresh primitives are used. Missing advertised S256 is fatal, unlike the guide's warn-and-proceed example.
- The SDK strips token response extensions. A bounded, server-side clone of the successful token response preserves paired remote user/workspace IDs before the SDK parser strips them. These are trusted only as metadata from the validated TLS token endpoint, **not** from a model/request. Explicit returned audience/issuer mismatches are rejected; the fixed MCP resource indicator is sent during authorization and token exchange. Opaque tokens are not decoded as identity.
- Missing identity produces **identity_unresolved**; no identity is invented from email, REST credentials or an old workspace. No automatic identity tool read is performed. The current strict transport refuses unresolved identity. An existing connection cannot silently reconnect to a different person/workspace; use a separately created connection.
- No expiry means unknown expiry, not permanent authorization. The transport refuses credentials without known usable expiry. A later identity/expiry recovery path must be independently validated.
- Pending state is durable in PostgreSQL, bound to numeric actor/org and a SHA-256 digest of the original NextAuth cookie (including chunked cookies). State consumption locks the row and clears the encrypted verifier/context while retaining a short-lived replay/rate-limit tombstone. Wrong sessions do not consume a valid state. Consumed/expired contexts cannot be replayed. A session-cookie rotation during the consent flow fails closed and requires restarting consent.
- Registration, pending context and token bundles use versioned AES-256-GCM with actor/org/connection/purpose associated data. Missing/malformed keys, plaintext and authentication failures fail closed in every environment. No legacy plaintext migration is needed for this **new** store. Key changes require reconnect unless a future explicit re-encryption operation is implemented.
- Startup limits are serialized per actor/org. At most five starts per minute, five unexpired pending flows and twenty connection records are allowed. Capacity is checked under the same actor/org lock before network work and again before pending-state insertion. Reconnect has a one-minute cooldown. Expired pending rows for that principal are purged on the next start. Global cleanup/abandoned-connection management remains operational work.
- Refresh claims are durable compare-and-update leases scoped to current generation/token revision. Other workers reread instead of refreshing concurrently. Rotation is persisted atomically before releasing credentials. Refresh increments generation as well as token revision, so callers must re-resolve stale scopes/contracts rather than reuse an old catalog/handle.
- An expired refresh lease, missing rotated token, malformed response, invalid grant, timeout or persistence failure becomes reconnect-required. No automatic replay of an uncertain refresh token. This intentionally sacrifices availability rather than rely on a provider grace window. The mocked concurrency test is **not proof of multi-process PostgreSQL behavior**.
- Disconnect/reconnect/refresh fence existing handles. Every provider request and catalog/read result release rechecks current connection generation, membership and organization status. Local disconnect cannot retract an already dispatched request or prove provider-side revocation.

## Exact parent integration interfaces

### Contracts

All public contract timestamps are strings. [hosted-connectors.ts](../../src/types/hosted-connectors.ts) defines:

- [ConnectorPrincipal](../../src/types/hosted-connectors.ts): numeric user and organization.
- [ConnectionScope](../../src/types/hosted-connectors.ts): principal plus connection, generation, remote user/workspace, category and grant revision.
- [SourcePolicy](../../src/types/hosted-connectors.ts): versioned Auto or nonempty Selected sources; Selected cannot enable web and is not a write grant.
- [KnowledgeBindingContract](../../src/types/hosted-connectors.ts): navigation/instruction/template roots, distinct read/draft-write/relation resources, schema hashes, timezone and revision.
- [KnowledgeRunContract](../../src/types/hosted-connectors.ts): immutable binding snapshot, main-chat surface, submission/turn/task, source policy, budgets and expiry.
- [SourceEvidence](../../src/types/hosted-connectors.ts): server-issued source identity, scoped provenance, body/property/metadata/partial coverage, content hash and excerpt.
- [TaskAuthorizationContract](../../src/types/hosted-connectors.ts), [MutationOutcome](../../src/types/hosted-connectors.ts), [MutationReceipt](../../src/types/hosted-connectors.ts): initial draft-only envelope and honest settlement vocabulary. Types and schema do not issue authority or implement a mutation executor.

### Compat stores

Import application DB operations through the existing [compat barrel](../../src/lib/db/compat/index.ts); its unrelated uncommitted exports are preserved.

Connection store:

- [resolveHostedPrincipal()](../../src/lib/db/compat/mcp-connections.ts), [getMcpConnection()](../../src/lib/db/compat/mcp-connections.ts), [listMcpConnections()](../../src/lib/db/compat/mcp-connections.ts).
- [beginMcpConnection()](../../src/lib/db/compat/mcp-connections.ts), [saveMcpRegistration()](../../src/lib/db/compat/mcp-connections.ts), [saveMcpPending()](../../src/lib/db/compat/mcp-connections.ts), [consumeMcpPending()](../../src/lib/db/compat/mcp-connections.ts).
- [persistMcpGrant()](../../src/lib/db/compat/mcp-connections.ts), [claimMcpRefresh()](../../src/lib/db/compat/mcp-connections.ts), [invalidateMcpConnection()](../../src/lib/db/compat/mcp-connections.ts), [connectionSecretContext()](../../src/lib/db/compat/mcp-connections.ts).

Foundation stores, intentionally internal and not exposed as binding/evidence HTTP APIs:

- [createKnowledgeBinding()](../../src/lib/db/compat/knowledge-foundation.ts) / [getKnowledgeBinding()](../../src/lib/db/compat/knowledge-foundation.ts).
- [createKnowledgeRun()](../../src/lib/db/compat/knowledge-foundation.ts) / [getKnowledgeRun()](../../src/lib/db/compat/knowledge-foundation.ts).
- [createChatSourceTurn()](../../src/lib/db/compat/knowledge-foundation.ts) / [getChatSourceTurn()](../../src/lib/db/compat/knowledge-foundation.ts).
- [appendConnectorEvidence()](../../src/lib/db/compat/knowledge-foundation.ts) / [getConnectorEvidence()](../../src/lib/db/compat/knowledge-foundation.ts).
- Read-only [getConnectorTaskAuthorization()](../../src/lib/db/compat/knowledge-foundation.ts) / [getConnectorMutation()](../../src/lib/db/compat/knowledge-foundation.ts). Grant issuance, operation claims and execution are **not implemented**.

These stores enforce actor/org predicates, scope generation, owned thread/turn relationships, JSON bounds and insertion uniqueness. They are **not** proof of remote ancestry, category entitlement, factual grounding or task intent. The parent must build and validate contracts in the server policy/discovery service, not pass client/model JSON to these helpers. Initial binding records are insert-only revision 1; revision/update/reconciliation behavior is deferred. Run submission conflicts are explicit; no overwrite/upsert silently changes an immutable contract. Evidence expiry is enforced on reads and capped at seven days, but scheduled deletion, export/share handling and body-retention policy remain deferred.

### OAuth and SDK handles

- [startNotionOAuth()](../../src/lib/mcp/notion-oauth.ts), [finishNotionOAuth()](../../src/lib/mcp/notion-oauth.ts), [ensureNotionGrant()](../../src/lib/mcp/notion-oauth.ts). Credential-returning helpers are **server-internal only**, never browser DTOs.
- [openNotionConnection()](../../src/lib/mcp/notion-connection.ts) returns a per-operation [NotionConnection](../../src/lib/mcp/notion-connection.ts) handle. Always close it. No global client, bearer installation, credential cache or catalog cache exists.
- Catalog discovery follows real cursors within 32-page / 512-tool / 2-MB budgets, independent of legacy prompt exposure caps. It preserves exact original names, schemas, annotations and metadata. Scoped digest aliases fit 64 characters and are mapped directly, never reverse-parsed. Failed/partial discovery does not leave an executable partial catalog.
- Original input/output schemas are validated with maintained AJV plus standard formats, no remote schema fetching, coercion, default insertion or property removal. Default dialect is JSON Schema 2020-12; explicit draft-07 is supported. Unsupported dialects, unknown validation keywords, unresolved references and formats fail visibly. Provider-specific prompt conversion is not implemented.
- Read dispatch requires [HostedReadAuthorization](../../src/lib/mcp/notion-connection.ts), exact remote tool name, matching immutable scope, argument validation and a server-owned argument authorization callback. This is an **integration seam**, not a safe stand-alone classification engine. The parent must classify operations independently of untrusted annotations, validate roots/references/provenance, and never construct authorization from request/model assertions.
- SDK Streamable HTTP handles JSON and response SSE, protocol negotiation, session echo and cancellation. No hand-written MCP JSON parser is used. Results retain structured content, resources/links, images, errors and metadata; none are automatically factual evidence. No arbitrary resource reader, sampling, elicitation or local roots handler is registered.
- No hosted write dispatcher, result cache, REST fallback, legacy-SSE fallback or uncertain-operation retry exists. Legacy global MCP implementation and configured credentials remain unchanged. Catalog-change notifications are not cached; parent should rediscover on a new handle and handle stale capabilities explicitly.

## Schema and migration

[2026-10-25-hosted-connectors-v1](../../src/lib/db/hosted-connectors-migration.ts) creates eight tables: MCP connections, pending OAuth, knowledge bindings/runs, source turns/evidence, task authorizations and mutation ledger. The migration uses its own PostgreSQL advisory transaction lock and in-transaction version check, not the existing helper's outside-transaction check.

Explicit indexes: **mcp_connection_remote_identity**, **mcp_connection_owner**, **mcp_oauth_pending_expiry**, **connector_evidence_turn**, **connector_evidence_expiry**, **connector_mutations_unsettled**. Unique constraints additionally cover connection/binding/run/turn/authorization composite ownership, run submission, per-thread source submission and per-authorization operation identity. Composite foreign keys prevent cross-owner/org references. Remote uniqueness is per owner/org/resource/person/workspace; legacy REST provider uniqueness is untouched.

The [fresh PostgreSQL schema](../../src/lib/db/schema/postgres.sql) includes the exact hosted DDL and the existing organization prerequisite before tables that reference it. [DB types](../../src/lib/db/db-types.ts) add eight table entries through [hosted table types](../../src/lib/db/hosted-connectors-types.ts), preserving the preexisting workspace type edit. No code-generation command was run.

Hosted stores use the new readiness barrier in [kysely.ts](../../src/lib/db/kysely.ts). Legacy startup hooks re-enter the original factory, so the legacy factory retains its existing early-instance semantics; only hosted callers wait for the complete startup promise. Failed initialization clears/destroys the candidate. This is not a wholesale repair of earlier concurrent migrations or startup hooks.

## Cache/security footprint

[Function API execution](../../src/lib/tools/function-api.ts) no longer reads or writes its old actor-less, case-folded result cache. Caching is disabled for **all Function API operations** until trusted semantic read-only metadata, fully scoped authorization-before-lookup and nested-success validation exist. This deliberately trades cache performance for safety and prevents both mutation and HTTP-success/error-wrapper caching. The separate [connectorDigest()](../../src/lib/connectors/hosted-policy.ts) is sorted-key, case-sensitive SHA-256 and retains array order; it does not change legacy global Redis query semantics.

Existing REST OAuth tokens, permissive development encryption consumers, Notion REST service's 24-hour token cache, Drive service-account fallback and Microsoft app-only fallback are **not repaired here**. The hosted path never reads them and cannot fall back to them. They remain blockers for future strict REST integration, not a reason to claim legacy security completion.

## Validation actually performed

- Focused hosted suites plus existing encryption regressions: **33 tests, 32 passed, 0 failed, 1 skipped**. The skipped test needs a dedicated PostgreSQL test database. All provider/transport requests in executed tests were mocked.
- [Policy/encryption/body bounds tests](../../src/lib/connectors/hosted-policy.test.ts), [route tests](../../src/lib/connectors/notion-mcp-routes.test.ts), [OAuth/refresh tests](../../src/lib/mcp/notion-oauth.test.ts), [SDK wire/catalog tests](../../src/lib/mcp/notion-connection.test.ts), [schema/migration tests](../../src/lib/db/hosted-connectors-migration.test.ts), and unchanged [legacy encryption tests](../../src/lib/encryption.test.ts).
- Type check passed before changes and after implementation. Whitespace/diff check passed.
- Targeted ESLint invocation exited zero but emitted **20 “File ignored because no matching configuration was supplied” warnings**. The repository's [ESLint configuration](../../eslint.config.mjs) contains only ignore configuration, so this is **not a TypeScript lint pass**.
- npm installation reported **52 aggregate dependency vulnerabilities** (2 low, 11 moderate, 33 high, 6 critical). No audit fix or unrelated dependency upgrade was performed; this count is not attributed exclusively to the new dependencies.
- No full application build, standalone smoke, browser flow, real OAuth/identity exchange, full legacy Auto/MCP regression suite, or live PostgreSQL/multi-process lease test was run. No secrets were printed. No files were staged or committed.

The opt-in [PostgreSQL test](../../src/lib/db/hosted-connectors-migration.test.ts) uses only **HOSTED_CONNECTOR_TEST_DATABASE_URL**, never the application database URL or environment-file loading. It creates and drops a randomized schema on that dedicated database, checking concurrent migration, replay, timestamp strings, identity uniqueness, cross-tenant FKs and rollback. It does not run the application's entire legacy startup migration chain.

## Required sequential follow-up

1. Run dedicated PostgreSQL fresh/upgrade/multi-worker tests including real compat queries and startup readiness. Validate the actual official metadata/registration/token response and Node-20/standalone package before enabling OAuth for users. Do not use the supplied fixture for unauthorized smoke reads.
2. Add Connected Accounts integration using the route contract; resolve missing remote identity via separately authorized discovered identity tooling if desired. Add audit events and operational cleanup/connection lifecycle management without logging secrets.
3. Implement validated root/category/grant discovery, binding revisions, immutable per-turn contracts, exact tool classification and source provenance. Then integrate main-chat executor/evidence gates and UI. No personal hosted tools should be added to the global legacy registry.
4. Implement task provenance, authorization creation, mutation claims, per-target serialization and settlement/readback/reconciliation. Ledger tables and types alone do not authorize writes. Disabling future write flags must still permit settlement of dispatched operations; Phase 0 dispatches none.
5. Repair strict REST identity/disconnect/cache boundaries separately before Drive/OneDrive or legacy Notion strict reads. Later agent/workspace/background surfaces remain unsupported.

## 2026-10-26 reconnect-start security correction

[OAuth start preparation](../../src/lib/mcp/notion-oauth.ts) now validates the actor/session and looks up an existing owned connection **before any discovery request**. Metadata discovery/verification, registration or reused-client validation, PKCE generation and authorization-URL validation finish before a working connection changes. Discovery/registration failure creates no pending connection row and does not clear an existing grant.

The [connection start transaction](../../src/lib/db/compat/mcp-connections.ts) atomically persists registration and pending context with the generation advance/grant reset. Pending-save failure rolls back the reset or new connection creation. Reconnect uses the originally observed generation **and token revision** as compare-and-swap conditions; concurrent disconnect/refresh/reconnect cannot be overwritten by stale preparation. A successful explicit reconnect still intentionally invalidates the old grant once all preflight succeeds; callback denial is not a rollback of that explicit reconnect. Foreign IDs fail without provider discovery or an error-status update to another actor's row.

Existing PKCE S256, hashed one-use state, session binding, encrypted context, callback generation fencing and refresh non-replay behavior are retained. Compiled-query transactional tests cover rollback/CAS and one-use stale-generation callbacks; OAuth tests cover metadata/registration failure and foreign IDs. See the [integrated validation and remaining runtime acceptance](authoritative-kb-readonly.md#final-validation-for-this-correction): no live OAuth/provider/database acceptance or new runtime flags were enabled.

## Draft authoring

**2026-10-25: implemented behind default-off gates; mocked-provider validation only. Not a completed authoring/workflow platform.** This extends the [foundation](notion-mcp-foundation.md) and [Notion-only read path](authoritative-kb-readonly.md) without replacing them. No live OAuth, catalog, page read, mutation, production identifier, or credential was used during implementation. Drive and OneDrive strict adapters remain the parent task’s responsibility.

### Actual supported scope

- Create **one plain child page** with the exact user-supplied title/body, under one independently read-validated and separately write-granted page root.
- Append exact user text after a unique terminal line of an **unchanged, materially verified, app-created draft**. The SDK receives a single targeted content update, not a whole-body replacement disguised as append. Existing content must pass the supported simple-text subset; unknown/rich content refuses rather than being flattened.
- General existing user drafts are **not editable** in this slice. There is no reliable database status/schema/reviewer resolver yet. Unknown properties or native verified state exclude a fetched page from the simple app-draft edit adapter. There is no arbitrary-prose “approved” detector.
- “Draft” means an **app workflow convention**, not Notion’s private draft creation mode. Child pages inherit their parent’s visibility. No visibility changes, private/public conversion, publishing, approval, promotion, delete, move, sharing, database/schema writes, defaults, templates, comments, or relation writes are sent.
- A human authorizes one exact structured task once. There is no mandatory second confirmation between task authorization and its one operation. Reusing the same task text does not authorize additional records/operations.

### Activation and UI

1. Use PostgreSQL. Existing hosted routes reject SQLite, auth-disabled shortcuts, agent-bot headers and workspace headers. Preserve the existing MCP master gate and set all three [hosted feature flags](../../.env.example) to true: hosted KB, connector authority, and Notion task writes. Defaults remain false.
2. Configure a fixed application origin and a valid 64-hex [encryption key](../../.env.example), a real NextAuth session, and active numeric actor/organization authority (membership or explicit super-admin representation). Keep the encryption key stable and protect backups. Ordinary category subscriptions grant reads only, never authoring management or write grants.
3. Through the existing profile account controls, connect a separately scoped hosted Notion account. Identity, expiry and generation must resolve. Merely connecting does not authorize reads or writes.
4. Create an explicit read binding for a category the actor can manage: assigned superuser, or admin/super-admin who created that category. This preserves the Phase 1 privileged category-access rules; it is not a new broad category grant.
5. In the profile’s **Notion draft task — explicit bounded scope** panel, choose up to four already read-approved page roots. Tick the independent draft-write confirmation, then select **Allow draft writes for selected roots**. The server reads those roots independently before saving the grant. Rebinding or reconnecting invalidates the saved scope; granting/revoking again advances the write-grant revision and fences older tasks/app-draft grants.
6. Enter a task description, select one granted root, and enter the exact title and content. **Authorize this one task and create draft** submits one operation. Supported content is bounded simple paragraphs, headings and dash lists; no URLs, mentions, XML, embeds, rich blocks or executable/template syntax. Invalid input is refused, not silently rewritten.
7. The same panel is integrated into main-chat source controls when an existing personal conversation has **Selected sources only → Notion**, a matching binding, and a persisted policy revision. The task request carries that thread and revision; source Notion-off/Auto, stale policy, mismatched category or binding refuses at dispatch. Before the first ordinary message creates a thread, use the profile panel instead.
8. Read the durable receipt. Only **Saved and materially verified** means the exact material title/body/immediate parent was observed. Open the canonical Notion link to inspect other outcomes. A verified receipt can scope a separate append task using its body hash and the exact last line. A newer edit or external change makes an older receipt ineligible.

The [task panel](../../src/components/chat/NotionDraftTaskPanel.tsx) retains the exact operation request after a network error and offers same-ID replay. Recent receipts survive reload through the server. A separate intentional task gets a new operation ID; this is not a retry/recovery mechanism for uncertain writes, whose target remains locked. Read source controls still do not grant write permission. No mutation tool is registered globally or added to the model’s tool loop. Ordinary Auto chat routing is unchanged.

### Exact API and type contracts

| API | Contract |
|---|---|
| [GET /api/knowledge/notion/write-grant](../../src/app/api/knowledge/notion/write-grant/route.ts) | Owned binding query parameter. Returns binding revision/read-root candidates, separate grant, capability flags, and up to 20 recent sanitized receipts. No task text, manifest, provider body, registration or token is returned. |
| [PUT /api/knowledge/notion/write-grant](../../src/app/api/knowledge/notion/write-grant/route.ts) | Exact accepted fields: binding ID/revision, expected write-grant revision, enabled state, root ID list and explicit draft-write confirmation. Unknown fields refuse. Enabling independently validates the current roots; disabling is available with write/authority gates off or a disconnected account, while hosted storage/session/category access is available. |
| [POST /api/knowledge/notion/draft-tasks](../../src/app/api/knowledge/notion/draft-tasks/route.ts) | Accepts only [NotionDraftIntent](../../src/types/notion-authoring.ts). No arbitrary tool name/arguments, token, endpoint or model-issued authorization. Returns a sanitized [NotionDraftReceipt](../../src/types/notion-authoring.ts). |

The [intent parser](../../src/lib/connectors/notion-authoring-policy.ts) requires a UUID operation identity, binding/write-grant revisions, normalized exact root, a bounded task description, and the specific create or append payload. Create supplies title/body. Append supplies the exact app-draft page ID, expected body hash, unique terminal anchor and appended body. Optional thread context requires both thread ID and source-policy revision. The HTTP body limit is 16 KiB before JSON parsing; body text is capped at 8,000 UTF-8 bytes, title at 200, task description at 1,000 characters, anchor at 500 bytes, and the retained dispatch manifest at 20,000 bytes. Text lines are at most 500 characters. Oversized requests are refused.

Both existing main-chat routes still enter the strict gate before legacy/model execution. Obvious write-verb requests in Selected mode return an explicit scope-panel clarification; this is deliberately conservative routing, **not authorization or a complete natural-language intent classifier**. A raw draft-task field in chat is rejected even in Auto. All actual draft tasks use the dedicated authenticated API. No prose request can grant a mutation capability through the strict reader.

### Independent authorization and live SDK behavior

The [server envelope](../../src/types/notion-authoring.ts) binds actor, organization, connection, remote user/workspace, generation, category, read-binding digest/revision, separate write-grant revision, one operation class, exact request digest/root/target/payload, one-operation and byte budgets, and a two-minute expiry. The trusted [compat repository](../../src/lib/db/compat/notion-authoring.ts) rechecks active organization membership, category role, connection identity/expiry/refresh state, binding/grant revisions, root and optional thread policy at claim, preflight, dispatch and success settlement. The model is not an authority source.

The [adapter](../../src/lib/connectors/notion-authoring-adapter.ts) supports exact discovered create-pages and flattened update-page signatures. It validates constructed arguments against the **complete original live JSON schema**, including refs/unions/formats, through the existing AJV compiler. Incompatible/unknown signatures refuse before writes; no SQL/schema fallback or workspace-level create fallback exists. Synchronous writes are requested, but async responses are handled honestly. Official public [tool documentation](https://developers.notion.com/guides/mcp/mcp-supported-tools) and [changelog](https://developers.notion.com/page/changelog) were consulted; **actual authenticated production schemas were not fetched or certified**.

The SDK exposes [authorizedWrite](../../src/lib/mcp/notion-connection.ts) separately from read execution. Its internal contextual proof contains the scope, operation, manifest digest and a server durable-claim callback, not a boolean or JSON grant. Snapshot arguments and scope must match the manifest; original schema validation and a live generation check precede the durable dispatch claim. The read entry point now independently rejects unknown/write operations even when annotations or the caller label them read-only. The existing reader wrapper was not broadened.

Create result IDs are provisional provider-returned **readback targets only**. They do not automatically expand read/write roots. Readback must establish immediate parent from structured parent metadata or an unambiguous single-entry provider parent-page path, exact title, exact body and complete supported envelope. Missing/unknown parent or a multi-ancestor path without a structured immediate parent refuses verified status; path ordering is not guessed. After successful material verification, a scoped app-draft record is stored atomically with the successful receipt under the current generation/revisions. No model-supplied “created ID” is accepted.

Provider warnings, error flags, unknown envelopes, partial content, unexpected IDs and readback failures never produce a saved receipt. Warning messages/provider errors are reduced to bounded application codes; sensitive provider prose is not logged or reflected. Async task handles are persisted **before** waiting/polling. At most two status reads use only the discovered exact async-task schema with the originating provider task ID and matching operation class. Status URLs are never fetched. Unsupported polling, pending status or a bounded polling deadline leaves a queued/unverified receipt; failed async execution is uncertain, not a rollback claim. There is no create retry or async-to-sync fallback.

### Durability, encryption, and limits of recovery

The additive [v3 migration](../../src/lib/db/notion-authoring-migration.ts) and [modular table types](../../src/lib/db/notion-authoring-types.ts) add separate binding write grants, one-operation draft tasks, logical-target locks, and verified app-draft grants. The [fresh schema](../../src/lib/db/schema/postgres.sql) includes exactly the same DDL and initialization applies it after v1/v2. Historical migrations are unchanged. Only four modular DB-map entries were added; no generated type regeneration was used.

The v1 authorization/mutation tables remain reserved for the broader reusable main-chat run engine. Their mandatory main-chat run/turn FKs and plaintext contract shape do not fit standalone profile tasks. The narrower v3 task row combines its one-task authorization and one-operation ledger without forging chat turns or reinterpreting old rows. This is not a claim that the full planned run/checkpoint/approval engine is complete.

- Actor/org/operation uniqueness and transaction/advisory locking establish one immutable request claim. Same ID plus same payload returns current/original state, including after expiry/revocation. Same ID plus different payload is an explicit conflict, never a new operation. A replay never reopens a claim.
- A connection/target lock serializes create work on a root, or append work on a page. Before invoking the SDK, the exact manifest is encrypted and the row is durably dispatched. No lease expiry or crash permits automatic redispatch. A process dying in the dispatch window is conservatively uncertain on subsequent reads.
- Failed preflight/cancel-before-dispatch and verified success release their target lock. Queued, uncertain, partial and accepted-but-unverified results retain it. A crash while prepared also remains locked. **There is no lease stealing, automatic reconciliation, operator recovery UI, TTL cleanup, destructive compensation, or exactly-once remote guarantee.** Manual investigation is required; deleting/resetting ledger rows is not a supported retry strategy.
- Cancellation/kill switches/disconnect before dispatch prohibit mutation. After dispatch, the executor settles honestly without pretending remote rollback. Settlement remains callable with execution flags off; it cannot grant an app draft or saved receipt after authority changes.
- Task text, exact content, before-state body/title and dispatch manifest use the existing authenticated encryption helpers with actor/org/connection/operation/purpose context. Verified draft metadata including title is also encrypted. Receipts retain only bounded IDs, canonical links, hashes, outcomes and application warning codes. After-state content is not separately retained in plaintext; verification is represented by its hash and the manifested expected payload. No new credential storage or content logging is introduced.
- **Database access ownership remains a security boundary.** Root IDs, revisions, digests, grant metadata and receipts are not all encrypted. Existing Phase 1 evidence excerpts are still retained in its plaintext evidence records; this slice does not claim to encrypt all evidence. Restrict DB/backup readers and operators accordingly. Authorization expiry does not itself delete retained content.
- External edits are not protected by a provider CAS/ETag transaction. The append adapter uses an exact unique terminal text patch and preserves the rest, then checks full material readback; concurrent external changes can yield an unverified/partial result rather than a false saved claim.

### Validation and remaining work

Focused [mocked authoring tests](../../src/lib/connectors/notion-authoring.test.ts), [actual route refusal tests](../../src/lib/connectors/notion-authoring-routes.test.ts), [SDK transport tests](../../src/lib/mcp/notion-connection.test.ts), strict-chat tests, and [v3 migration tests](../../src/lib/db/notion-authoring-migration.test.ts) cover the narrow slice. The real PostgreSQL migration/constraint test is explicitly opt-in via the existing hosted-connector test database setting; without it, that test skips. Mocked repository-port lifecycle tests are **not** a substitute for a production PostgreSQL transaction/load test, browser acceptance, provider/schema acceptance or standalone deployment smoke tests.

Local validation: the package type-check script passed; the integrated foundation/read-only/authoring suite reported **60 tests: 57 passed, 3 explicitly skipped PostgreSQL tests, zero failures**. Production build with all three hosted execution gates forced off succeeded, including TypeScript, 147 static pages, and route registration. The build emitted dynamic-filesystem tracing warnings in unrelated legacy modules and the existing middleware convention deprecation. The targeted lint command could not validate these files: the current ESLint configuration reported no matching configuration for the TypeScript files. No live DB migration or provider acceptance was performed.

Still pending: reliable existing-user-draft schema/status resolution; richer safe patch formats; reviewer/approval/evidence state engine; promotions/publication; multi-record task budgets; resumable async reconciliation and crash/lock recovery; retention/cleanup policy; live server/schema acceptance; UI browser/mobile acceptance; full Phase 0/1 acceptance; legacy strict hardening. Drive/OneDrive adapters were not changed. No commits or staging were performed.

### 2026-10-26 target-claim security correction

Different operation IDs can race for the same connection/target despite per-operation advisory serialization. The [target reservation](../../src/lib/db/compat/notion-authoring.ts) now resolves only the exact connection/target conflict with a no-op conflict insert plus returned-row check. A loser receives the explicit unsettled-target HTTP 409; its prepared task is rolled back in the same transaction. Unrelated uniqueness errors are **not** broadly caught or relabeled. The same target cannot acquire two unsettled write claims.

No constraint, dispatch/idempotency rule, lease policy, indefinite queued/uncertain target lock or authoring scope was weakened. Pure compiled-query tests verify the exact conflict target and unrelated-error propagation; the opt-in PostgreSQL fixture races two operations and checks that only one prepared task remains. That real database fixture was skipped without a dedicated test database. [Current integrated validation and limitations](authoritative-kb-readonly.md#final-validation-for-this-correction) supersede the earlier slice counts above. Authoring remains default-off and overall Phase 2 remains partial; no live Notion writes were performed.
