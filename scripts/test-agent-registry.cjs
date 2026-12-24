// Run with node -r tsx/cjs and an isolated TASK_TEST_SOCKET. No provider or app credentials.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { Kysely, PostgresDialect } = require('kysely');
assert(process.env.TASK_TEST_SOCKET?.startsWith('/tmp/'));
const schema = 'registry_' + randomUUID().replaceAll('-', '');
const pool = new Pool({
  host: process.env.TASK_TEST_SOCKET,
  user: 'pilot',
  database: 'postgres',
  port: 5432,
  options: '-c search_path=' + schema,
});
const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
const query = (q, params) => pool.query(q, params);
const models = ['primary', 'backup', 'limited'].map((id) => ({
  id,
  isDefault: id === 'primary',
  toolCapable: id !== 'limited',
  capabilityTier: id === 'limited' ? 'swarm_limited' : 'swarm_full',
}));
let unavailable = false;
function mock(name, exports) {
  const id = require.resolve('../src/lib/' + name + '.ts');
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
mock('chat-models', { getChatModels: async () => models });
mock('llm-fallback', {
  filterAvailableCredentials: async (list) => list.filter((m) => !unavailable || m.id !== 'primary'),
});
mock('db/compat/threads', { projectDefaults: async () => null });
mock('db/compat/direct-share', { userHasCategoryAccess: async () => true });
mock('db/compat/swarm-control', {
  getEffectiveKillSwitch: async () => ({ swarmEnabled: true }),
  isRoleAllowedForceSwarm: async () => true,
});
mock('agent-registry/http', { endpoint: (f) => f });
const { classify } = require('../src/lib/agent-registry/capabilities.ts');
const { migrateCapabilities, migrateSpecialists } = require('../src/lib/agent-registry/migrate.ts');
const { directory, inventory } = require('../src/lib/agent-registry/directory.ts');
const { configure, history, recentChats } = require('../src/lib/agent-registry/admin.ts');
const { executeSelection } = require('../src/lib/agent-registry/execute.ts');
const { asSelection, assigned, matchSuggestions } = require('../src/lib/agent-registry/catalogue.ts');
const { getRequestContext } = require('../src/lib/request-context.ts');

async function champCases() {
  const scope = { surface: 'champ', thread: 'a', user: 1 };
  const specialist = asSelection(
    (await directory(db, scope)).options.find((o) => o.id === 'tpl-monitoring-analyst'),
  );
  const brief = { specialist, objective: 'daily', mode: 'research', output: 'report', flex: 0 };
  mock('projects/monitor-check', { monitorCheck: async () => undefined });
  mock('task-runs/champ', {
    getReport: async (db, user, id) => {
      assert.equal(user, 1);
      const {
        rows: [c],
      } = await query('SELECT * FROM champ_reports WHERE run_id=$1', [id]);
      const { rows: sources } = await query(
        'SELECT observed_at AS at,evidence FROM task_run_results WHERE run_id=$1',
        [id],
      );
      return { ...c, id, brief, sources };
    },
  });
  const { completeReport } = require('../src/lib/task-runs/champ-report.ts');
  const { analyzeNext } = require('../src/lib/agent-registry/champ.ts');
  const { revision } = require('../src/lib/task-runs/definition.ts');
  const plan = { champ: brief };
  assert.equal(
    revision(plan),
    revision({
      champ: { ...brief, specialist: { version: specialist.version, id: specialist.id, kind: specialist.kind } },
    }),
  );
  async function deliver(excerpt, status = 'ok') {
    const id = randomUUID();
    await query(
      "INSERT INTO task_runs(id,schedule_id,state,thread_id,user_id,revision) VALUES($1,1,'completed','a',1,'v1')",
      [id],
    );
    await query('INSERT INTO task_run_results(run_id,step,evidence) VALUES($1,0,$2)', [
      id,
      JSON.stringify({ url: 'https://fixture.test/', status, excerpt }),
    ]);
    await completeReport(db, { id, schedule_id: 1, definition: plan });
    return id;
  }
  await deliver('first');
  await deliver('first');
  await deliver('gap', 'missing');
  assert.equal((await query('SELECT * FROM agent_champ_analysis')).rowCount, 0);
  const changed = await deliver('second');
  await deliver('second');
  assert.equal((await query('SELECT * FROM agent_champ_analysis')).rowCount, 1);
  let calls = 0;
  const execute = async (db, job) => {
    calls++;
    await job.check();
    const evidence = JSON.parse(await job.evidence());
    assert.equal(evidence.before[0].excerpt, 'first');
    assert.equal(evidence.after[0].excerpt, 'second');
    return { cards: [{ agentName: 'Monitor', artifact: { content: 'verified' } }] };
  };
  await Promise.all([analyzeNext(db, execute), analyzeNext(db, execute)]);
  assert.equal(calls, 1);
  assert.equal(
    (await query('SELECT state FROM agent_champ_analysis WHERE run_id=$1', [changed])).rows[0].state,
    'completed',
  );
  await deliver('third');
  await query("UPDATE task_schedules SET state='disabled'");
  await analyzeNext(db, execute);
  assert.equal(calls, 1);
  await query('DELETE FROM champ_reports');
  assert.equal((await query('SELECT * FROM agent_champ_analysis')).rowCount, 0);
  console.log('Champ baseline, partial, unchanged, changed, duplicate workers, revocation and expiry passed');
}
async function workspaceCases() {
  let calls = 0;
  mock('dev/service', {
    review: async () => ({
      head: 'current',
      path: 'private-path',
      current: 'private-source',
      previous: null,
      review: [{ line: 2, side: 'base', message: 'Export private-symbol is absent.' }],
    }),
  });
  mock('db/compat/index', { getToolConfig: async () => ({ isEnabled: true }) });
  mock('db/compat/site-projects', {
    getSiteProject: async (id, owner) => {
      assert.equal(owner, 1);
      return {
        id,
        draft_revision: 'draft',
        live_revision: 'live',
        version: 4,
        plan: 'Plan',
        design: 'Design',
        brief: 'Brief',
        stage: 'preview',
      };
    },
  });
  mock('site-hosting/policy', { hostingConfig: () => ({}) });
  mock('site-hosting/checks', { previewCheck: () => ({ status: 'failed' }) });
  mock('site-hosting/store', {
    readSiteManifest: async () => ({ files: ['index.html'] }),
    readSiteFile: async (id, rev) => ({ content: rev }),
  });
  mock('agent-registry/execute', {
    executeSelection: async (db, job) => {
      await job.check();
      const evidence = await job.evidence();
      assert(!evidence.includes('private-'));
      if (job.scope.surface === 'sites') assert.equal(JSON.parse(evidence).preview, 'failed');
      calls++;
      return { cards: [] };
    },
  });
  const { POST } = require('../src/app/api/agents/assist/route.ts');
  const submit = (surface, target) =>
    POST(db, 1, {
      surface,
      target,
      selection: { kind: 'agent', id: 'tpl-critic', version: '1' },
      task: 'test',
      requestId: randomUUID(),
    });
  await assert.rejects(submit('dev', { head: 'stale' }));
  await submit('dev', { head: 'current' });
  const target = { id: 'site', version: 4, revision: 'draft' };
  await assert.rejects(submit('sites', { ...target, revision: 'stale' }));
  const result = await submit('sites', target);
  assert.deepEqual(result.changes, ['Modified index.html']);
  await query("INSERT INTO project_sites VALUES('site',1)");
  await assert.rejects(submit('sites', target));
  assert.equal(calls, 2);
  console.log(
    'Dev evidence minimization, stale pins, site scope, file comparison and failed preview checks passed',
  );
}
async function run() {
  await query('CREATE SCHEMA ' + schema);
  await query(`CREATE TABLE users(id integer PRIMARY KEY,email text,role text,active_organization_id int);
 INSERT INTO users VALUES(1,'test@example.test','super_admin',7),(2,'reader@example.test','user',7);
 CREATE TABLE organizations(id int PRIMARY KEY,status text);
 INSERT INTO organizations VALUES(7,'active');
 CREATE TABLE organization_memberships(user_id int,organization_id int,status text);
 INSERT INTO organization_memberships VALUES(2,7,'active');
 CREATE TABLE threads(id text PRIMARY KEY,user_id int,thread_kind text,organization_id int);
 INSERT INTO threads VALUES ('a',1,'owned',7);
 CREATE TABLE messages(thread_id text,role text,metadata_json text,created_at timestamp default now());
 INSERT INTO messages(thread_id,role) VALUES ('a','user');
 CREATE TABLE thread_categories(thread_id text,category_id int);
 CREATE TABLE project_chats(thread text,project int);
 CREATE TABLE private_projects(id int,owner int,org int);
 CREATE TABLE thread_source_policies(thread_id text,policy text);
 CREATE TABLE champ_reports(run_id uuid PRIMARY KEY,coverage text,change text,expires_at timestamptz,audio_state text);
 CREATE TABLE task_runs(id uuid PRIMARY KEY,schedule_id integer,state text,created_at timestamptz default clock_timestamp(),thread_id text,user_id int,revision text);
 CREATE TABLE task_schedules(id int PRIMARY KEY,state text,revision text,thread_id text,user_id int,last_digest text,last_attempt_digest text,champ_snapshot jsonb default '{}',next_at timestamptz,last_success timestamptz);
 INSERT INTO task_schedules(id,state,revision,thread_id,user_id) VALUES(1,'active','v1','a',1);
 CREATE TABLE task_run_results(run_id uuid,step int,evidence jsonb,observed_at timestamptz default now());
 CREATE TABLE project_sites(site text,project integer);
 CREATE TABLE token_usage_log(metadata_json text,total_tokens int,cost_usd numeric,cost_incomplete boolean,cache_read_tokens int,cache_write_tokens int,organization_id int);
 CREATE TABLE enabled_models(id text PRIMARY KEY); INSERT INTO enabled_models VALUES('primary'),('backup'); CREATE TABLE agent(updated_at timestamptz,id text PRIMARY KEY,name text,role_family text,category_id int,model_id text,system_prompt text,tool_allowlist jsonb,config jsonb,enabled boolean);
 INSERT INTO agent VALUES(now(),'tpl-researcher','Custom research','researcher',null,'primary','custom','["web_search","site_project"]','{}',true);`);
  await migrateCapabilities(db);
  await migrateCapabilities(db);
  await query(`ALTER TABLE enabled_models ADD COLUMN capability_tier text DEFAULT 'unclassified', ADD COLUMN updated_at timestamptz;
    CREATE TABLE model_catalog (id text PRIMARY KEY,capability_tier text,capability_id text,updated_at timestamptz);
    INSERT INTO model_catalog SELECT id,capability_tier,'llm',NULL FROM enabled_models;
    INSERT INTO users VALUES (3,'admin@example.test','admin',7);`);
  const tierChange = { id: 'primary', catalog: 'unclassified', legacy: 'unclassified', tier: 'swarm_full' };
  await assert.rejects(classify(db, 3, [tierChange]), /super admin/);
  await assert.rejects(classify(db, 1, [{ ...tierChange, tier: 'invalid' }]));
  await assert.rejects(classify(db, 1, [{ ...tierChange, id: 'inactive' }]));
  await assert.rejects(classify(db, 1, [tierChange, tierChange]));
  await assert.rejects(
    classify(db, 1, [tierChange, { ...tierChange, id: 'backup', catalog: 'swarm_full' }]),
    /changed/,
  );
  assert.equal((await query('SELECT count(*) FROM agent_capability_history')).rows[0].count, '0');
  await classify(db, 1, [tierChange, { ...tierChange, id: 'backup', tier: 'swarm_limited' }]);
  await assert.rejects(classify(db, 1, [tierChange]), /changed/);
  assert.deepEqual(
    (
      await query(
        'SELECT e.capability_tier AS legacy,m.capability_tier AS catalog FROM enabled_models e JOIN model_catalog m USING(id) ORDER BY e.id',
      )
    ).rows,
    [
      { legacy: 'swarm_limited', catalog: 'swarm_limited' },
      { legacy: 'swarm_full', catalog: 'swarm_full' },
    ],
  );
  await classify(db, 1, [{ ...tierChange, catalog: 'swarm_full', legacy: 'swarm_full', tier: 'unclassified' }]);
  assert.equal((await query('SELECT count(*) FROM agent_capability_history WHERE author=1')).rows[0].count, '3');
  console.log('Capability roles, stale snapshots, atomic rollback, dual writes, history and removal passed');
  await migrateSpecialists(db);
  await migrateSpecialists(db);
  const all = await inventory(db);
  assert.equal(all.agents.length, 18);
  assert.equal(all.teams.length, 9);
  assert.equal((await query('SELECT count(*) FROM agent_versions')).rows[0].count, '18');
  const scope = { surface: 'chat', user: 1, thread: 'a' };
  process.env.AGENT_REGISTRY_SUGGESTIONS = 'true';
  const initialTiers = models.map((m) => m.capabilityTier);
  process.env.AGENT_REGISTRY_CHAMP = 'true';
  for (const tier of ['unclassified', 'swarm_limited', 'swarm_full']) {
    models.forEach((m, i) => (m.capabilityTier = i === 0 ? tier : 'unclassified'));
    for (const surface of ['chat', 'dev', 'sites', 'champ']) {
      const { options } = await directory(db, { user: 1, surface });
      const teams = options.filter((o) => o.kind === 'team' && o.id !== 'verification');
      assert.equal(
        teams.length,
        tier === 'swarm_full'
          ? { chat: 6, dev: 1, sites: 1, champ: 2 }[surface]
          : tier === 'swarm_limited' && ['chat', 'champ'].includes(surface)
            ? 1
            : 0,
      );
    }
  }
  models.forEach((m, i) => (m.capabilityTier = initialTiers[i]));
  const { options, rules } = await directory(db, scope);
  assert(options.length > 12);
  assert.equal(options.find((o) => o.id === 'tpl-researcher').name, 'Custom research');
  assert.equal(matchSuggestions('Write a proposal', options, rules)[0].id, 'proposal');
  assert(!(await directory(db, { surface: 'chat', user: 2 })).options.some((o) => o.id === 'verification'));
  await assert.rejects(directory(db, { ...scope, user: 2 }));
  await query(`INSERT INTO thread_source_policies VALUES ('a','{"mode":"selected"}')`);
  await assert.rejects(directory(db, scope));
  await query(
    `DELETE FROM thread_source_policies; INSERT INTO private_projects VALUES(1,1,8); INSERT INTO project_chats VALUES ('a',1)`,
  );
  await assert.rejects(directory(db, scope));
  await query('DELETE FROM project_chats');
  for (const [surface, name] of [
    ['dev', 'software'],
    ['sites', 'website'],
    ['champ', 'tender'],
  ]) {
    process.env.AGENT_REGISTRY_CHAMP = 'true';
    assert((await directory(db, { user: 1, surface })).options.some((o) => o.id === name));
  }
  const team = options.find((o) => o.id === 'verification');
  assert.throws(() => assigned(undefined, team.members, options));
  assert.equal(assigned(team, team.members, options), team);
  const job = () => ({
    scope,
    requestId: randomUUID(),
    selection: asSelection(team),
    task: 'Original instruction',
    evidence: async () => 'A',
  });
  const called = [];
  const invoke = async (input) => {
    const context = getRequestContext().specialist;
    assert(!context.tools.includes('site_project'));
    assert.equal(input.task, 'Original instruction');
    if (input.agentId === 'tpl-fact-checker') assert(input.context.includes('prior result'));
    called.push(input.modelOverride);
    return {
      modelUsed: input.modelOverride,
      response: {
        roleFamily: 'researcher',
        confidence: 1,
        artifact: { type: 'text', content: 'prior result' },
        suggestedNext: { action: 'complete', reason: 'done' },
      },
    };
  };
  const auto = async ({ allowedModelIds }) => {
    assert.deepEqual(allowedModelIds, ['backup']);
    return 'backup';
  };
  const first = job();
  const { runId, cards } = await executeSelection(db, first, invoke, auto);
  assert.equal(cards.length, 2);
  await query("INSERT INTO messages(thread_id,role,metadata_json) VALUES ('a','assistant',$1)", [
    JSON.stringify({ specialistRunId: runId }),
  ]);
  assert.equal((await recentChats(db, 1))[0].delivered, 1);
  assert.equal((await recentChats(db, 2)).length, 0);
  assert.deepEqual(called, ['primary', 'primary']);
  await assert.rejects(executeSelection(db, first, invoke, auto), /already ran/);
  await query('INSERT INTO token_usage_log VALUES($1,88,0.02,false,7,1,7)', [
    JSON.stringify({ registryRun: runId, registryStep: 1 }),
  ]);
  assert.equal((await history(db, 1, runId))[0].tokens, 88);
  assert.equal((await history(db, 2, runId)).length, 0);
  unavailable = true;
  const fallback = await executeSelection(db, job(), invoke, auto);
  assert.equal((await history(db, 1, fallback.runId))[0].fallback_reason, 'unavailable');
  unavailable = false;
  const fail = async (input) => ({ ...(await invoke(input)), error: 'rate limit', retryReason: 'rate_limit' });
  const recovered = await executeSelection(
    db,
    job(),
    async (input) => (input.modelOverride === 'primary' ? fail(input) : invoke(input)),
    auto,
  );
  assert.equal((await history(db, 1, recovered.runId))[1].model, 'backup');
  const before = called.length;
  await assert.rejects(
    executeSelection(
      db,
      job(),
      async (input) => {
        getRequestContext().specialist.used = 1;
        return fail(input);
      },
      auto,
    ),
  );
  assert.equal(called.length, before + 1);
  unavailable = true;
  await assert.rejects(executeSelection(db, job(), invoke, async () => 'limited'));
  unavailable = false;
  await champCases();
  await workspaceCases();
  const agent = all.agents.find((a) => a.id === 'tpl-researcher');
  const settings = {
    kind: 'agent',
    id: agent.id,
    description: 'Compare sources',
    surfaces: ['chat'],
    keywords: 'compare',
    version: agent.version,
    maxTokens: 20000,
    autoFallback: false,
  };
  await configure(db, 1, { ...settings, modelId: 'backup' });
  assert.equal((await directory(db, scope)).options.find((a) => a.id === agent.id).models[0], 'backup');
  await query("UPDATE agent SET model_id='primary' WHERE id='tpl-researcher'");
  await assert.rejects(configure(db, 1, settings));
  await assert.rejects(executeSelection(db, job(), invoke, auto), /changed/);
  unavailable = true;
  assert(!(await directory(db, scope)).options.some((o) => o.id === agent.id));
  unavailable = false;
  await configure(db, 1, {
    kind: 'team',
    id: 'review',
    name: 'Review',
    members: team.members,
    version: 0,
    published: true,
    surfaces: ['chat'],
    keywords: '',
  });
  assert((await directory(db, scope)).options.some((o) => o.id === 'review'));
  await query("UPDATE agent SET enabled=false WHERE id='tpl-fact-checker'");
  assert(!(await directory(db, scope)).options.some((o) => o.id === 'review'));
  await query("DELETE FROM threads WHERE id='a'");
  assert.equal((await history(db, 1, runId)).length, 0);
  console.log(
    'Registry migration, versioning, routing, access, fallback, billing, idempotency and retention passed',
  );
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    } finally {
      await db.destroy();
    }
  });
