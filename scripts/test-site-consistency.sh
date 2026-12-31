#!/usr/bin/env bash
# Offline after prerequisites. No default socket, inherited PG settings, or .env.
set -euo pipefail
umask 077
src=$(cd "$(dirname "$0")/.." && pwd -P)
node=${NODE20:-/home/ab/.nvm/versions/node/v20.20.2/bin/node}
pg=${PGBIN:?Set PGBIN to the directory containing initdb and pg_ctl}
root=$(mktemp -d /tmp/site-consistency-test.XXXXXXXX)
mkdir -p "$root"/{app,home,tmp,data,socket}
clean=(env -i HOME="$root/home" TMPDIR="$root/tmp" LC_ALL=C PATH="$(dirname "$node"):$pg:/usr/bin:/bin")
cleanup() {
  if [[ -f "$root/cluster/postmaster.pid" ]]; then
    "${clean[@]}" "$pg/pg_ctl" -D "$root/cluster" -m immediate -w stop >/dev/null || return 1
  fi
  rm -rf -- "$root"
}
trap cleanup EXIT
cd "$root/app"
cp -a "$src"/{src,tsconfig.json,package.json,Makefile} .
mkdir scripts public
cp "$src/public/solution-engine.js" public/
cp "$src/scripts/"{site-consistency.cjs,site-release-guards.cjs,site-backup.test.cjs,backup-sites.sh} scripts/
ln -s "$src/node_modules" node_modules
cat > register.cjs <<'JS'
require('tsconfig-paths').register({baseUrl:process.cwd(),paths:require('./tsconfig.json').compilerOptions.paths});
const ts = require('typescript');
require.extensions['.ts'] = (mod,file) => mod._compile(ts.transpileModule(require('node:fs').readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText,file);
JS
"${clean[@]}" "$node" -e 'if(process.versions.node.split(".")[0]!=="20") throw Error("Node 20 required");const db=require("better-sqlite3") (":memory:");console.log(process.version, db.prepare("select sqlite_version() as sqlite").get());db.close()'
"${clean[@]}" "$pg/initdb" -D "$root/cluster" -U site_fixture --auth=trust --no-locale >/dev/null
"${clean[@]}" "$pg/pg_ctl" -D "$root/cluster" -l "$root/postgres.log" -o "-h '' -k $root/socket -p 55439" -w start >/dev/null
"${clean[@]}" "$pg/createdb" -h "$root/socket" -p 55439 -U site_fixture consistency_fixture
"${clean[@]}" DATA_DIR="$root/data" SITE_TEST_ROOT="$root" "$node" -r ./register.cjs --test scripts/{site-consistency,site-release-guards}.cjs
for name in backup_fixture restore_fixture; do
  "${clean[@]}" "$pg/createdb" -h "$root/socket" -p 55439 -U site_fixture "$name"
done
"${clean[@]}" SITE_TEST_ROOT="$root" "$node" -r ./register.cjs --test scripts/site-backup.test.cjs
