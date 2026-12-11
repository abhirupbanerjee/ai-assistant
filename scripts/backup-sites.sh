#!/bin/sh
# Coherent backup of hosted website data for AI Assistant.
#
# Backs up, for every site project directory under DATA_DIR/sites:
#   - each SQLite database (site.sqlite, revisions/*/preview.sqlite) using
#     SQLite's ONLINE BACKUP API via the bundled better-sqlite3 runtime, so
#     no cold-copy of a live WAL file is ever taken
#   - the immutable revision files as-is
#
# Also dumps the PostgreSQL site_projects registry (control-plane) when
# DATABASE_URL is set, so projects and their data stay reconcilable.
#
# Usage:
#   sh scripts/backup-sites.sh [output-dir]
#   DATA_DIR=/path/to/data OUTPUT_DIR=/backups sh scripts/backup-sites.sh
#
# Restore notes:
#   - Untar the archive into DATA_DIR/sites/<project-id>/ (archive contains
#     per-project .tar.gz files, plus backups/<db>.backup files replacing the
#     live database files).
#   - Restore the registry dump with psql before restarting the app.
#   - Always restore registry and site data together; a mismatched pair is
#     reconciled by the operator, never automatically.
set -eu

DATA_DIR="${DATA_DIR:-data}"
OUTPUT_DIR="${OUTPUT_DIR:-backups/sites}"
APP_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TARGET="$APP_ROOT/${1:-$OUTPUT_DIR}/$STAMP"

mkdir -p "$TARGET"
echo "Site data backup → $TARGET"

# --- Registry (PostgreSQL site_projects) ---------------------------------
if [ -n "${DATABASE_URL:-}" ] && command -v pg_dump >/dev/null 2>&1; then
  echo "Dumping site_projects registry…"
  pg_dump "$DATABASE_URL" --table site_projects --data-only --column-inserts > "$TARGET/site_projects.sql" 2>/dev/null \
    || echo "WARN: registry dump failed (continuing with site data only)"
else
  echo "WARN: DATABASE_URL or pg_dump unavailable — registry NOT backed up."
fi

# --- Per-site SQLite (online backup API) + revision files -----------------
node - "$APP_ROOT" "$TARGET" <<'EOF'
const { createRequire } = require('node:module');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const appRoot = process.argv[2];
const target = process.argv[3];
const dataDir = process.env.DATA_DIR || 'data';
const sitesRoot = path.resolve(appRoot, dataDir, 'sites');

async function main() {
  if (!fs.existsSync(sitesRoot)) { console.log('No sites directory; nothing to back up.'); return; }
  // The app's bundled better-sqlite3 matches the container ABI; prefer it over any system sqlite3 CLI.
  const require2 = createRequire(path.join(appRoot, 'package.json'));
  const Database = require2('better-sqlite3');

  for (const id of fs.readdirSync(sitesRoot)) {
    const projectDir = path.join(sitesRoot, id);
    if (!fs.statSync(projectDir).isDirectory()) continue;
    const safeId = id.replace(/[^a-zA-Z0-9-]/g, '_');
    const projectOut = path.join(target, safeId);
    fs.mkdirSync(projectOut, { recursive: true });
    const dbs = ['site.sqlite'];
    const revisionsDir = path.join(projectDir, 'revisions');
    if (fs.existsSync(revisionsDir)) {
      for (const rev of fs.readdirSync(revisionsDir)) dbs.push(`revisions/${rev}/preview.sqlite`);
    }
    for (const rel of dbs) {
      const dbPath = path.join(projectDir, rel);
      if (!fs.existsSync(dbPath)) continue;
      const db = new Database(dbPath, { readonly: true, fileMustExist: true });
      try { await db.backup(path.join(projectOut, `${rel.split('/').pop()}.backup`)); } // online backup API: coherent even under load
      finally { db.close(); }
    }
    // Immutable revision files archive directly.
    execFileSync('tar', ['-czf', path.join(projectOut, 'files.tar.gz'), '-C', projectDir, 'revisions'], { stdio: 'inherit' });
    console.log(`Backed up ${id}`);
  }
}
main().catch(e => { console.error('Backup failed:', e.message); process.exit(1); });
EOF

# --- Bundle everything -----------------------------------------------------
tar -czf "$TARGET.tar.gz" -C "$TARGET" .
rm -rf "$TARGET"
echo "Done: $TARGET.tar.gz"
echo "Verify integrity before trusting: tar -tzf $TARGET.tar.gz"
