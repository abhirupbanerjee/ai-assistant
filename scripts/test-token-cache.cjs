// Run from repo root with node -r tsx/cjs scripts/test-token-cache.cjs.
// Set CACHE_TEST_SOCKET and PGPORT for a local test PostgreSQL instance.
// Temporary tables, one connection, no application database or provider calls.
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { Kysely, PostgresDialect } = require('kysely');
const { migrateTokenCache } = require('../src/lib/db/token-cache-migration');
const { runVersionedMigration } = require('../src/lib/db/compat/startup-migrations');
const { runWithContextAsync } = require('../src/lib/request-context');
const socket = process.env.CACHE_TEST_SOCKET;
assert(socket?.startsWith('/'), 'CACHE_TEST_SOCKET must be a local test socket directory');
const pool = new Pool({ host: socket, max: 1, options: '-c search_path=pg_temp' });
const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
function inject(id, value) {
  const filename = require.resolve(id);
  require.cache[filename] = { id: filename, filename, loaded: true, exports: value };
}
inject('../src/lib/db/kysely', { getDb: async () => db });
const usage = require('../src/lib/db/compat/token-usage');
const writes = [];
inject('../src/lib/db/compat/token-usage', { logTokenUsage(...args) {
  const write = usage.logTokenUsage(...args);
  writes.push(write);
  return write;
} });
const { recordTokenUsage } = require('../src/lib/token-logger');
const opus = 'claude-opus-5-6';
const near = (a, b) => assert.ok(typeof a === 'number' && Math.abs(a-b) < 1e-10, a+' != '+b);
async function check() {
  await pool.query(`
    CREATE TEMP TABLE _migrations(id text primary key);
    CREATE TEMP TABLE token_usage_log (
      user_id integer, category text, model text, total_tokens int, input_tokens int, output_tokens int,
      metadata_json text, organization_id int, credential_id text, created_at timestamptz default now());
    CREATE TEMP TABLE users(id int, email text, name text);
    INSERT INTO users VALUES(5,'test@example.com','Test');
    CREATE TEMP TABLE enabled_models(id text, provider_id text, input_cost_per_1m numeric, output_cost_per_1m numeric);
    INSERT INTO enabled_models VALUES ('claude-opus-5-6','anthropic',4,20),('claude-sonnet-5-6','anthropic',2,10);
    CREATE TEMP TABLE model_catalog AS SELECT * FROM enabled_models;
    INSERT INTO model_catalog VALUES ('gpt-6.3-astra','openai',1,5);
    INSERT INTO token_usage_log(model,total_tokens,category) VALUES ('legacy',123,'chat');
  `);
  for (const first of [true, false]) {
    assert.equal(await runVersionedMigration(db, 'token-cache-test', migrateTokenCache), first);
  }
  const sample = { input_tokens: 11, output_tokens: 9, cache_creation_input_tokens: 1000, cache_read_input_tokens: 2000 };
  process.env.MODEL_CATALOG_READS = 'on';
  await runWithContextAsync({ organizationId: 7 }, async () => {
    recordTokenUsage({ model: opus, category: 'chat', usage: sample, userId: 5, credentialId: 'test' });
    recordTokenUsage({ model: 'gpt-6.3-astra', category: 'workspace', usage: {
      input_tokens: 3011, input_tokens_details: {cached_tokens: 2000, cache_write_tokens: 1000}, output_tokens: 9 } });
    recordTokenUsage({ model: 'claude-haiku-5-5', category: 'autonomous', usage: sample });
  });
  await Promise.all(writes);
  process.env.MODEL_CATALOG_READS = 'off';
  recordTokenUsage({ model: 'anthropic/claude-sonnet-5-6', category: 'autonomous',
    usage: {...sample, cache_read_input_tokens: 0, cache_creation: { ephemeral_1h_input_tokens: 500 }} });
  await Promise.all(writes);
  await pool.query('UPDATE model_catalog SET input_cost_per_1m = 99');
  const detail = await usage.getTokenUsageSummary({ model: opus, userId: 5, category: 'chat', days: 1 });
  assert.equal(detail.total_calls, 1);
  assert.equal(detail.byModel[0].provider_id, 'anthropic');
  assert.deepEqual(detail.modelsWithoutCost, []);
  assert.equal(detail.total_tokens, 3020);
  for (const group of [detail, detail.daily[0], detail.byModel[0], detail.byUser[0], detail.byCategory[0]]) {
    assert.equal(group.cache_read_tokens, 2000);
    assert.equal(group.cache_write_tokens, 1000);
    near(group.cache_savings_usd, 0.0066);
    near(group.cache_baseline_usd, 0.012224);
    near(group.total_cost, 0.005624);
  }
  assert.deepEqual((await pool.query("SELECT organization_id,credential_id FROM token_usage_log WHERE user_id=5")).rows,
    [{organization_id:7, credential_id:'test'}]);
  const all = await usage.getTokenUsageSummary();
  assert.equal(all.total_calls, 5);
  assert.equal(all.cache_priced_calls, 3);
  assert.equal(all.incomplete_calls, 2);
  assert.equal(all.cache_read_tokens, 6000);
  assert.equal(all.cache_write_tokens, 4000);
  near(all.daily[0].chat_cost, 0.005624);
  near(all.daily[0].workspace_cost, 0.001406);
  near(all.daily[0].autonomous_cost, 0.003362);
  near(all.total_cost, 0.010392);
  near(all.cache_savings_usd, 0.007);
  const loss = await usage.getTokenUsageSummary({category:'autonomous'});
  near(loss.cache_savings_usd, -0.00125);
  const old = await usage.getTokenUsageSummary({model:'legacy'});
  assert.equal(old.cache_read_tokens,null);
  assert.equal(old.cache_savings_usd,null);
  assert.deepEqual((await usage.getTokenUsageSummary({model:'gpt-6.3-astra'})).modelsWithoutCost, []);
  assert.deepEqual(new Set(all.modelsWithoutCost), new Set(['legacy','claude-haiku-5-5']));
  let superUser = true;
  const cache = new Map();
  inject('@/lib/auth', { requireAdmin: async () => ({isSuperAdmin:superUser}) });
  inject('@/lib/redis', {hashQuery:s=>s,cacheQuery:async(k,v)=>cache.set(k,v),getCachedQuery:async k=>cache.get(k)});
  inject('@/lib/db/compat',usage);
  const { GET } = require('../src/app/api/admin/usage/route');
  const get = async () => (await GET(new Request('http://localhost/api/admin/usage'))).json();
  const admin = await get();
  near(admin.cache_savings_usd, 0.007);
  superUser = false;
  const restricted = await get();
  assert.equal(restricted.cache_read_tokens,6000);
  for (const row of [restricted,...restricted.daily,...restricted.byCategory,...restricted.byUser,...restricted.byModel]) {
    for (const [key,value] of Object.entries(row)) if (/(_cost|_usd)$/.test(key)) assert(!value,key);
  }
  assert.equal(cache.size,2);
  console.log('PostgreSQL migration, rate snapshots, filters, categories, API role separation and net costs passed.');
  return {admin,restricted,loss,old,detail};
}
if (require.main === module) check().finally(()=>db.destroy()).catch(e=>{ console.error(e); process.exitCode=1; });
module.exports = () => check().finally(()=>db.destroy());
