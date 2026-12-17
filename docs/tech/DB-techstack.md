# Architecture, data and capacity

## Follow a request

1. The Next.js App Router serves the [workspace pages](../../src/app/%28workspace%29/) and [API handlers](../../src/app/api/). The session identifies the user. The handler checks scope, ownership and feature settings.
2. [Chat](../../src/app/api/chat/) loads the thread, applies source and model selection, and builds context from permitted inputs. [Retrieval](../features/RAG.md), [project context](../features/projects.md) and [selected-source answers](../features/authoritative-kb-readonly.md) use different paths.
3. The [model layer](../features/LLM.md) handles provider requests. Tool calls depend on the active tool set and authorization. An external provider can process parts of the request. Streaming chat sends events while the request runs.
4. Thread records, generated files and their source references have separate storage. The [task worker](../../src/lib/task-runs/worker.ts) runs background work, and the [browser worker](../../services/browser-worker/) handles isolated browser operations. Neither replaces the application process.

## Storage map

| State | Where to inspect it | Operational consequence |
| --- | --- | --- |
| Users, organizations, threads, settings and task records | PostgreSQL 16 in Compose, [base schema](../../src/lib/db/schema/postgres.sql) and [startup migrations](../../src/lib/db/kysely.ts) | A fresh volume runs the schema script. Existing installations rely on application migrations. |
| Typed queries | [Kysely types](../../src/lib/db/db-types.ts) and [compatibility layer](../../src/lib/db/compat/) | Generated types describe query shapes. Check migration code for runtime-created tables. |
| Category retrieval | [Qdrant integration](../../src/lib/vector-store/) and PostgreSQL metadata | Verify the organization, collection, generation and embedding dimensions together. |
| File content | [Storage helpers](../../src/lib/storage.ts), `DATA_DIR` and application mounts | Restoring a database alone can leave broken file references. |
| Project search | [Project indexing](../../src/lib/projects/) and [search migration](../../src/lib/db/project-search-migration.ts) | Check queued indexing and file permissions separately from category search. |
| Hosted sites | PostgreSQL registry, revision files and separate live and preview SQLite stores | Keep one app instance on durable local storage. Use the [Sites backup procedure](../features/site-hosting.md). |
| Cache | [Redis client](../../src/lib/redis.ts) and Redis 7 in Compose | Check connectivity and cache settings before attributing stale results to the index. |

To inspect the effective schema on a migrated test database, use a read-only session in `psql`. This also covers tables added after the base schema was created.

```sql
SELECT table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
ORDER BY table_name, ordinal_position;
```

For a schema change, check fresh initialization and upgrade from a prior snapshot. Keep migrations idempotent, verify indexes and constraints and review the diff from `npm run db:types` against the intended database. Test organization isolation before activating new reads. See [tenancy rollout](AI-API-Setup-Redesign.md).

## Size the connection pool

[Kysely](../../src/lib/db/kysely.ts) reads these values per app process.

| Variable | Default | Meaning |
| --- | ---: | --- |
| `DATABASE_POOL_MAX` | 20 | Maximum connections per pool |
| `DATABASE_POOL_IDLE_TIMEOUT` | 30000 | Idle timeout in milliseconds |
| `DATABASE_POOL_CONNECTION_TIMEOUT` | 10000 | Connection timeout in milliseconds |

Reserve connections for administration, workers, maintenance and deployment overlap. With 100 available, 20 reserved and four simultaneous app pools, the upper bound is 20 connections per pool. This is a connection budget, not a user capacity estimate.

Measure query latency, waiting clients, disk and memory, Qdrant search time, Redis latency, browser concurrency, queue age and model rate limits under representative traffic. Increase one limit at a time and repeat the same workload. Before adding replicas, check local files, singleton jobs, migration ordering and site-hosting constraints. See [deployment and recovery](INFRASTRUCTURE.md).


## Historical verification of startup fixes

### Confirmed scope

- Fix the GPT-6.1 Sol reasoning contract without changing other model contracts.
- Separate reciprocal-rank-fusion scores from cosine-similarity filtering.
- Prevent legacy-memory cleanup and output-format upgrades from destructively replaying.
- Preserve configuration fallbacks, agent tool caps, provider routes, and tenant filters.
- Do not run production migrations, collection repairs, or backfills during implementation.

### Implementation

1. Add an exact mandatory-reasoning override for GPT-6.1 Sol. Exercise disabled
   workspace defaults and request-boundary normalization with mocked SDK requests.
2. Label query score semantics explicitly. Keep hybrid fallback results in the same
   fusion-score domain as successful hybrid results; apply cosine thresholds only
   to cosine scores. Cover zero-sparse, sparse-only, failure, and multi-collection paths.
3. Use transaction-scoped advisory locks and durable migration markers for legacy
   SQL/vector cleanup. Failed vector cleanup must remain retryable without blocking
   SQL startup. Consolidate PostgreSQL output upgrades into one atomic, versioned
   migration that preserves ZIP/audio and repairs identifiable mislabeled ZIPs.
   Remove SQLite write probes that mistake foreign-key failures for missing formats.
4. Add pure regression tests and run focused suites, lint, and type checking.

### Implemented behavior

- GPT-6.1 Sol always selects a supported reasoning effort, including when workspace
  chat inherits its disabled-thinking default. Older Sol and other point-release
  policies are unchanged.
- Vector queries identify whether scores are cosine similarity or reciprocal-rank
  fusion. Dense candidates retain their pre-search similarity threshold. Lexical
  matches and fused ranks are not incorrectly discarded by a cosine post-filter.
- Sparse failures use dense-only rank fusion so successful and fallback collections
  remain comparable. Tenant/document filters are unchanged in both search branches.
- Legacy SQL and vector cleanup have separate durable markers. Versioned migrations
  lock before checking their marker. Failed vector deletion is retried on later
  startup without replaying SQL cleanup.
- Output upgrades preserve audio/ZIP metadata and repair identifiable HTML/Markdown
  rows with ZIP filenames. PostgreSQL repairs are atomic and versioned; unexpected
  unsupported formats fail and roll back instead of being silently relabeled.
- SQLite upgrades inspect schema rather than inserting invalid parent references,
  preserve additional columns/types/indexes/triggers, and roll back failed rebuilds.

### Test environment

- Use Node 20, matching the application container, when running tests against an
  installed SQLite native module compiled for Node 20. Do not rebuild production
  dependencies just to accommodate a different terminal runtime.
- The optional real PostgreSQL regression requires an explicitly dedicated test
  database configured through `STARTUP_MIGRATION_TEST_DATABASE_URL`. It creates and
  removes a uniquely named schema. It never reads the application connection URL or
  loads environment files. Without opt-in, PostgreSQL behavior is tested offline.

### Validation results

- Combined model-policy, provider-boundary, tool-loop, retrieval, tenancy, and
  migration regressions: 121 passed, zero failed, one optional PostgreSQL test skipped.
- Project-wide TypeScript checking passed with incremental writes disabled.
- Diff whitespace validation passed.
- ESLint could not validate TypeScript: the existing repository configuration
  defines only ignore patterns, so the changed TypeScript files were skipped.
- No production provider calls, migrations, vector backfills, or deployment were run.

### Deployment checks

- Back up PostgreSQL and SQLite before deploying; deploy all app instances together
  so an older image cannot continue executing obsolete migrations.
- Confirm a GPT-6.1 Sol workspace request completes with tools enabled.
- Inspect chunk counts after filtering, not just vector-store result counts.
- Verify migration markers, retained ZIP/audio types, and one-time cleanup logs.
- Sparse-vector schema/coverage and configuration mounts remain separate operational
  checks; no automatic collection backfill or configuration change is included.
- Repeated process/module initialization and older additive migrations may still
  appear in logs; this change protects the destructive/data-rewriting operations,
  rather than redesigning application initialization or the backup scheduler.
