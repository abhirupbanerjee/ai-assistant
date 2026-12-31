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
"${clean[@]}" TASK_TEST_SOCKET="$root/socket" node -r tsx/cjs scripts/test-agent-registry.cjs
"${clean[@]}" PRIVATE_PROJECTS_ENABLED=true PROJECT_TEST_SOCKET="$root/socket" \
  PROJECT_TEST_PORT=5432 PROJECT_TEST_USER=pilot node --import tsx scripts/test-project-continuity.cjs
