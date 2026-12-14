#!/bin/sh
# Host default is Compose's bind source. Inside a maintenance container set
# DATA_DIR=/app/data and mount OUTPUT_DIR separately. Never source .env here.
set -eu
umask 077
cd "$(dirname "$0")/.."
: "${DATABASE_URL:?Incomplete backup: explicit registry DATABASE_URL required}"
export DATA_DIR="${DATA_DIR:-data/app}"
output=${1:-${OUTPUT_DIR:-backups/sites}}
mkdir -p -- "$output"
output=$(cd "$output" && pwd -P)
stage=$(mktemp -d "$output/.site-backup.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
trap 'exit 1' HUP INT TERM
if ! node src/lib/db/compat/site-backup.cjs "$stage" || ! tar -czf "$stage/bundle" -C "$stage" site_projects.sql databases immutable.tar.gz; then
  echo 'Incomplete site backup; no new archive published.' >&2
  exit 1
fi
archive="$output/sites-$(date -u +%Y%m%dT%H%M%SZ)-${stage##*.}.tar.gz"
ln -- "$stage/bundle" "$archive" # atomic, same filesystem, never overwrite
printf 'Complete site backup: %s\n' "$archive"
