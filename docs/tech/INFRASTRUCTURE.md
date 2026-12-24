# Deploy, upgrade and restore AI Assistant

Use the [local quick start](../../README.md#run-locally) for development. Production uses [Compose](../../docker-compose.yml) and the [Make release wrapper](../../scripts/release-compose.py). Run commands from the repository root. These instructions describe the checkout, not the state of a particular VM.

## Prepare a fresh host

1. Install Git, Make, Python 3, Docker Engine and Compose v2. Verify `docker compose version` and `make help`. Check free disk for images, application files, index growth and a separate backup. Record the repository revision with `git rev-parse HEAD`.
2. Point the application hostname at your proxy. For the bundled Traefik configuration allow inbound HTTP and HTTPS. Review published ports in Compose and restrict PostgreSQL, Redis and Qdrant to trusted networks. Verify the public hostname and certificate before entering credentials.
3. Create a private `.env` from [the template](../../.env.example) on a new installation. Keep deployment secrets outside version control. Compose reads `.env` by default. Next.js development reads `.env.local`. Check exported shell variables too, as they can override Compose inputs.
4. Set these values for the bundled stack. Replace each placeholder with your own value. Use independent secrets from `openssl rand -hex 32`. Hex avoids URL delimiters in the database password. Configure a provider and [sign-in](../user_manuals/ADMIN_GUIDE.md#sign-in-and-roles) before accepting users.

```dotenv
COMPOSE_PROFILES=postgres,qdrant
DOMAIN=assistant.example.org
NEXTAUTH_URL=https://assistant.example.org
ACME_EMAIL=operations@example.org
DATABASE_PROVIDER=postgres
POSTGRES_USER=policybot
POSTGRES_DB=policybot
POSTGRES_PASSWORD=<database-secret>
ADMIN_EMAILS=<administrator-email>
NEXTAUTH_SECRET=<session-secret>
DATA_SOURCE_ENCRYPTION_KEY=<64-hex-characters>
BROWSER_WORKER_SHARED_SECRET=<worker-secret>
BROWSER_ALLOWLIST=
```

The app service constructs its own `DATABASE_URL` from `POSTGRES_*` and uses service names for Redis, Qdrant and the browser worker. Changing only the template's localhost URL will not select an external database. For a managed service, inspect and override the effective service settings and dependencies for both app and worker.

## Start and verify

| Scope | Start | Rebuild and start | Stop |
| --- | --- | --- | --- |
| App and infrastructure | `make up-app` | `make build-app` | `make down-app` |
| Full stack including Drive | `make up` | `make build` | `make down` |
| Drive connector only | `make up-connector` | `make build-connector` | `make down-connector` |
| App with preview converter | `make up-preview` | `make build-preview` | `make down-preview` stops just the converter |

Use `make build-app` for a first installation without Drive. For the full stack, prepare `CONNECTOR_BEARER_TOKEN` and the credential mount specified in the [Drive overlay](../../services/drive-connector/docker-compose.connector.yml). Check `make status` and `docker compose logs --tail=100 app browser-worker`. Review logs locally and redact sensitive information before sharing.

Verify PostgreSQL initialization and application migrations, sign in, send a chat, retrieve a known category document and reopen an output. Test a second account outside the category. A running container alone does not establish readiness. If startup fails, check the selected profiles, database password and volume, write permissions on data mounts, and [tenancy flag dependencies](AI-API-Setup-Redesign.md).

## Building on small VMs

Run `docker build --target builder --progress=plain .` to test the application build without starting services. The release command `make build` also starts services after a successful image build.

`npm run build` generates route types and checks the application with `tsconfig.build.json` before compilation. A type error stops the build. After “Application and route types verified”, Next skips its duplicate check. Keep `npm run type-check` in CI for the wider project, including tests and scripts.

By default production builds reuse incremental TypeScript data and leave Turbopack disk caching off to reduce peak RAM. On a larger builder, set `POLICYBOT_TURBOPACK_CACHE=1` in the shell before `npm run build` or in the Compose environment for faster repeated builds. For a direct Docker build, pass `--build-arg POLICYBOT_TURBOPACK_CACHE=1`. Development caching is independent.

Run `node --test scripts/test-production-build.mjs` after a local build to verify type coverage and standalone packaging.

## Optional services

Add profiles to the existing comma-separated list. Keep the base profiles when adding features.

| Feature | Required checks |
| --- | --- |
| [Champ and comparisons](champ.md) | Add `background` for `task-worker`. Let the app finish migrations first. Check worker heartbeat, app policy and worker host acceptance with a test URL. |
| [Browser](browser-operations.md) | The browser worker is a separate service. Match the shared secret, sandbox policy and allowed hosts. [Saved sign-ins](cloud-profiles.md) require separate credentials. |
| [Artifact previews](../presentation-workflow.md) | Enable `ARTIFACT_PREVIEW_ENABLED=true`, configure `ARTIFACT_GOTENBERG_URL` and use the preview targets. Check `make logs-preview` if conversion fails. |
| [Sites](../features/site-hosting.md) | Provision wildcard routing, TLS, signing secret and local storage. Run `make site-preflight` and verify a signed preview with the matching worker before approval. |
| [Local models](../features/LLM.md) | Add `ollama`, set the service URL and provision weights. Test inference and embeddings separately. |
| [Connectors](../features/connectors.md) | Add `github` or `notion` for the corresponding REST sidecars. Hosted Notion and selected-source reads have their own switches. |

## Upgrade and recovery

1. Record the release, Compose project, active profiles, custom overlays, image identifiers and actual mounts. Check `docker compose ps` and inspect mounts before assuming a volume name. Preserve the previous configuration and keys securely.
2. Drain queued work and pause writes. Back up PostgreSQL with a compatible dump tool, application files under `./data/app`, configuration, connector credentials, Qdrant collections and any persistent Redis state needed for recovery. Preserve the certificate volume. Use consistent snapshots or stop writers before copying data. For hosted sites follow the [coordinated backup and restore procedure](../features/site-hosting.md#maintenance-and-limits) including `make backup-sites`. A database dump alone omits site files.
3. Check backup exit codes, sizes and checksums. Restore to an isolated host and test sign-in, retrieval, files and site records before relying on the backup. Keep the original volumes until the restore passes.
4. Rebuild the selected scope. Recheck migrations before admitting jobs. Use `make backfill-tenancy` only as part of the [tenancy migration](AI-API-Setup-Redesign.md). Verify counts and access before enabling dependent settings.
5. Repeat the smoke checks above and the affected feature checks. If a release fails, stop new work and restore the previous compatible images and configuration. If the schema or files are incompatible, recover the matched snapshot together. Reconcile in-flight jobs before resuming schedules.
