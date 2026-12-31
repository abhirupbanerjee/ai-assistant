// PGBIN="$(pg_config --bindir)" node scripts/test-billing-keys.cjs
// Private socket-only PostgreSQL, real vault and API handlers, synthetic provider responses.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Pool } = require('pg');
const { Kysely, PostgresDialect } = require('kysely');
const ts = require('typescript');
delete process.env.DATABASE_URL;
require('tsconfig-paths').register({ baseUrl: process.cwd(), paths: { '@/*': ['src/*'] } });
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText, file);

function stub(name, exports) {
  const file = require.resolve('@/lib/' + name);
  require.cache[file] = { filename: file, id: file, loaded: true, exports };
}

async function exercise(db, pool) {
  const source = fs.readFileSync('src/lib/db/kysely.ts', 'utf8');
  const table = name => {
    const start = source.indexOf('CREATE TABLE IF NOT EXISTS ' + name + ' (');
    assert.ok(start >= 0);
    return source.slice(start).match(/^[\s\S]+?\n    \)/)[0] + ';';
  };
  await pool.query([
    'CREATE TABLE organizations(id integer PRIMARY KEY);',
    'CREATE TABLE users(id integer PRIMARY KEY, email text UNIQUE);',
    "INSERT INTO users VALUES(1,'owner@example.test');",
    table('providers'), table('credential_audit_log'), table('platform_billing_keys'),
    "INSERT INTO providers(id,name) VALUES ('openai','OpenAI'),('anthropic','Claude'),('mistral','Mistral'),('fireworks','Fireworks');",
  ].join('\n'));
  const env = process.env;
  delete env.DATA_SOURCE_ENCRYPTION_KEY;
  env.OPENAI_ADMIN_API_KEY = 'fixture-env-key';
  delete env.MISTRAL_ADMIN_API_KEY;
  delete env.ANTHROPIC_ADMIN_API_KEY;
  delete env.FIREWORKS_ADMIN_API_KEY;
  env.FIREWORKS_ACCOUNT_ID = 'fixture';
  const cache = new Map();
  let user = null;
  stub('auth', { getCurrentUser: async () => user });
  stub('db/kysely', { getDb: async () => db });
  stub('redis', { getRedisClient: async () => ({
    get: k => cache.get(k), setEx: (k, _, v) => cache.set(k, v),
  }) });
  stub('provider-credential', { resolvePlatformProviderCredential: async () => ({ apiKey: 'fixture-platform-key' }) });
  const sent = [];
  global.fetch = async (url, options) => {
    const key = options.headers.Authorization || options.headers['x-api-key'];
    sent.push([url.hostname, key]);
    assert.equal(options.redirect, 'error');
    if (key.includes('invalid')) return new Response(key, { status: 401 });
    if (url.hostname === 'api.mistral.ai') return Response.json({ aggregates: { total_api_calls: 5 } });
    if (url.hostname === 'api.fireworks.ai') return Response.json({ lineItems: [] });
    return Response.json({ data: [], has_more: false });
  };
  const route = require('@/app/api/admin/billing-keys/route');
  const { getProviderBalance } = require('@/lib/provider-balance');
  const send = async (body, status = 200, site = 'same-origin') => {
    const res = body ? await route.POST(new Request('https://app.test/api/admin/billing-keys', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'sec-fetch-site': site }, body: JSON.stringify(body),
    })) : await route.GET();
    const result = await res.json();
    assert.equal(res.status, status, JSON.stringify(result));
    assert.match(res.headers.get('cache-control'), /no-store/);
    assert.doesNotMatch(JSON.stringify(result), /fixture-|ciphertext|dek_wrapped/);
    return result;
  };
  const save = { action: 'save', id: 'openai', revision: null, key: 'fixture-app-key' };
  await send(null, 401);
  user = { email: 'owner@example.test', isAdmin: true };
  await send(save, 403);
  await send(null, 403);
  user.isSuperAdmin = true;
  await send(save, 403, 'same-site');
  await send(save, 503);
  await send({ ...save, id: 'gemini' }, 400);
  assert.equal(sent.length, 0);
  env.DATA_SOURCE_ENCRYPTION_KEY = 'ac'.repeat(32);
  const status = async id => (await send()).providers.find(row => row.id === id);
  assert.equal((await status('openai')).fallback, 'environment');
  await getProviderBalance('openai');
  assert.equal(sent.at(-1)[1], 'Bearer fixture-env-key');
  await send({ action: 'test', id: 'openai', key: 'fixture-trial' });
  assert.equal((await status('openai')).saved, false);
  await send(save);
  const row = await status('openai');
  assert.equal(row.saved, true);
  await getProviderBalance('openai');
  assert.equal(sent.at(-1)[1], 'Bearer fixture-app-key');
  await send({ ...save, revision: row.revision, key: 'fixture-invalid-key' }, 422);
  assert.equal((await status('openai')).revision, row.revision);
  await send({ ...save, revision: row.revision, key: 'fixture-rotated-key' });
  const current = await status('openai');
  await send({ action: 'remove', id: 'openai', revision: row.revision }, 409);
  await getProviderBalance('openai');
  assert.equal(sent.at(-1)[1], 'Bearer fixture-rotated-key');
  env.DATA_SOURCE_ENCRYPTION_KEY = 'bc'.repeat(32);
  const before = sent.length;
  assert.match((await getProviderBalance('openai')).error, /encryption/);
  assert.equal(sent.length, before);
  env.DATA_SOURCE_ENCRYPTION_KEY = 'ac'.repeat(32);
  for (const [id, host] of [['mistral','api.mistral.ai'],['anthropic','api.anthropic.com'],['fireworks','api.fireworks.ai']]) {
    await send({ ...save, id, key: 'fixture-' + id });
    const report = await getProviderBalance(id);
    assert.equal(report.error, undefined);
    assert.deepEqual(sent.at(-1), [host, (id === 'fireworks' ? 'Bearer ' : '') + 'fixture-' + id]);
  }
  const records = async table => (await pool.query('SELECT * FROM ' + table)).rows;
  const keys = await records('platform_billing_keys');
  assert.equal(keys.length, 4);
  assert.ok(keys.every(r => r.secret_ciphertext.startsWith('v2:') && r.dek_wrapped.startsWith('v2:')));
  await send({ action: 'remove', id: 'openai', revision: current.revision });
  await getProviderBalance('openai');
  assert.equal(sent.at(-1)[1], 'Bearer fixture-env-key');
  const cleared = (await records('platform_billing_keys')).find(r => r.provider_id === 'openai');
  assert.equal(cleared.secret_ciphertext, null);
  assert.equal(cleared.dek_wrapped, null);
  const audit = await records('credential_audit_log');
  assert.equal(audit.length, 6);
  assert.ok(audit.every(r => r.actor_user_id === 1));
  assert.doesNotMatch(JSON.stringify([keys, audit, [...cache]]), /fixture-/);
  console.log('PASS roles, same-origin, vault, rotation, rejection, stale edits, fallback, provider isolation, cache and audit');
}

async function main() {
  assert.ok(process.env.PGBIN);
  const dir = fs.mkdtempSync('/tmp/billing-test-');
  const data = path.join(dir, 'data');
  const run = (cmd, ...args) => execFileSync(path.join(process.env.PGBIN, cmd), args, {
    env: { LC_ALL: 'C', PATH: process.env.PATH, HOME: dir },
  });
  try {
    run('initdb', '-D', data, '-U', 'fixture', '-A', 'trust', '--no-locale', '--encoding=UTF8');
    run('pg_ctl', '-D', data, '-l', path.join(dir, 'pg.log'), '-o', "-h '' -k " + dir, '-w', 'start');
    const pool = new Pool({ host: dir, port: 5432, database: 'postgres', user: 'fixture', max: 1 });
    const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
    try { await exercise(db, pool); } finally { await db.destroy(); }
  } finally {
    if (fs.existsSync(path.join(data, 'postmaster.pid'))) run('pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop');
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
