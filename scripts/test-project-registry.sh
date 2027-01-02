#!/usr/bin/env bash
# Private Unix sockets only. No application database, provider credentials or live workers.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
pg=${PGBIN:?Set PGBIN to the PostgreSQL bin directory}
root=$(mktemp -d /tmp/projecttestsXXXXXXXX)
mkdir "$root"/{home,socket}
clean=(env -i HOME="$root/home" LC_ALL=C PATH="$(dirname "$(command -v node)"):$pg:/usr/bin:/bin")
cleanup() {
  if [[ -f "$root/cluster/postmaster.pid" ]]; then
    "${clean[@]}" pg_ctl -D "$root/cluster" -m fast -w stop >/dev/null || return 1
  fi
  rm -rf -- "$root"
}
trap cleanup EXIT
"${clean[@]}" initdb -D "$root/cluster" -U pilot -A trust --no-locale -E UTF8 >/dev/null
"${clean[@]}" pg_ctl -D "$root/cluster" -l "$root/pg.log" -o "-h '' -k $root/socket -p 5432" -w start
if [[ ${1:-} == --coverage ]]; then
  mkdir -p coverage
  "${clean[@]}" TASK_TEST_SOCKET="$root/socket" node --import tsx --enable-source-maps \
    --experimental-test-coverage --test-coverage-include='src/**/*.ts' \
    --test-reporter=spec --test-reporter-destination=stdout \
    --test-reporter=lcov --test-reporter-destination=coverage/lcov.info \
    --test src/lib/task-runs/champ.test.ts src/lib/projects/render-review.test.ts \
    src/lib/artifact-review/admin.test.ts src/lib/data-sources/csv-handler.test.ts \
    src/lib/llm/providers/mistral-messages.test.ts src/lib/mistral-ocr.test.ts \
    src/lib/tools/kb-imports.test.ts src/lib/upload-processing.test.ts \
    src/lib/site-hosting/proxy.test.ts src/lib/oauth-callback.test.ts scripts/test-oauth-flow.cjs \
    src/hooks/useOnlineStatus.test.ts
  test -s coverage/lcov.info
  exit
fi
"${clean[@]}" TASK_TEST_SOCKET="$root/socket" node -r tsx/cjs scripts/test-agent-registry.cjs
"${clean[@]}" TASK_TEST_SOCKET="$root/socket" node --import tsx --test src/lib/task-runs/champ.test.ts
"${clean[@]}" PGUSER=pilot PGDATABASE=postgres PGPORT=5432 CACHE_TEST_SOCKET="$root/socket" node --import tsx scripts/test-token-cache.cjs
"${clean[@]}" PRIVATE_PROJECTS_ENABLED=true TASK_TEST_SOCKET="$root/socket" node --import tsx scripts/test-dev-review-sites.cjs
"${clean[@]}" PRIVATE_PROJECTS_ENABLED=true PROJECT_TEST_SOCKET="$root/socket" \
  PROJECT_TEST_PORT=5432 PROJECT_TEST_USER=pilot node --import tsx scripts/test-project-continuity.cjs
