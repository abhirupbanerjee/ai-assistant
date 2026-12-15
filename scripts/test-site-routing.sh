#!/usr/bin/env bash
# Offline, Linux. Run from the checkout; never reuse a registry or a build.
set -euo pipefail
umask 077
src=$(cd "$(dirname "$0")/.." && pwd -P)
node=${NODE20:-/home/ab/.nvm/versions/node/v20.20.2/bin/node}
root=$(mktemp -d /tmp/site-routing.XXXXXXXX)
trap 'rm -rf -- "$root"' EXIT
mkdir -p "$root"/{home,tmp,cache,config,bin,data,app}
ln -s "$node" "$root/bin/node"
clean=(env -i HOME="$root/home" TMPDIR="$root/tmp" XDG_CACHE_HOME="$root/cache" XDG_CONFIG_HOME="$root/config" npm_config_cache="$root/cache/npm" npm_config_offline=true NEXT_TELEMETRY_DISABLED=1 DATA_DIR="$root/data" PATH="$root/bin")
cd "$root/app"
cp -a "$src"/{node_modules,tsconfig.json,package.json,package-lock.json} .
run() { "${clean[@]}" node "$@"; }
run -e 'if(process.version!=="v20.20.2") throw Error("need Node 20.20.2"); const db=require("better-sqlite3")(":memory:"); console.log(process.version,"ABI",process.versions.modules,"SQLite",db.prepare("select sqlite_version() v").get().v);db.close()'
cat > register.cjs <<'JS'
require('tsconfig-paths').register({baseUrl:process.cwd(),paths:require('./tsconfig.json').compilerOptions.paths});
const ts = require('typescript');
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(require('fs').readFileSync(file,'utf8'), {
  compilerOptions: {target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}
}).outputText,file);
JS
if [[ ${1:-} == --full ]]; then
  cp -a "$src"/{src,public,scripts,eval,next.config.ts,postcss.config.mjs} .
  mkdir -p docs/examples; cp "$src/docs/examples/pocket-notes.build.json" docs/examples/
  # Run the package prebuild only on the copy. Attempt both checks independently.
  rc=0
  mkdir -p "$root/worker"
  cp -a "$src/services/browser-worker"/{node_modules,src,tsconfig.json,package.json} "$root/worker/"
  run "$root/worker/node_modules/typescript/bin/tsc" -p "$root/worker" && run --test "$root/worker/dist/site-smoke.test.js" || rc=1
  run --require ./register.cjs --test scripts/site-release-guards.cjs || rc=1
  run --require ./register.cjs --test src/lib/site-hosting/*.test.ts src/app/api/user/sites/route.test.ts || rc=1
  "${clean[@]}" /bin/sh -c "$(run -p 'require("./package.json").scripts.prebuild')"
  run node_modules/typescript/bin/tsc --noEmit || rc=1
  run node_modules/next/dist/bin/next build || rc=1
  exit "$rc"
fi
mkdir -p src/{lib/db/compat,app/api}
cp "$src/src/middleware.ts" src/
cp "$src/src/lib/auth-cookie.ts" src/lib/
cp -a "$src/src/lib/site-hosting" src/lib/
cp "$src/src/lib/db/compat/site-runtime.ts" src/lib/db/compat/
cp -a "$src/src/app/api/site-runtime" src/app/api/
cp -a "$src/src/app/privacy-policy" src/app/
cp "$src/scripts/site-routing-http.cjs" .
cp "$src/docs/examples/pocket-notes.build.json" .
cat > src/lib/db/compat/index.ts <<'TS'
export * from './site-runtime';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
type Row = { id: string; subdomain: string; paused: boolean; live_revision: string; draft_revision: string };
export async function getSiteBySubdomain(name: string): Promise<Row | undefined> {
  const rows: Row[] = JSON.parse(await readFile(join(process.env.DATA_DIR!, 'registry.json'), 'utf8'));
  return rows.find(row => row.subdomain === name);
}
TS
if [[ ${1:-} == --browser ]]; then
  mkdir -p src/app/sites
  cp "$src/src/app/sites/VisualReview.tsx" src/app/sites/
  cp "$src/scripts/"{site-pocket-browser.cjs,site-review-browser.cjs} .
  "${clean[@]}" NODE_ENV=test CHROME_BIN="${CHROME_BIN:?Set CHROME_BIN to an installed sandbox-capable Chromium executable}" node --require ./register.cjs site-pocket-browser.cjs
  "${clean[@]}" NODE_ENV=test CHROME_BIN="$CHROME_BIN" node site-review-browser.cjs
  exit
fi
run --require ./register.cjs --test src/lib/site-hosting/{middleware,runtime}.test.ts
printf '%s\n' 'export default function Layout({children}:{children:React.ReactNode}) {return <html><body>{children}</body></html>}' > src/app/layout.tsx
printf '%s\n' "module.exports={serverExternalPackages:['better-sqlite3'],experimental:{cpus:2}}" > next.config.js
# Keep unrelated site management modules out of the fixture type-check.
find src/lib/site-hosting -type f ! -name runtime.ts ! -name http.ts ! -name policy.ts ! -name paths.ts ! -name store.ts ! -name tokens.ts -delete
run node_modules/next/dist/bin/next build --webpack
run --require ./register.cjs site-routing-http.cjs
