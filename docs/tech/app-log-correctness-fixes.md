# App-log correctness fixes

## Confirmed scope

- Fix the GPT-6.1 Sol reasoning contract without changing other model contracts.
- Separate reciprocal-rank-fusion scores from cosine-similarity filtering.
- Prevent legacy-memory cleanup and output-format upgrades from destructively replaying.
- Preserve configuration fallbacks, agent tool caps, provider routes, and tenant filters.
- Do not run production migrations, collection repairs, or backfills during implementation.

## Implementation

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

## Implemented behavior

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

## Test environment

- Use Node 20, matching the application container, when running tests against an
  installed SQLite native module compiled for Node 20. Do not rebuild production
  dependencies just to accommodate a different terminal runtime.
- The optional real PostgreSQL regression requires an explicitly dedicated test
  database configured through `STARTUP_MIGRATION_TEST_DATABASE_URL`. It creates and
  removes a uniquely named schema. It never reads the application connection URL or
  loads environment files. Without opt-in, PostgreSQL behavior is tested offline.

## Validation results

- Combined model-policy, provider-boundary, tool-loop, retrieval, tenancy, and
  migration regressions: 121 passed, zero failed, one optional PostgreSQL test skipped.
- Project-wide TypeScript checking passed with incremental writes disabled.
- Diff whitespace validation passed.
- ESLint could not validate TypeScript: the existing repository configuration
  defines only ignore patterns, so the changed TypeScript files were skipped.
- No production provider calls, migrations, vector backfills, or deployment were run.

## Deployment checks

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
