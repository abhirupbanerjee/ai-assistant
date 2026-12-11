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
6. Approve the exact preview revision, then choose **Deploy approved revision**. Publication does not provision DNS or a TLS certificate; operators must prepare hosting first.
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

Writes require JSON and an exact matching Origin. Public collection writes and cross-user updates are rejected. Optional site login gates pages and data. Preview uses a synthetic visitor and its own records; preview changes never reach the live database. Rollback restores files and collection access policy, not data or passwords. When changing an access policy from private to public, previous user-scoped records are not exposed as public data.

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

### Local development

Use an HTTP localhost-subdomain setup with a matching canonical app URL and site base URL, including the same port. A hosts-file/DNS resolver may be required for wildcard localhost names. Production forbids HTTP hosting. Preview links and auth use non-secure host-only cookies in development, so development mode is not a production security model.

## Maintenance and limits

- Defaults: 10 projects per owner, 20 stored revisions per project, 20 HTML pages/80 source files per revision, 5 MiB combined source/seed content, 20 collections, 1,000 records per collection, 16 KiB per record, approximately 64 MiB SQLite database size, 1,000 visitor accounts and 5,000 live sessions. These are server-enforced limits, not model instructions.
- **Clean up superseded previews** removes unneeded draft revisions. Published releases are retained for rollback. If the release ceiling is reached entirely with deployed revisions, the operator must archive the project or explicitly manage retention; automatic destructive release pruning is not performed.
- Project files are removed before the registry row on delete, so a mid-cleanup failure leaves only retryable orphaned files, never a row that looks live while serving nothing. Reconcile the data volume against the registry during maintenance. Do not automatically delete directories with an in-flight build.
- SQLite handles are closed after each operation. Expired login throttle/session rows are purged during login. Password resets revoke sessions. Rate limiting is per username plus a bounded site-wide failure window; choose a trusted-edge rate limit for public traffic as well.
- Keep edge request limits and monitoring in place. Route failures are logged under SiteHosting; do not log credentials, cookies or preview tokens. Per-path page-view counts for live sites are available to owners in Websites (stats action) and via the hit table in the site database.
- Back up the registry **and** the site data volume together. [`scripts/backup-sites.sh`](../../scripts/backup-sites.sh) (also `make backup-sites`) snapshots the registry with `pg_dump` when configured and each site database with SQLite's online-backup API, then archives revision files — safe while the app is running. Restore notes are in the script header. Do not copy only the main database file while writers are active. Existing assistant backup/export routines do not automatically provide a coherent site backup.
- Rollback is front-end-only and preserves live data/accounts. Deploy seeds additively; they are not a reversible data migration. Expired preview links can be regenerated by the owner.
- Horizontal replication, shared/network-filesystem SQLite, arbitrary migrations and zero-downtime multi-instance coordination are out of scope. Take a backup before upgrades and test restore procedures before accepting important site data.

## Validation

Co-located tests under [`src/lib/site-hosting/`](../../src/lib/site-hosting/) cover host/policy rejection, per-project phase progression, explicit owner approval, preserved live releases during edits, expiring signed previews, traversal rejection, immutable builds, binary asset signature validation, bounded request parsing, site/preview/visitor SQLite isolation, session revocation, login throttling with reset-on-success, visitor-scoped record deletes, ETag/304 revalidation, hit analytics, preview login fidelity, disk usage and revision file listing. An owner-route test in [`src/app/api/user/sites/route.test.ts`](../../src/app/api/user/sites/route.test.ts) verifies bot/workspace header rejection and the CSRF origin guard. The native dependency must match the Node ABI; the production container uses Node 20.

Before production acceptance, exercise a clean deployment: request a quotes site in chat, inspect the saved plan/design, build two pages, preview both, reject/edit a preview, approve and deploy, verify unknown/paused hosts, provision a visitor, verify login/private records, start a maintenance cycle, verify old release availability and test rollback. These deployed checks require actual PostgreSQL, DNS/TLS and browser sessions; unit tests do not establish that production infrastructure is configured.
