# Hosted website projects

## What this adds

Users can ask AI Assistant to build a multi-page website or dashboard, with its own front end and SQLite database, and publish it under a chosen or randomly generated subdomain. With the assistant at https://ai.abhirup.app, a project named Inspire can publish at https://inspire.ai.abhirup.app. Optional login uses accounts local to that website, not assistant accounts.

**The six phases belong to every individual website:**

| Phase | Persisted outcome | Next step |
| --- | --- | --- |
| Plan | Brief, audience, requirements, pages, data, acceptance criteria | Save plan |
| Design | Navigation, visual direction, data access and login decision | Save design |
| Build | Actual multi-page front-end source, immutable revision, preview SQLite | Build preview |
| Preview | Private expiring preview link, feedback tied to the project | Owner reviews and approves a specific revision |
| Deploy | Explicit owner publication of the approved revision | Live release pointer advances |
| Maintain | Live URL, visitor accounts, release history, pause/resume, rollback, changes | Changes return to Plan without removing the existing live release |

Chat cannot approve its own preview or deploy a site. Only the owner-session management API/UI can perform those actions. Lifecycle mutations carry the current project version; stale requests fail rather than overwriting another request's changes.

## User workflow

1. Open **My websites** from Profile, or ask in main chat: “Build an inspirational-quotes website called Inspire, with Home and About pages and a SQLite quotes collection.” Enable the Website Projects tool first (operator instructions below).
2. The assistant creates a project and records its plan and design, then authors real page content. Reuse of the existing site-generation themes gives consistent navigation, footer and responsive styling. The existing downloadable site-generator tool remains unchanged.
3. Continue with the project ID across conversations. Ask for changes or more pages; the project remembers its brief, plan, design and feedback.
4. Open **Websites** at the assistant's `/sites` path. Create a preview link and open it in a new tab. Preview hosts use a distinct `preview--` prefix, such as https://preview--inspire.ai.abhirup.app.
5. Review the pages and forms. Preview uses an independent SQLite database, never production data. For sites with login enabled, preview mirrors the live experience exactly: anonymous visitors get the login page, and a preview test account (created in Websites or via the owner `account` action with `preview: true`) exercises the real sign-in flow against the preview database. Login-disabled previews keep a synthetic signed-in visitor so owners can review private pages without an account.
6. Choose **Run preview check**. Only after a server check passes may the owner approve the exact revision and, separately, choose **Deploy approved revision**. Opening a preview link is not evidence. Publication does not provision DNS or a TLS certificate; operators must prepare hosting first.

### Review a change and open chat

Choose **Review layout and edit in chat** under Websites. Choose a page and either Desktop or Mobile. Compare the current page against a retained revision, click the element to change and describe your request. The comparison panel is read-only. For a whole-page request, leave the selection empty. **Edit in chat** opens a draft that you can review before sending. The tab passes the project ID, version, revision, page, viewport and selected element to the composer. The message stays out of the URL.

**Open with editing link** adds an optional link to a live or private preview page. It returns to the owner's Websites dashboard. Other visitors gain no editing permission. The link uses the page path and revision, and never carries the preview token. If a newer draft exists, review the current target before sending.

Layout review renders static HTML, local CSS and assets in an isolated frame. Scripts and visitor data are excluded. Use the signed preview for interactive checks. For a focused file change, the chat tool can read a bounded source excerpt and supply `baseRevision` with complete replacement files. Other files and the data model carry over. The resulting draft has its own preview database and requires a new check and owner approval.

### What the preview check proves

The owner-only `verify` action takes the current project ID, version and draft revision. It clears approval and records **not run** before contacting the authenticated internal browser worker. A late result cannot overwrite a rebuild, another check or a registry change. A crash leaves the gate closed. Legacy approvals with no check, pruned evidence, and feedback after a pass require a fresh check. Evidence is a fixed status event and project/revision identity in the existing bounded registry history; no schema migration or change to an active release is needed.

The worker uses a fresh explicitly sandboxed Chromium, a host-only HTTP-only preview cookie (no token in the request URL), and for protected sites a short-lived synthetic visitor session in **that revision's preview database only**. No owner password is used. The probe checks a 200 HTML response with the exact project's, revision's and file's ETag and a visible nonempty main landmark. For a multi-page build it clicks one visible internal link and checks the destination the same way. It then visits the session endpoint and each declared collection, checking real response status, type and JSON shape. This is a read-only smoke test, not an exhaustive page crawl or a test of login forms, writes or visual quality. Continue manual review. There is no screenshot, trace, interactive worker session, response body or raw error in the registry report.

The app and worker both need the smoke protocol, a private authenticated channel and sandbox-capable Chromium. Compose passes the public `SITE_BASE_URL` and `SITE_HOSTING_ENABLED` to the worker. With hosting enabled, the fixed preview script accepts only direct `preview--<slug>` hosts under the configured HTTPS base on the same port. Each run stays on one origin. Interactive browsing and public reads keep their own allowlists. Workers without the Sites base retain the existing `BROWSER_ALLOWLIST` check.

The worker supports one browser job at a time, 160 requests, eight seconds for launch and 30 seconds after launch. **Not run** means there was no qualifying execution. Check the displayed worker guidance and retry. **Failed** means verification did not finish successfully. Both block approval and deployment. Keep the sandbox, TLS validation and outbound restrictions enabled. Only a successful check on the current revision qualifies for approval.
7. If login is enabled in the build, create visitor accounts in Websites. Resetting a password revokes that visitor's existing sessions. There is no public signup or password-recovery flow in this version.
8. Use Maintain/request changes to start another Plan → Design → Build → Preview → Deploy cycle. The previous release stays live throughout draft editing. Pause/resume and front-end rollback are explicit owner actions.

## Supported runtime

- Multi-page UTF-8 HTML, CSS, JavaScript, JSON and text, plus binary image/font assets (PNG, JPEG, GIF, WebP, ICO, WOFF2) supplied as base64 objects with signature validation, so a served Content-Type can never be spoofed by relabeled bytes. Raw files require an index page. Alternatively, authored page fragments can use the existing 10 site-generation themes and shared navigation.
- Live HTML views are counted per path in the site's database (hit analytics), surfaced in Websites as visitor activity alongside per-project disk usage. Only live HTML page views are counted — the data API, assets and previews never are.
- Immutable revision files are served with revision-scoped ETags and revalidation (304) caching: HTML uses `no-store`-like revalidation, other assets allow short private caching. A strict `frame-ancestors 'none'` / `X-Frame-Options: DENY` and production-only HSTS are applied to every response.
- One persistent SQLite database per deployed site and a separate SQLite database for each preview revision.
- Declarative JSON-document collections. Public collections are read-only to visitors; private collections require login and isolate records by visitor account. Private seed records are rejected.
- Public seed data is additive and deduplicated by content hash. Rebuilding/redeploying does not overwrite or delete existing production records. Changing public seed content adds records rather than editing old ones. Bulk content editing/schema migrations are not provided in this initial runtime.
- Local visitor accounts, password hashing, hashed expiring session tokens, login throttling and HttpOnly host-only cookies.
- Immutable revisions, exact-revision approval, owner history, optimistic concurrency, pause/resume and rollback.

This is **not** an unrestricted generated-backend platform. It does not execute generated Node/Python/SQL, install arbitrary packages, proxy arbitrary APIs, support external OAuth, custom domains, arbitrary uploaded ZIPs, server-side integrations, payments or scheduled jobs. Binary assets are limited to the signature-validated image/font formats above. External script CDNs, frames and service workers are blocked. Google Fonts are allowed by the site CSP. Existing HTML/chart/image tools can assist authoring, but their artifacts are not automatically mounted into hosted sites; ask the assistant to embed generated images as base64 PNG/JPEG assets instead.

### Front-end data API

All paths below are relative to the individual website's origin, not the assistant origin:

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/__site/data/{collection}` | Returns records as objects with separate record ID and data fields |
| POST | `/__site/data/{collection}` | Create a private visitor record; supplying an existing ID updates only that visitor's record |
| DELETE | `/__site/data/{collection}/{recordId}` | Delete one of the visitor's own private records; other visitors' records are not visible and public collections are read-only |
| GET | `/__site/me` | Reports authentication and preview mode |
| GET / POST | `/__site/login` | Built-in login form / JSON credentials |
| POST | `/__site/logout` | Revokes the current session |

**Private notes example** (JSON on the site origin):

| Operation | Request body | Success response |
| --- | --- | --- |
| GET `/__site/data/notes` | none | `{"records":[{"id":"n1","data":{"title":"First"}}]}` |
| POST `/__site/data/notes` | `{"data":{"title":"First"}}` | `{"id":"n1","record":{"id":"n1","data":{"title":"First"}}}` |
| POST `/__site/data/notes` | `{"id":"n1","data":{"title":"Edited"}}` | `{"id":"n1","record":{"id":"n1","data":{"title":"Edited"}}}` |
| DELETE `/__site/data/notes/n1` | none | `{"success":true}` |

IDs above are illustrative. Update replaces the data object. Lock the editor until the write finishes. For legacy `{id}`, reconstruct from the submitted data or refresh the list; **never replay the write** because a response is incomplete.

**Build modes:** Supply either themed `pages` with body fragments (no document, nav or main; the shell supplies these and uses system/local fonts) or raw `files` with complete HTML documents (one navigation and one main per page) and local assets. Inline scripts and styles are supported. Link local WOFF2 fonts with `@font-face`. For banners use `[hidden]{display:none!important}`, show on genuine failure and clear on successful retry.

**Pocket Notes:** After the platform fix, open the existing project in Websites. From Build or Preview paste the entire [advanced build object](../examples/pocket-notes.build.json) into **Build source (advanced)** and choose **Build isolated preview**. If in Maintain, revise and complete Plan/Design first. Provision new preview test accounts, check both pages and the write flows, then decide separately whether to approve and deploy. This creates a new revision; runtime updates alone do not change stored HTML or migrate preview data.

Writes require JSON and an exact matching Origin. Public collection writes and cross-user updates are rejected. Optional site login gates pages and data. Login-enabled previews use revision-specific accounts and records; preview changes never reach the live database. Rollback restores files and collection access policy, not data or passwords. When changing an access policy from private to public, previous user-scoped records are not exposed as public data.

### Owner management API

The authenticated owner endpoint is registered in [`src/app/api/user/sites/route.ts`](../../src/app/api/user/sites/route.ts). GET lists the owner's projects. POST accepts a lifecycle action and, for existing projects, the project ID and latest version. Supported actions are list/create/inspect/plan/design/build/feedback/revise, plus owner-only preview/approve/deploy/rollback/pause/account/cleanup/delete and the newer stats/export actions. `stats` returns per-path visitor hits (live database only), project disk usage in bytes and the enforced limits; `export` returns a downloadable zip of a revision's files plus `site-manifest.json` (never the SQLite databases), defaulting to the live revision and accepting an explicit `revision` for drafts. `account` with `preview: true` provisions a test account into the current draft revision's preview database. New routes use code-based errors. Workspace/bot headers are rejected; mutations require the assistant's exact Origin. The chat tool cannot pass itself owner authority.

Common conflict errors include stale project version, subdomain already taken, invalid phase transition, approval/revision mismatch, missing approval and exceeded quota. Preview links are bearer capabilities scoped to one project and revision, expire after 30 minutes, and are invalidated when the draft changes. Do not share them unless access is intended. URLs are exchanged for host-only cookies and immediately stripped from the address bar; configure proxy access logs to avoid logging preview query strings.

## Operator setup

Hosting is disabled by default. The control-plane project registry uses PostgreSQL startup migrations through the compatibility layer. Site data uses the existing native SQLite dependency. Merely setting the legacy application database-provider option to SQLite is not sufficient for the project registry.

1. Configure [`SITE_HOSTING_ENABLED`](../../.env.example), [`SITE_BASE_URL`](../../.env.example), and a separate random [`SITE_SIGNING_SECRET`](../../.env.example) of at least 32 characters. Keep the assistant's canonical URL accurate. Secrets must be injected at runtime, never committed.
2. Use **one application instance with persistent local disk**. Mount the data directory; in the existing production compose deployment, the app data volume already persists it. The generated site content and databases are runtime data, not build assets. They must not be packaged into standalone output or committed to Git. Native SQLite is externalized in [`next.config.ts`](../../next.config.ts).
3. Create a wildcard DNS record for the hosting base. If the hosting base is ai.abhirup.app, the record must cover *.ai.abhirup.app, not merely *.abhirup.app. The latter does not cover the nested website hostnames. The preview prefix remains within one wildcard label.
4. Provision a wildcard TLS certificate using DNS-01 validation. The existing HTTP-01 resolver cannot issue wildcard certificates. Preserve the original Host header when proxying to the app and do not expose its origin port publicly.
5. An **opt-in Cloudflare DNS-01 Traefik example** is provided in [`deploy/site-hosting.compose.yml`](../../deploy/site-hosting.compose.yml). It merges with the root production compose file, preserves the existing HTTP resolver for the assistant, and adds a separate wildcard resolver/router for websites. Set the hosting hostname, regex and least-privilege DNS API token consistently with the base URL. Adapt the DNS provider if the zone is not on Cloudflare. Validate the merged compose configuration before applying it.
6. Enable **Website Projects** in the admin Tools settings and allow it for the intended chat categories. The environment feature gate and tool gate are both opt-in. The owner UI requires the environment gate; chat additionally requires its tool/category permission.
7. On first startup, the project schema and site-executor tool allowlist migrate automatically. Enabling hosting in production changes the assistant session cookie to a host-prefix cookie: existing users must sign in again. Deploy the server and middleware together.

A separate registrable domain for untrusted user websites is recommended. Hosting under the assistant's own parent domain relies on strict-origin mutation checks, host-prefix cookies and route isolation; subdomains alone are not a complete isolation boundary. In production, website and preview cookies are host-prefix cookies too. Forwarded tenant headers are never trusted.

For a hosting-enabled installation, keep the same Compose project, checkout working directory, profiles and mounts across rebuilds; restarting existing containers retains their configuration, while recreating them without the overlay does **not**. The Make release targets (`make up`, `make build`, `make build-nocache`, the app-only and preview variants, and the connector targets) share the selector in [`scripts/release-compose.py`](../../scripts/release-compose.py). It never parses `.env` itself: hosting settings are resolved by Compose, so explicit shell environment overrides win over `.env` exactly as for `docker compose`. It then composes the canonical file order — the base [`docker-compose.yml`](../../docker-compose.yml), the connector overlay for full targets, any additional `COMPOSE_FILE` entries, and [`deploy/site-hosting.compose.yml`](../../deploy/site-hosting.compose.yml) **last** when hosting is enabled with the managed proxy. Rebuilding through `make` therefore retains the wildcard router and DNS-01 resolver; recipe-provided `-f` lists no longer override the selection.

`SITE_HOSTING_PROXY` selects the hosting proxy: `traefik` (default) selects the overlay and requires `CF_DNS_API_TOKEN`; `external` keeps hosting enabled but selects no overlay, for installations whose separately managed proxy terminates wildcard TLS and forwards to the app. Connector-only targets stay scoped to the base and connector files without the overlay. Preview targets preserve the `COMPOSE_PROFILES` set in `.env` and add `gotenberg` rather than replacing the profile set.

Before any mutating action — including the app-only targets whenever hosting is enabled — the wrapper renders the merged configuration **without a daemon** (`docker compose config --format json`) and validates it: hosting-flag consistency between the app and the release environment, the DNS token never reaching the app, HTTPS origins, the signing-secret length, wildcard router labels, the DNS-01 resolver, the preserved assistant HTTP-01 resolver, SSE timeouts and labels, the network, the `data/app` bind mount and the named volumes. Only after that validation passes is the service action executed; on failure the mutation is not attempted and the interpolated model is never printed. `make site-preflight` performs this validation alone (for a hosting-disabled checkout it checks the base invariants and requires no token).

### Owner recovery, rebuild, verification and rollback

Owner only, during an approved window, from the same checkout with the same `.env`, when an infrastructure rebuild or a container recreation dropped the hosted-site router:

1. **Validate first, mutate nothing:** `make site-preflight`
2. **Recreate only Traefik and the app from the existing images**, with all three production files in exactly this order:

```sh
docker compose -f docker-compose.yml \
  -f services/drive-connector/docker-compose.connector.yml \
  -f deploy/site-hosting.compose.yml \
  up -d --no-deps --force-recreate --no-build traefik app
```

3. **Update the browser worker.** Rebuild it when adopting the scoped preview permission or when the diagnostic reports `worker=rebuild_required_for_site_smoke_protocol`. For a worker-only rebuild, run

```sh
docker compose -f docker-compose.yml \
  -f services/drive-connector/docker-compose.connector.yml \
  -f deploy/site-hosting.compose.yml \
  up -d --no-deps --build browser-worker
```

4. **Verify (read-only, redacted):** `make site-diagnose PREVIEW_HOST=preview--project.ai.abhirup.app` distinguishes router, TLS and worker state. `http=response_401` or `403` is the expected outcome for a private preview; `overall=ready_for_owner_smoke` means the owner can run the signed preview smoke test from the Websites UI. The diagnostic never runs a smoke test itself and never prints configuration or secrets; it only reports fixed categories such as `router=missing_or_invalid`, `tls=invalid_or_untrusted`, `worker=unavailable` or `shared_secret_mismatch`.
5. **Rollback:** if a new image misbehaves, recreate `traefik` and `app` with the previous image using the same three-file order and `up -d --no-deps --force-recreate --no-build`, keeping the site-hosting overlay selected and the `policy-bot-letsencrypt` and `policybot-pgdata` volumes and the `data/app` bind mount untouched. Never drop the overlay file from the list to roll back — that recreates the original lost-router failure.

Hosting-disabled installations continue using the base file alone: with `SITE_HOSTING_ENABLED=false` no overlay is selected and no `CF_DNS_API_TOKEN` is required. Do not add the DNS-01 overlay or its token to the base configuration for hosting-disabled deployments.

### Local development

Use an HTTP localhost-subdomain setup with a matching canonical app URL and site base URL, including the same port. A hosts-file/DNS resolver may be required for wildcard localhost names. Production forbids HTTP hosting. Preview links and auth use non-secure host-only cookies in development, so development mode is not a production security model.

## Maintenance and limits

- Defaults: 10 projects per owner, 20 stored revisions per project, 20 HTML pages/80 source files per revision, 5 MiB combined source/seed content, 20 collections, 1,000 records per collection, 16 KiB per record, approximately 64 MiB SQLite database size, 1,000 visitor accounts and 5,000 live sessions. These are server-enforced limits, not model instructions.
- **Clean up superseded previews** removes unneeded draft revisions. Published releases are retained for rollback. If the release ceiling is reached entirely with deployed revisions, the operator must archive the project or explicitly manage retention; automatic destructive release pruning is not performed. Cleanup runs under the same storage lock as builds: it cannot race a backup capture, and an interrupted run commits nothing, so it can simply be repeated.
- A pending deletion is offline but still reserves its subdomain and owner quota. Do not manually release the name or remove the registry row; use **Retry deletion** (below).
- SQLite handles are closed after each operation. Expired login throttle/session rows are purged during login. Password resets revoke sessions. Rate limiting is per username plus a bounded site-wide failure window; choose a trusted-edge rate limit for public traffic as well.
- Keep edge request limits and monitoring in place. Route failures are logged under SiteHosting; do not log credentials, cookies or preview tokens. Per-path page-view counts for live sites are available to owners in Websites (stats action) and via the hit table in the site database.
- Back up and restore the registry **and** site volume together; see the runbook below. Ordinary assistant exports are not a site backup.
- Rollback is front-end-only and preserves live data/accounts. Deploy seeds additively; they are not a reversible data migration. Expired preview links can be regenerated by the owner.
- Horizontal replication, shared/network-filesystem SQLite, arbitrary migrations and zero-downtime multi-instance coordination are out of scope. Take a backup before upgrades and test restore procedures before accepting important site data.

### Hosted-site backup and restore (single instance, local disk)

The registry stores a build/cleanup checkpoint and a per-revision inventory independently of its 200-event history. Missing even one inventoried directory prevents publication of the backup. Cleanup records which directories it actually observed before removing them. The migration reconstructs older entries from available events, active pointers and the prior checkpoint. For sites with truncated pre-upgrade history, reconcile older directories against a known-good archive. An already missing revision with no surviving evidence cannot be reconstructed. A newer build invalidates earlier cleanup evidence. An interrupted cleanup can be retried: only its exact revision receipt can confirm a removal interrupted before the registry commit. An empty previously built tree without evidence of completed cleanup fails backup. On upgrade, ambiguous legacy history fails closed for empty trees; investigate against a known-good backup rather than marking the project cleaned by hand. Run the application migrations before using the updated backup command, and do not mix old and new writers.

Run [`make backup-sites`](../../Makefile) from a maintenance checkout with compatible Node/native dependencies, `pg_dump` compatible with the registry server, GNU tar, sufficient temporary space and a **protected, explicitly configured** `DATABASE_URL` for that registry. No implicit DB, `.env` loading or best-effort success. The command needs table-lock privileges and read access to all projects. Do not edit storage out of band. The registry lock blocks lifecycle writers during capture — builds, release activation, cleanup and deletion are fenced by the row lock rather than captured half-done — and a busy lock fails after five seconds. Visitor writes may continue: each online SQLite snapshot is consistent, **not** a global point in time across visitor databases. Quiesce all writers for that guarantee.

| Execution context | Data root (script appends `sites`) | Output |
|---|---|---|
| Compose host | `data/app` by default (bind source) | `backups/sites` by default |
| Maintenance container with checkout, database client and mounts | Set `DATA_DIR=/app/data` (bind destination) | Set `OUTPUT_DIR` to a **separate persistent** backup mount |
| Custom installation | Explicit `DATA_DIR` wins, including with Make | Positional output directory overrides `OUTPUT_DIR`; relative paths resolve from checkout root, absolute paths remain absolute |

Use real paths, not symlinked site trees. Use a private destination outside the source tree; encrypt and restrict the archive like the original visitor databases. The standalone web image is not a maintenance checkout. Registry-only plans can accompany built projects. A project whose only builds were superseded and cleaned up legitimately has an empty revisions directory, and that directory is preserved in the archive so a restore recreates it; a backup containing no built revision at all, a revision that is still required (live, draft, approved or retained for rollback) missing from disk, missing files/databases, orphan projects, pending deletion, dump or archive errors are **not** complete backups. On error, investigate the reported step; do not substitute an empty database. Only a successful run publishes a new uniquely named archive. After a hard kill, hidden `.site-backup.*` staging directories may require private cleanup; they are not completed bundles.

**Restore rehearsal (owner, offline, trusted archive only):** use the same schema version and pre-existing matching assistant owner IDs; the registry dump is data-only and does not back up assistant users. Prepare an explicitly named isolated registry with an empty `site_projects` table and a separate empty data root. Keep the app stopped. In a shell with `ARCHIVE` set to the absolute bundle path, `RESTORE_DATA` to an **existing empty directory**, and libpq service `site_restore` configured for the intended isolated target:

```sh
set -eu
umask 077
work=$(mktemp -d)
test -d "$RESTORE_DATA" && test -z "$(ls -A -- "$RESTORE_DATA")" || exit 1
test "$(psql -XAtw -d service=site_restore -c 'select count(*) from public.site_projects')" = 0
tar -xzf "$ARCHIVE" -C "$work"
tar -xzf "$work/immutable.tar.gz" -C "$RESTORE_DATA"
cp -R "$work/databases/sites/." "$RESTORE_DATA/sites/"
psql -Xw -v ON_ERROR_STOP=1 --single-transaction -d service=site_restore -f "$work/site_projects.sql" >/dev/null
```

The immutable archive contains revision manifests and their listed files only. Online snapshots already have their final relative filenames: `sites/<project>/site.sqlite` and `sites/<project>/revisions/<revision>/preview.sqlite`; a cleaned-up project's empty revisions directory is recreated from the database archive. Do not overlay raw databases or WAL/SHM files. Before starting the app, verify owner and draft/live pointers, manifest contents, SQLite integrity and distinct expected data for each revision and live site; set service ownership/private permissions and securely dispose of temporary copies. If a step fails, discard the isolated partial restore and start again; never merge it into live storage. The private-cluster test below performs this drill with two previews, one live database including committed WAL content, and a second project cleaned down to an empty revisions directory.

Hosted JS/CSS URLs follow the active revision, so even a same-name asset is private and must revalidate. An unchanged revision returns 304; a stale ETag gets the current bytes on rebuild, deployment or front-end rollback. Previously cached responses may retain their old five-minute lifetime until first expiry.


### Release activation and interrupted deletion

The release decision is one PostgreSQL commit: it publishes the immutable revision, its public-seed visibility limit (`seed_epoch`), version and history together. The exact approved, smoke-tested draft is checked under a versioned project row lock. A live request takes its revision **and** visibility limit from the same lookup. A request already in progress may finish on the old release; it cannot read a later or abandoned seed batch. Preview reads still use only their own revision database.

Before publication, one FULL-synchronous SQLite write transaction prepares the entire additive batch inside the existing live database. Legacy public rows remain visible at epoch zero. New seeds are deduplicated against old and accepted content; exceeding the collection limit rejects the release rather than publishing a prefix. No visitor rows, sessions, passwords or counters are copied back from a staging database. Ordinary SQLite lock contention can fail a request; an acknowledged visitor write is not discarded by activation. Front-end rollback intentionally retains the last accepted seed epoch.

| Interruption | What the owner should do |
|---|---|
| Before SQLite commit, or between seed preparation and registry commit | Reload Websites. The old release remains authoritative (or the site remains unpublished). An unchanged approved draft can be deployed again: its prepared batch is reused. A later approved version discards unaccepted rows and prepares its own batch. There is no background worker, forced publish or manual SQLite edit. |
| Reply lost around registry commit | Inspect the **live revision, version and history**. If already deployed, do not repeat. If the draft changed or its approval was revoked, verify and approve the intended draft again. |
| Stale delete or another owner operation won the reservation | Reload; a version conflict performs no file removal. Do not retry against the new version unless deletion is still intended. |
| Delete reserved, cleanup partially completed, or reply lost | Reservation is irreversible: new live **and preview** lookups fail, but the owner can list the project. Refresh Websites; use **Retry deletion** on the pending row. The API equivalent is owner `delete` with that ID and its **current** version. Concurrent cleaners serialize; already-absent files are harmless. An absent row after refresh means cleanup finished. On repeated I/O errors correct the volume/permissions before retrying. Never build into the pending directory. |
| Revision cleanup interrupted after removing files | Nothing is committed: the registry row still lists every revision, and already-removed files are simply absent. Refresh Websites and run **Clean up superseded previews** again — it counts only revisions removed this run, and a backup cannot start mid-cleanup because the registry row lock fences the capture. |

Assumptions: one durable local site volume, PostgreSQL with normal commit durability, and storage that honors SQLite sync and directory sync. Upgrade the application as a unit; do not serve old writers or downgrade to a runtime unaware of the epoch or deletion flag. A missing live database is not rebuilt on redeploy. Mismatched registry/data volumes, media loss and repair of previously leaked legacy seeds are not automatic recovery cases. Requests admitted before a confirmed delete can finish or fail during removal; deletion is not a grace period for in-flight writes.

## Validation

Run the following **sequentially** from the checkout (each makes its own disposable copy). The offline harness expects Node 20.20.2, the matching SQLite binding and installed dependencies; `NODE20` can select the executable without changing NVM.

```bash
PGBIN=/path/to/postgresql/bin bash scripts/test-site-consistency.sh # new private Unix-socket cluster, no TCP or default DB
bash scripts/test-site-routing.sh --full   # hosting + owner tests, type-check, full production build
bash scripts/test-site-routing.sh          # built Next middleware/route, HTTP assertions, hosting on and off
CHROME_BIN=/usr/bin/chromium bash scripts/test-site-routing.sh --browser
python3 scripts/test-site-release.py       # Make release selector, preflight, diagnostic: temp files + stub Docker
```

The release-selector regression in [`scripts/test-site-release.py`](../../scripts/test-site-release.py) builds a synthetic three-file Compose project in a disposable directory and drives the real Makefile through a recording `docker` stub: it asserts the exact file order for every release target, connector scope, profile retention, alternate-proxy and explicit-disable overrides, that ten failure mutations are rejected before any service mutation for both full and app-only targets, and that the redacted running diagnostic distinguishes router, TLS and worker states — with synthetic sentinel secrets asserted absent from all output. When Docker Compose is installed, it additionally renders the real three files without a daemon; otherwise that one check records itself as skipped.

For the last command select an installed **sandbox-capable** Chromium executable. It uses a temporary profile, a loopback-only development origin, a test registry and real revision-specific SQLite. It exercises the corrected build at 1280 × 900 and 390 × 844; the ID-only response and one failed list request are deliberate simulations. The separate production HTTP harness checks the secure production cookie flags. If the browser cannot start normally or loopback is restricted, record the browser check as **not run**, not passed; do not bypass certificate, sandbox or network policy.

Co-located tests under [`src/lib/site-hosting/`](../../src/lib/site-hosting/) cover host/policy rejection, per-project phase progression, explicit owner approval, preserved live releases during edits, expiring signed previews, traversal rejection, immutable builds, binary asset signature validation, bounded request parsing, site/preview/visitor SQLite isolation, session revocation, login throttling with reset-on-success, visitor-scoped record deletes, ETag/304 revalidation, hit analytics, preview login fidelity, disk usage and revision file listing. The private consistency suite additionally covers revision cleanup: fencing against a concurrent backup capture, repeat runs counting no phantom removals, and crash-after-removal recovery. An owner-route test in [`src/app/api/user/sites/route.test.ts`](../../src/app/api/user/sites/route.test.ts) verifies bot/workspace header rejection and the CSRF origin guard. The native dependency must match the Node ABI; the production container uses Node 20.

Before production acceptance, exercise a clean deployment: request a quotes site in chat, inspect the saved plan/design, build two pages, preview both, reject/edit a preview, approve and deploy, verify unknown/paused hosts, provision a visitor, verify login/private records, start a maintenance cycle, verify old release availability and test rollback. These deployed checks require actual PostgreSQL, DNS/TLS and browser sessions; unit tests do not establish that production infrastructure is configured.
