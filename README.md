# AI Assistant

AI Assistant is a self-hosted Next.js application for working with organizational knowledge, running recurring checks and reviewing software. Administrators choose which models, tools and external services are available. A cloud provider or connector can receive content from a request even when the databases run on your infrastructure.

## Choose a workspace

| Start here | What you can do |
| --- | --- |
| [Chat](docs/user_manuals/USER_GUIDE.md) · `/chat` | Ask questions about category documents and uploads, inspect citations and work with generated files. |
| [Projects](docs/features/projects.md) · `/projects` | Keep related chats, files and decisions together in a private project. |
| [Champ](docs/tech/champ.md) · `/champ` | Test a public source, preview a recurring brief and review changes in My Day. |
| [Dev](docs/tech/dev.md) · `/dev` | Review a repository or website revision. Checks, changes and publication have separate controls. |
| [Sites](docs/features/site-hosting.md) · `/sites` | Build and preview a website, then approve a specific revision for deployment. |

Access depends on the installation, organization, category and user. For integrations, use a [standalone or embedded workspace](docs/features/workspace-chatbot.md) for interactive chat or an [Agent Bot](docs/features/agent-bot.md) for API jobs.

## Run locally

Use Node.js 24 and npm 11. Run `nvm install && nvm use` to match the [Dockerfile](Dockerfile). Use Docker Compose v2 and an isolated development machine. The [local stack](docker-compose.local.yml) publishes database and cache ports on the host. Keep them off public networks.

1. From the repository root, run `npm ci --strict-peer-deps --engine-strict` as in the Docker build. Run `node scripts/test-native-runtime.cjs` to check the installed native modules. For a new checkout, copy `.env.example` to `.env.local`. Keep existing settings if the file already exists.
2. Edit the following entries in [the example configuration](.env.example). Replace the placeholders in your local copy. Generate a separate value with `openssl rand -hex 32` for each secret. Use the same database password in both locations.

   ```dotenv
   DATABASE_PROVIDER=postgres
   POSTGRES_USER=policybot
   POSTGRES_DB=policybot
   POSTGRES_PASSWORD=<database-secret>
   DATABASE_URL=postgresql://policybot:<database-secret>@localhost:5432/policybot
   QDRANT_HOST=localhost
   QDRANT_PORT=6333
   REDIS_URL=redis://localhost:6379
   NEXTAUTH_URL=http://localhost:3000
   NEXTAUTH_SECRET=<session-secret>
   ADMIN_EMAILS=<your-email>
   CREDENTIALS_ADMIN_PASSWORD=<initial-password>
   DATA_SOURCE_ENCRYPTION_KEY=<64-hex-characters>
   ```

3. Configure a [model provider](docs/features/LLM.md) such as `OPENAI_API_KEY` and clear unused example keys. The application requires PostgreSQL even though the template still lists SQLite. SQLite stores individual hosted sites and their previews.
4. On a fresh volume, use this override because the local Compose service sets its own password above the env file. For an existing volume use its current password. Changing the environment does not reset an initialized database.

   ```sh
   docker compose --env-file .env.local -f docker-compose.local.yml -f - up -d postgres qdrant redis <<'YAML'
   services:
     postgres:
       environment:
         POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD in .env.local}
   YAML
   docker compose -f docker-compose.local.yml ps
   docker compose -f docker-compose.local.yml exec postgres pg_isready -U policybot
   npm run dev
   ```

5. Open [localhost](http://localhost:3000), sign in as the first listed administrator and check the server log for migration errors. Confirm an active model is available, send a short message and reload the thread. After confirming access, remove the bootstrap password from the environment and restart. Stop local dependencies with `docker compose -f docker-compose.local.yml down`.

## Deploy and develop

- [Deployment and recovery](docs/tech/INFRASTRUCTURE.md) covers production `.env`, Make targets, worker profiles, storage and upgrades. [Administration](docs/user_manuals/ADMIN_GUIDE.md) covers access, providers and retention.
- [Architecture and storage](docs/tech/DB-techstack.md) maps the request flow and database migrations. [API guide](docs/API/API_SPECIFICATION.md) distinguishes application routes from external integrations.
- Run `npm run type-check`, `npm run lint` and `npm test` for the standard checks. Some integrations require isolated services. Follow the feature guide before running those fixtures. Review generated changes after `npm run build` because the prebuild step rewrites database types.

See the [documentation index](docs/INDEX.md) for all guides and the [PolyForm Noncommercial 1.0.0 license](LICENSE) for terms.
