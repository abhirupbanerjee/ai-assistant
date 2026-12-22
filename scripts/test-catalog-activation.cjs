// PGBIN="$(pg_config --bindir)" node scripts/test-catalog-activation.cjs
// Run the real catalog SQL and HTTP handlers in a private socket-only cluster.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Pool } = require('pg');
const { Kysely, PostgresDialect, sql } = require('kysely');
const ts = require('typescript');

delete process.env.DATABASE_URL;
delete process.env.MODEL_CATALOG_READS;
require('tsconfig-paths').register({ baseUrl: process.cwd(), paths: { '@/*': ['src/*'] } });
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText, file);

function stub(name, exports) {
  const file = require.resolve('@/lib/' + name);
  require.cache[file] = { filename: file, id: file, loaded: true, exports };
}

async function setup(pool) {
  const schema = fs.readFileSync('src/lib/db/schema/postgres.sql', 'utf8');
  const migrations = fs.readFileSync('src/lib/db/kysely.ts', 'utf8');
  // Reuse the application DDL without running unrelated startup jobs.
  const table = (source, name) => {
    const start = source.indexOf('CREATE TABLE IF NOT EXISTS ' + name + ' (');
    assert.ok(start >= 0, name);
    return source.slice(start).match(/^[\s\S]+?\n *\)/)[0] + ';';
  };
  await pool.query([
    table(schema, 'llm_providers'), table(schema, 'enabled_models'),
    'ALTER TABLE enabled_models ADD COLUMN capability_tier text, ADD COLUMN capability_scores jsonb;',
    'CREATE TABLE organizations(id integer PRIMARY KEY);',
    table(migrations, 'providers'), table(migrations, 'model_catalog'), table(migrations, 'organization_deployment'),
    "INSERT INTO providers(id,name) VALUES ('anthropic','Claude'),('openai','OpenAI'),('gemini','Gemini');",
    'INSERT INTO llm_providers(id,name) SELECT id,name FROM providers;',
  ].join('\n'));
}

async function exercise(db, pool) {
  const id = 'claude-sonnet-4-6';
  const claude = { id, providerId: 'anthropic', displayName: id, maxInputTokens: 1000000, maxOutputTokens: 32000 };
  const routes = { route2Enabled: true };
  stub('db/kysely', { getDb: async () => db, sql, transaction: fn => db.transaction().execute(fn) });
  stub('db/compat/config', { getRoutesSettings: async () => routes });
  stub('auth', { getCurrentUser: async () => ({ id: 1, isAdmin: true }), requireElevated: async () => true });
  stub('threads', { getThread: async () => ({}) });
  stub('db/compat', { getThreadById: async () => ({}) });
  stub('db/compat/threads', { projectDefaults: async () => null });
  stub('llm-client', { supportsInternalCompletionModel: () => true });
  stub('model-quality', { invalidateQualityCache() {} });
  stub('services/model-discovery', { discoverModels: async () => ({ success: true, models: [claude] }) });

  const { syncProviderCatalog } = require('@/lib/services/catalog-sync');
  const { updateProvider } = require('@/lib/db/compat/llm-providers');
  const { activateDeployedModels } = require('@/lib/db/compat/catalog-activation-migration');
  const admin = require('@/app/api/admin/llm/models/route');
  const model = require('@/app/api/admin/llm/models/[...id]/route');
  const fresh = require('@/app/api/models/route');
  const thread = require('@/app/api/threads/[threadId]/model/route');
  const params = { params: { id: [id] } };
  async function add(...models) {
    const res = await admin.POST({ json: async () => ({ models }) });
    assert.equal(res.status, 200);
  }
  async function check(label, status, deployed, visible) {
    const list = await (await admin.GET({ url: 'http://localhost/api/admin/llm/models' })).json();
    const entry = list.models.find(m => m.id === id);
    assert.equal(entry.enabled, deployed, label);
    assert.equal(entry.catalogStatus, status, label);
    const a = await (await fresh.GET()).json();
    const b = await (await thread.GET({}, { params: { threadId: 'fixture' } })).json();
    const expected = routes.route2Enabled ? ['gemini-test', 'gpt-test', ...(visible ? [id] : [])].sort() : [];
    for (const rows of [a.models, b.availableModels]) {
      assert.deepEqual(rows.map(m => m.id).sort(), expected, label);
    }
    console.log('PASS', label);
  }

  await add({ id: 'gpt-test', providerId: 'openai', displayName: 'GPT' },
    { id: 'gemini-test', providerId: 'gemini', displayName: 'Gemini' });
  assert.deepEqual((await syncProviderCatalog('anthropic')).newModels, [id]);
  await check('discovered only', 'new', false, false);
  await add({ ...claude, enabled: false });
  await check('disabled add preserves new', 'new', false, false);
  await add(claude);
  await check('sync then add', 'active', true, true);
  assert.equal((await syncProviderCatalog('anthropic')).unchanged, 1);
  await check('repeat sync', 'active', true, true);
  assert.equal((await model.DELETE({}, params)).status, 200);
  await check('remove', 'retired', false, false);
  await add({ ...claude, enabled: false });
  await check('disabled add preserves retirement', 'retired', false, false);
  await add({ ...claude, enabled: true });
  await check('explicit re-add', 'active', true, true);
  assert.equal((await model.DELETE({}, params)).status, 200);
  await add(claude);
  await check('remove then re-add through defaults', 'active', true, true);

  await updateProvider('anthropic', { enabled: false });
  await updateProvider('anthropic', { name: 'Anthropic' });
  await check('provider disabled', 'active', true, false);
  process.env.MODEL_CATALOG_READS = 'off';
  await check('legacy provider disabled', undefined, true, false);
  await updateProvider('anthropic', { enabled: true });
  await check('legacy provider enabled', undefined, true, true);
  delete process.env.MODEL_CATALOG_READS;
  await check('catalog provider enabled', 'active', true, true);
  routes.route2Enabled = false;
  await check('route disabled', 'active', true, false);
  routes.route2Enabled = true;

  // Reproduce pre-fix states. Only a matching global, enabled pair is repairable.
  await pool.query('INSERT INTO organizations VALUES (1)');
  for (const [label, change, status, deployed] of [
    ['retired upstream', "UPDATE model_catalog SET status='retired' WHERE id=$1", 'retired', true],
    ['org only', 'UPDATE organization_deployment SET org_id=1 WHERE catalog_id=$1', 'new', false],
    ['disabled deployment', 'UPDATE organization_deployment SET enabled=false WHERE catalog_id=$1', 'new', false],
    ['legacy disabled', 'UPDATE enabled_models SET enabled=0 WHERE id=$1', 'new', true],
    ['matching enabled records', null, 'active', true],
  ]) {
    await pool.query('BEGIN');
    try {
      await pool.query("UPDATE model_catalog SET status='new' WHERE id=$1", [id]);
      if (change) await pool.query(change, [id]);
      await activateDeployedModels(db);
      await activateDeployedModels(db);
      await check('repair: ' + label, status, deployed, status === 'active');
    } finally {
      await pool.query('ROLLBACK');
    }
  }
}

async function main() {
  assert.ok(process.env.PGBIN, 'Set PGBIN to the PostgreSQL bin directory');
  const dir = fs.mkdtempSync('/tmp/catalog-activation-');
  const data = path.join(dir, 'data');
  const run = (cmd, ...args) => execFileSync(path.join(process.env.PGBIN, cmd), args, {
    env: { LC_ALL: 'C', PATH: process.env.PATH, HOME: dir },
  });
  try {
    run('initdb', '-D', data, '-U', 'fixture', '-A', 'trust', '--no-locale', '--encoding=UTF8');
    run('pg_ctl', '-D', data, '-l', path.join(dir, 'pg.log'), '-o', "-h '' -k " + dir, '-w', 'start');
    const pool = new Pool({ host: dir, port: 5432, database: 'postgres', user: 'fixture', max: 1 });
    const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
    try {
      await setup(pool);
      await exercise(db, pool);
    } finally {
      await db.destroy();
    }
  } finally {
    if (fs.existsSync(path.join(data, 'postmaster.pid'))) run('pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
