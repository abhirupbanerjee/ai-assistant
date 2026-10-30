# Hosted Notion MCP — Phase 0 foundation handoff

**Follow-up:** a default-off Notion-only read/binding/main-chat slice is implemented in the [read-only handoff](authoritative-kb-readonly.md), followed by a narrow [task-authorized draft slice](notion-authoring.md). The remainder below records the original foundation boundary; its “not implemented” integration notes are historical where those follow-ups explicitly supersede them. Production acceptance, legacy strict hardening and broader authoring workflows remain outstanding.

**2026-10-25: implemented, default-off foundation; not a completed KB, authoritative-answer, or authoring feature.** No live OAuth, provider discovery, identity read, page read, or mutation was performed. The approved [implementation plan](../../plans/notion-authoring-and-authoritative-connectors.md) remains **Phase 0 partial** because live/server acceptance and legacy connector hardening are outstanding.

## Dependencies and compatibility

- Official MCP SDK **1.32.2**, AJV **8.20.0**, standard AJV formats **3.0.1**, exactly pinned in [package.json](../../package.json) and [package-lock.json](../../package-lock.json).
- Tested locally on Node **24.16.0**, with the repository's Next **16.3.6** dependency. The SDK declares Node **>=18**; the existing [Dockerfile](../../Dockerfile) uses Node 20. Docker/Node-20 and standalone-image smoke tests were **not** run.
- SDK and AJV are runtime externals in [next.config.ts](../../next.config.ts:106). They are statically imported Node packages, not runtime-read assets; no blanket tracing inclusion was added. A standalone build remains an acceptance requirement.
- Public [Notion client documentation](https://developers.notion.com/guides/mcp/build-mcp-client) was re-read. The resource is fixed to the documented **https://mcp.notion.com/mcp**. OAuth issuer and all discovery/authorization/token/registration hosts are conservatively restricted to **https://mcp.notion.com**, with no redirects on server-side HTTP. Actual production metadata has **not** been fetched. If official metadata uses another issuer/host, this implementation refuses it; revalidate the official delegation before changing the allowlist, rather than accepting arbitrary metadata.

## Activation and routes

The [environment template](../../.env.example) documents independent hosted-KB, read-authority and task-write flags. All three default off. Hosted capability also intersects the existing MCP master gate, which retains its legacy default-on-unless-false behavior. Authority/write flags report capability intent only: they do **not** install any chat tools or activate a dispatcher in Phase 0.

OAuth requires PostgreSQL storage, a valid 64-hex encryption key, a fixed application origin, a real signed-in NextAuth session cookie, and an active numeric user/organization scope. Organization selection follows the established membership fallback or explicit super-admin representation; private connector data has no default-organization inference or authentication-disabled shortcut. Legacy SQLite is explicitly unsupported for these stores/routes.

| Route | Interface |
|---|---|
| [POST /api/connectors/notion-mcp/start](../../src/app/api/connectors/notion-mcp/start/route.ts:5) | Same-origin JSON request. Empty object creates a separately identified connection; optional **connectionId** explicitly reconnects one owned connection. Returns only **connectionId** and **authorizationUrl**. The caller navigates to that URL. No arbitrary endpoint, token, scope or return URL is accepted. |
| [GET /api/connectors/notion-mcp/callback](../../src/app/api/connectors/notion-mcp/callback/route.ts:5) | Provider callback with state and code, or error. Requires the original session cookie and current active organization. Exchanges once and redirects only to the fixed profile destination. No credentials/provider error bodies in responses. |
| [GET /api/connectors/notion-mcp/status](../../src/app/api/connectors/notion-mcp/status/route.ts:5) | Returns provider, flag intersection, sanitized owned connections and **executionAvailable: false**. Connection rows expose ID, status, remote IDs, generation, expiry and update time only. Authorization completion is not a claim that strict reads or authoring are available. |
| [POST /api/connectors/notion-mcp/disconnect](../../src/app/api/connectors/notion-mcp/disconnect/route.ts:5) | Same-origin JSON with **connectionId**. Checks ownership, clears the grant and increments generation. Explicitly reports remote revocation unconfirmed. Registration is retained for reconnect. |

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

- [ConnectorPrincipal](../../src/types/hosted-connectors.ts:3): numeric user and organization.
- [ConnectionScope](../../src/types/hosted-connectors.ts:7): principal plus connection, generation, remote user/workspace, category and grant revision.
- [SourcePolicy](../../src/types/hosted-connectors.ts:15): versioned Auto or nonempty Selected sources; Selected cannot enable web and is not a write grant.
- [KnowledgeBindingContract](../../src/types/hosted-connectors.ts:18): navigation/instruction/template roots, distinct read/draft-write/relation resources, schema hashes, timezone and revision.
- [KnowledgeRunContract](../../src/types/hosted-connectors.ts:31): immutable binding snapshot, main-chat surface, submission/turn/task, source policy, budgets and expiry.
- [SourceEvidence](../../src/types/hosted-connectors.ts:43): server-issued source identity, scoped provenance, body/property/metadata/partial coverage, content hash and excerpt.
- [TaskAuthorizationContract](../../src/types/hosted-connectors.ts:57), [MutationOutcome](../../src/types/hosted-connectors.ts:68), [MutationReceipt](../../src/types/hosted-connectors.ts:70): initial draft-only envelope and honest settlement vocabulary. Types and schema do not issue authority or implement a mutation executor.

### Compat stores

Import application DB operations through the existing [compat barrel](../../src/lib/db/compat/index.ts); its unrelated uncommitted exports are preserved.

Connection store:

- [resolveHostedPrincipal()](../../src/lib/db/compat/mcp-connections.ts:15), [getMcpConnection()](../../src/lib/db/compat/mcp-connections.ts:26), [listMcpConnections()](../../src/lib/db/compat/mcp-connections.ts:38).
- [beginMcpConnection()](../../src/lib/db/compat/mcp-connections.ts:46), [saveMcpRegistration()](../../src/lib/db/compat/mcp-connections.ts:82), [saveMcpPending()](../../src/lib/db/compat/mcp-connections.ts:90), [consumeMcpPending()](../../src/lib/db/compat/mcp-connections.ts:109).
- [persistMcpGrant()](../../src/lib/db/compat/mcp-connections.ts:128), [claimMcpRefresh()](../../src/lib/db/compat/mcp-connections.ts:149), [invalidateMcpConnection()](../../src/lib/db/compat/mcp-connections.ts:159), [connectionSecretContext()](../../src/lib/db/compat/mcp-connections.ts:10).

Foundation stores, intentionally internal and not exposed as binding/evidence HTTP APIs:

- [createKnowledgeBinding()](../../src/lib/db/compat/knowledge-foundation.ts:27) / [getKnowledgeBinding()](../../src/lib/db/compat/knowledge-foundation.ts:42).
- [createKnowledgeRun()](../../src/lib/db/compat/knowledge-foundation.ts:50) / [getKnowledgeRun()](../../src/lib/db/compat/knowledge-foundation.ts:66).
- [createChatSourceTurn()](../../src/lib/db/compat/knowledge-foundation.ts:75) / [getChatSourceTurn()](../../src/lib/db/compat/knowledge-foundation.ts:87).
- [appendConnectorEvidence()](../../src/lib/db/compat/knowledge-foundation.ts:95) / [getConnectorEvidence()](../../src/lib/db/compat/knowledge-foundation.ts:110).
- Read-only [getConnectorTaskAuthorization()](../../src/lib/db/compat/knowledge-foundation.ts:121) / [getConnectorMutation()](../../src/lib/db/compat/knowledge-foundation.ts:127). Grant issuance, operation claims and execution are **not implemented**.

These stores enforce actor/org predicates, scope generation, owned thread/turn relationships, JSON bounds and insertion uniqueness. They are **not** proof of remote ancestry, category entitlement, factual grounding or task intent. The parent must build and validate contracts in the server policy/discovery service, not pass client/model JSON to these helpers. Initial binding records are insert-only revision 1; revision/update/reconciliation behavior is deferred. Run submission conflicts are explicit; no overwrite/upsert silently changes an immutable contract. Evidence expiry is enforced on reads and capped at seven days, but scheduled deletion, export/share handling and body-retention policy remain deferred.

### OAuth and SDK handles

- [startNotionOAuth()](../../src/lib/mcp/notion-oauth.ts:83), [finishNotionOAuth()](../../src/lib/mcp/notion-oauth.ts:112), [ensureNotionGrant()](../../src/lib/mcp/notion-oauth.ts:141). Credential-returning helpers are **server-internal only**, never browser DTOs.
- [openNotionConnection()](../../src/lib/mcp/notion-connection.ts:113) returns a per-operation [NotionConnection](../../src/lib/mcp/notion-connection.ts:46) handle. Always close it. No global client, bearer installation, credential cache or catalog cache exists.
- Catalog discovery follows real cursors within 32-page / 512-tool / 2-MB budgets, independent of legacy prompt exposure caps. It preserves exact original names, schemas, annotations and metadata. Scoped digest aliases fit 64 characters and are mapped directly, never reverse-parsed. Failed/partial discovery does not leave an executable partial catalog.
- Original input/output schemas are validated with maintained AJV plus standard formats, no remote schema fetching, coercion, default insertion or property removal. Default dialect is JSON Schema 2020-12; explicit draft-07 is supported. Unsupported dialects, unknown validation keywords, unresolved references and formats fail visibly. Provider-specific prompt conversion is not implemented.
- Read dispatch requires [HostedReadAuthorization](../../src/lib/mcp/notion-connection.ts:38), exact remote tool name, matching immutable scope, argument validation and a server-owned argument authorization callback. This is an **integration seam**, not a safe stand-alone classification engine. The parent must classify operations independently of untrusted annotations, validate roots/references/provenance, and never construct authorization from request/model assertions.
- SDK Streamable HTTP handles JSON and response SSE, protocol negotiation, session echo and cancellation. No hand-written MCP JSON parser is used. Results retain structured content, resources/links, images, errors and metadata; none are automatically factual evidence. No arbitrary resource reader, sampling, elicitation or local roots handler is registered.
- No hosted write dispatcher, result cache, REST fallback, legacy-SSE fallback or uncertain-operation retry exists. Legacy global MCP implementation and configured credentials remain unchanged. Catalog-change notifications are not cached; parent should rediscover on a new handle and handle stale capabilities explicitly.

## Schema and migration

[2026-10-25-hosted-connectors-v1](../../src/lib/db/hosted-connectors-migration.ts:4) creates eight tables: MCP connections, pending OAuth, knowledge bindings/runs, source turns/evidence, task authorizations and mutation ledger. The migration uses its own PostgreSQL advisory transaction lock and in-transaction version check, not the existing helper's outside-transaction check.

Explicit indexes: **mcp_connection_remote_identity**, **mcp_connection_owner**, **mcp_oauth_pending_expiry**, **connector_evidence_turn**, **connector_evidence_expiry**, **connector_mutations_unsettled**. Unique constraints additionally cover connection/binding/run/turn/authorization composite ownership, run submission, per-thread source submission and per-authorization operation identity. Composite foreign keys prevent cross-owner/org references. Remote uniqueness is per owner/org/resource/person/workspace; legacy REST provider uniqueness is untouched.

The [fresh PostgreSQL schema](../../src/lib/db/schema/postgres.sql) includes the exact hosted DDL and the existing organization prerequisite before tables that reference it. [DB types](../../src/lib/db/db-types.ts:1461) add eight table entries through [hosted table types](../../src/lib/db/hosted-connectors-types.ts), preserving the preexisting workspace type edit. No code-generation command was run.

Hosted stores use the new readiness barrier in [kysely.ts](../../src/lib/db/kysely.ts:78). Legacy startup hooks re-enter the original factory, so the legacy factory retains its existing early-instance semantics; only hosted callers wait for the complete startup promise. Failed initialization clears/destroys the candidate. This is not a wholesale repair of earlier concurrent migrations or startup hooks.

## Cache/security footprint

[Function API execution](../../src/lib/tools/function-api.ts:179) no longer reads or writes its old actor-less, case-folded result cache. Caching is disabled for **all Function API operations** until trusted semantic read-only metadata, fully scoped authorization-before-lookup and nested-success validation exist. This deliberately trades cache performance for safety and prevents both mutation and HTTP-success/error-wrapper caching. The separate [connectorDigest()](../../src/lib/connectors/hosted-policy.ts:44) is sorted-key, case-sensitive SHA-256 and retains array order; it does not change legacy global Redis query semantics.

Existing REST OAuth tokens, permissive development encryption consumers, Notion REST service's 24-hour token cache, Drive service-account fallback and Microsoft app-only fallback are **not repaired here**. The hosted path never reads them and cannot fall back to them. They remain blockers for future strict REST integration, not a reason to claim legacy security completion.

## Validation actually performed

- Focused hosted suites plus existing encryption regressions: **33 tests, 32 passed, 0 failed, 1 skipped**. The skipped test needs a dedicated PostgreSQL test database. All provider/transport requests in executed tests were mocked.
- [Policy/encryption/body bounds tests](../../src/lib/connectors/hosted-policy.test.ts), [route tests](../../src/lib/connectors/notion-mcp-routes.test.ts), [OAuth/refresh tests](../../src/lib/mcp/notion-oauth.test.ts), [SDK wire/catalog tests](../../src/lib/mcp/notion-connection.test.ts), [schema/migration tests](../../src/lib/db/hosted-connectors-migration.test.ts), and unchanged [legacy encryption tests](../../src/lib/encryption.test.ts).
- Type check passed before changes and after implementation. Whitespace/diff check passed.
- Targeted ESLint invocation exited zero but emitted **20 “File ignored because no matching configuration was supplied” warnings**. The repository's [ESLint configuration](../../eslint.config.mjs) contains only ignore configuration, so this is **not a TypeScript lint pass**.
- npm installation reported **52 aggregate dependency vulnerabilities** (2 low, 11 moderate, 33 high, 6 critical). No audit fix or unrelated dependency upgrade was performed; this count is not attributed exclusively to the new dependencies.
- No full application build, standalone smoke, browser flow, real OAuth/identity exchange, full legacy Auto/MCP regression suite, or live PostgreSQL/multi-process lease test was run. No secrets were printed. No files were staged or committed.

The opt-in [PostgreSQL test](../../src/lib/db/hosted-connectors-migration.test.ts:24) uses only **HOSTED_CONNECTOR_TEST_DATABASE_URL**, never the application database URL or environment-file loading. It creates and drops a randomized schema on that dedicated database, checking concurrent migration, replay, timestamp strings, identity uniqueness, cross-tenant FKs and rollback. It does not run the application's entire legacy startup migration chain.

## Required sequential follow-up

1. Run dedicated PostgreSQL fresh/upgrade/multi-worker tests including real compat queries and startup readiness. Validate the actual official metadata/registration/token response and Node-20/standalone package before enabling OAuth for users. Do not use the supplied fixture for unauthorized smoke reads.
2. Add Connected Accounts integration using the route contract; resolve missing remote identity via separately authorized discovered identity tooling if desired. Add audit events and operational cleanup/connection lifecycle management without logging secrets.
3. Implement validated root/category/grant discovery, binding revisions, immutable per-turn contracts, exact tool classification and source provenance. Then integrate main-chat executor/evidence gates and UI. No personal hosted tools should be added to the global legacy registry.
4. Implement task provenance, authorization creation, mutation claims, per-target serialization and settlement/readback/reconciliation. Ledger tables and types alone do not authorize writes. Disabling future write flags must still permit settlement of dispatched operations; Phase 0 dispatches none.
5. Repair strict REST identity/disconnect/cache boundaries separately before Drive/OneDrive or legacy Notion strict reads. Later agent/workspace/background surfaces remain unsupported.

## 2026-10-26 reconnect-start security correction

[OAuth start preparation](../../src/lib/mcp/notion-oauth.ts:83) now validates the actor/session and looks up an existing owned connection **before any discovery request**. Metadata discovery/verification, registration or reused-client validation, PKCE generation and authorization-URL validation finish before a working connection changes. Discovery/registration failure creates no pending connection row and does not clear an existing grant.

The [connection start transaction](../../src/lib/db/compat/mcp-connections.ts:47) atomically persists registration and pending context with the generation advance/grant reset. Pending-save failure rolls back the reset or new connection creation. Reconnect uses the originally observed generation **and token revision** as compare-and-swap conditions; concurrent disconnect/refresh/reconnect cannot be overwritten by stale preparation. A successful explicit reconnect still intentionally invalidates the old grant once all preflight succeeds; callback denial is not a rollback of that explicit reconnect. Foreign IDs fail without provider discovery or an error-status update to another actor's row.

Existing PKCE S256, hashed one-use state, session binding, encrypted context, callback generation fencing and refresh non-replay behavior are retained. Compiled-query transactional tests cover rollback/CAS and one-use stale-generation callbacks; OAuth tests cover metadata/registration failure and foreign IDs. See the [integrated validation and remaining runtime acceptance](authoritative-kb-readonly.md#final-validation-for-this-correction): no live OAuth/provider/database acceptance or new runtime flags were enabled.
