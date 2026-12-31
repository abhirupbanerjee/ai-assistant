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
mock('db/compat/config', { getModelTokenLimits: async () => ({}) });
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
let actor = { email: 'reader@example.test', isAdmin: false };
mock('auth', { getCurrentUser: async () => actor });
mock('db/kysely', { getReadyDb: async () => db });
mock('rate-limiter', { rateLimitMiddleware: () => null });
mock('http-origin', { isSameOrigin: () => true });
const { classify } = require('../src/lib/agent-registry/capabilities.ts');
const {
  migrateCapabilities,
  migrateSpecialists,
  migrateSpecialistOutput,
  migrateTeamLimits,
  migrateTeamBudget,
  migrateTeamCalls,
} = require('../src/lib/agent-registry/migrate.ts');
const { directory, inventory } = require('../src/lib/agent-registry/directory.ts');
const {
  applyProposalOutput,
  configure,
  history,
  recentChats,
} = require('../src/lib/agent-registry/admin.ts');
const { executeSelection } = require('../src/lib/agent-registry/execute.ts');
const { asSelection, assigned, matchSuggestions } = require('../src/lib/agent-registry/catalogue.ts');
const { getRequestContext } = require('../src/lib/request-context.ts');

async function migrationCases() {
  const budgets = async () =>
    (await query('SELECT team_id,version,max_run_tokens,max_revisions FROM agent_team_versions ORDER BY 1,2'))
      .rows;
  const fresh = await budgets();
  assert.equal(fresh.length, 9);
  assert(fresh.every((t) => t.max_run_tokens === 500000));
  await migrateTeamBudget(db);
  assert.deepEqual(await budgets(), fresh);

  // Reconstruct the original v3 column, including its generated constraint name.
  await query('ALTER TABLE agent_team_versions DROP COLUMN max_run_tokens');
  await migrateTeamLimits(db);
  await query(
    "UPDATE agent_team_versions SET max_run_tokens=48000,max_revisions=1 WHERE team_id='consulting'",
  );
  const legacy = await budgets();
  assert(legacy.some((t) => t.max_run_tokens === 48000 && t.max_revisions === 1));
  await assert.rejects(query('UPDATE agent_team_versions SET max_run_tokens=128001'), { code: '23514' });
  await migrateTeamBudget(db);
  await migrateTeamBudget(db);
  assert.deepEqual(await budgets(), legacy);
  for (const invalid of [999, 2000001])
    await assert.rejects(query('UPDATE agent_team_versions SET max_run_tokens=$1', [invalid]), {
      code: '23514',
    });
  const seeded = await query(`INSERT INTO agent_team_versions(team_id,version,name,members,surfaces)
    SELECT team_id,99,name,members,surfaces FROM agent_team_versions WHERE team_id='consulting'
    RETURNING max_run_tokens`);
  assert.equal(seeded.rows[0].max_run_tokens, 500000);
  console.log(
    'Fresh 500K seeds, v3 upgrade, saved settings, SQL default, bounds and migration replay passed',
  );
}

async function largeBudgetCases(scope) {
  const { reserveOutput, settleOutput, proposalMembers } = require('../src/lib/agent-registry/output.ts');
  const settings = {
    kind: 'team',
    id: 'large',
    name: 'Large',
    published: true,
    surfaces: ['chat'],
    keywords: '',
    members: proposalMembers,
  };
  const read = async () => (await directory(db, scope)).options.find((o) => o.id === settings.id);
  // Simulate four high-capacity members without issuing provider requests.
  await query('UPDATE agent_workspace_assignments SET max_tokens=500000 WHERE agent_id=ANY($1::text[])', [
    proposalMembers,
  ]);
  await configure(db, 1, { ...settings, version: 0, runTokens: 128001 });
  const initial = await read();
  assert.equal(initial.maxTokens, 128001);
  await configure(db, 1, { ...settings, version: 1 });
  assert.equal((await read()).maxTokens, 128001);
  await assert.rejects(configure(db, 1, { ...settings, version: 1, runTokens: 500000 }), /Refresh/);
  await configure(db, 1, { ...settings, version: 2, runTokens: 500000 });
  assert.equal((await read()).maxTokens, 500000);
  const { POST } = require('../src/app/api/admin/agent-teams/route.ts');
  const saveBudget = (runTokens) =>
    POST(
      new Request('https://fixture.test/api/admin/agent-teams', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', origin: 'https://fixture.test' },
        body: JSON.stringify({ ...settings, version: 3, runTokens }),
      }),
    );
  assert.equal((await saveBudget(2000000)).status, 403);
  actor = { email: 'test@example.test', isAdmin: true };
  assert.equal((await saveBudget(2000001)).status, 409);
  assert.equal((await read()).maxTokens, 500000);
  assert.equal((await saveBudget(2000000)).status, 200);
  const team = await read();
  assert.equal(team.maxTokens, 2000000);
  const calls = [];
  const invoke = async (input) => {
    const meter = getRequestContext().specialist;
    calls.push(meter.runRemaining);
    for (let i = 0; i < 5; i++) {
      assert.equal(reserveOutput(meter, 16384, 90000), i === 4 ? 10000 : 16384);
      meter.used += 100000;
      settleOutput(meter);
    }
    return {
      modelUsed: input.modelOverride,
      response: {
        roleFamily: 'researcher',
        confidence: 1,
        artifact: { type: 'text', content: 'Verified' },
        suggestedNext: { action: 'complete', reason: 'done' },
      },
    };
  };
  const job = (selection) => ({
    scope,
    selection: asSelection(selection),
    requestId: randomUUID(),
    task: 'Test large budgets',
    evidence: async () => '',
  });
  await assert.rejects(executeSelection(db, job(initial), invoke), /changed/);
  const result = await executeSelection(db, job(team), invoke, async () => 'primary');
  assert.deepEqual(calls, [2000000, 1500000, 1000000, 500000]);
  const rows = await history(db, 1, result.runId);
  assert.equal(rows.length, 4);
  assert(rows.every((r) => r.token_limit === 2000000 && r.run_used === 2000000 && r.status === 'completed'));
  await configure(db, 1, {
    ...settings,
    version: 4,
    runTokens: 2000000,
    members: proposalMembers.slice(0, 3),
  });
  assert.equal((await read()).maxTokens, 1500000);
  await configure(db, 1, {
    ...settings,
    version: 5,
    runTokens: 2000000,
    members: proposalMembers.slice(0, 2),
  });
  assert.equal((await read()).maxTokens, 1000000);
  await query('UPDATE agent_workspace_assignments SET max_tokens=64000 WHERE agent_id=ANY($1::text[])', [
    proposalMembers,
  ]);
  assert.equal((await read()).maxTokens, 128000);
  assert.equal((await history(db, 1, result.runId))[0].token_limit, 2000000);
  console.log(
    '2M run, 20 simulated calls, stale versions, omitted budgets, member caps and historical receipts passed',
  );
}

async function callLimitCases(scope) {
  const { reserveOutput, settleOutput, callsRemaining } = require('../src/lib/agent-registry/output.ts');
  const members = ['tpl-business-analyst', 'tpl-researcher', 'tpl-critic'];
  const settings = {
    kind: 'team',
    id: 'suriname',
    name: 'Consulting calls',
    published: true,
    surfaces: ['chat'],
    keywords: '',
    members,
  };
  const read = async () => (await directory(db, scope)).options.find((o) => o.id === settings.id);
  await configure(db, 1, { ...settings, version: 0 });
  const first = await read();
  const events = [];
  let visits;
  const run = async (team) => {
    visits = [0, 0, 0];
    events.length = 0;
    return executeSelection(
      db,
      {
        scope,
        selection: asSelection(team),
        task: 'Review Suriname proposal',
        requestId: randomUUID(),
        evidence: async () => 'Service details',
        event: (e) => events.push(e),
      },
      async (input) => {
        const meter = getRequestContext().specialist;
        const index = members.indexOf(input.agentId);
        const visit = visits[index]++;
        // Reproduce the previous failure. Research uses its entire first allowance before review.
        const count = index === 1 ? callsRemaining(meter) : 1;
        for (let i = 0; i < count; i++) {
          reserveOutput(meter, 1000, 100);
          meter.used += 200;
          settleOutput(meter);
        }
        const suggestedNext =
          index === 2 && visit < 2
            ? { action: 'loop_back', target_subtask: members[1], reason: 'Verify evidence' }
            : { action: 'complete', reason: 'Ready' };
        return {
          modelUsed: input.modelOverride,
          response: {
            roleFamily: 'researcher',
            confidence: 1,
            artifact: { type: 'text', content: 'Findings visit ' + visit },
            suggestedNext,
          },
        };
      },
      async () => 'primary',
    );
  };
  const result = await run(first);
  assert.deepEqual(visits, [1, 3, 3]);
  const research = async (runId) => (await history(db, 1, runId)).filter((r) => r.agent_id === members[1]);
  const record = async (id) => (await research(id)).map((r) => [r.prior_calls, r.model_calls, r.call_limit]);
  assert.deepEqual(await record(result.runId), [
    [0, 6, 6],
    [6, 3, 9],
    [9, 3, 12],
  ]);
  assert.equal(result.cards[1].artifact.content, 'Findings visit 2');
  await configure(db, 1, { ...settings, version: 1, initialCalls: 4, revisionCalls: 2 });
  await assert.rejects(run(first), /changed/);
  await configure(db, 1, { ...settings, version: 2 }); // older editor omits the new fields
  const custom = await run(await read());
  assert.deepEqual(await record(custom.runId), [
    [0, 4, 4],
    [4, 2, 6],
    [6, 2, 8],
  ]);
  await configure(db, 1, { ...settings, version: 3, initialCalls: 1, revisionCalls: 0 });
  await assert.rejects(run(await read()), /model call limit/);
  assert.deepEqual(visits, [1, 1, 1]);
  const stopped = (await research(events[0].runId)).at(-1);
  assert.equal(stopped.failure_code, 'call_limit');
  assert.equal(stopped.model_calls, 0);
  assert.equal(stopped.prior_calls, 1);
  assert.deepEqual(await record(result.runId), [
    [0, 6, 6],
    [6, 3, 9],
    [9, 3, 12],
  ]);
  const modelsTried = [];
  const tryFallback = async () =>
    executeSelection(
      db,
      {
        scope,
        selection: asSelection(await read()),
        task: 'Test fallback',
        requestId: randomUUID(),
        evidence: async () => '',
      },
      async (input) => {
        const meter = getRequestContext().specialist;
        reserveOutput(meter, 1000, 100);
        modelsTried.push(input.modelOverride);
        if (input.modelOverride === 'primary')
          return {
            modelUsed: 'primary',
            error: 'timeout',
            retryReason: 'timeout',
            response: {
              artifact: { type: 'error', content: '' },
              suggestedNext: { action: 'escalate', reason: 'timeout' },
            },
          };
        meter.used += 200;
        settleOutput(meter);
        return {
          modelUsed: input.modelOverride,
          response: {
            roleFamily: 'researcher',
            confidence: 1,
            artifact: { type: 'text', content: 'Fallback findings' },
            suggestedNext: { action: 'complete', reason: 'Ready' },
          },
        };
      },
      async () => 'backup',
    );
  await assert.rejects(tryFallback());
  assert.deepEqual(modelsTried, ['primary']);
  await configure(db, 1, { ...settings, version: 4, initialCalls: 2, revisionCalls: 0 });
  modelsTried.length = 0;
  const fallback = await tryFallback();
  assert.deepEqual(modelsTried, ['primary', 'backup', 'primary', 'backup', 'primary', 'backup']);
  assert((await history(db, 1, fallback.runId)).every((r) => r.call_limit === 2 && r.model_calls === 2));
  console.log(
    'Research revisits, 6/9/12 limits, saved overrides, disabled top-ups and immutable receipts passed',
  );
}

async function iterationCases(scope) {
  const { finding } = require('../src/lib/agent-registry/admin.ts');
  const { reserveOutput, settleOutput } = require('../src/lib/agent-registry/output.ts');
  const members = ['tpl-business-analyst', 'tpl-researcher', 'tpl-critic'];
  const settings = {
    kind: 'team',
    id: 'bounded',
    version: 0,
    name: 'Bounded',
    members,
    published: true,
    surfaces: ['chat'],
    keywords: '',
  };
  const read = async () => (await directory(db, scope)).options.find((o) => o.id === settings.id);
  for (const initialCalls of [0, 13, 2.5, '6', null]) {
    await assert.rejects(configure(db, 1, { ...settings, initialCalls }), /initial calls/);
  }
  for (const revisionCalls of [-1, 7, 2.5, '3', null]) {
    await assert.rejects(configure(db, 1, { ...settings, revisionCalls }), /additional calls/);
  }
  for (const bad of ['initial_calls=0', 'initial_calls=13', 'revision_calls=-1', 'revision_calls=7']) {
    await assert.rejects(query('UPDATE agent_team_versions SET ' + bad), { code: '23514' });
  }
  for (const maxRevisions of [-1, 1.2, 3, '1', null])
    await assert.rejects(configure(db, 1, { ...settings, maxRevisions }), /revisions/);
  for (const runTokens of [999, 1000.1, 2000001, '1000', null])
    await assert.rejects(configure(db, 1, { ...settings, runTokens }), /team budget/);
  await configure(db, 1, settings);
  const initial = await read();
  assert.equal(initial.maxRevisions, 2);
  assert.equal(initial.initialCalls, 6);
  assert.equal(initial.revisionCalls, 3);
  assert.equal((await inventory(db)).teams.find((t) => t.id === settings.id).max_run_tokens, 500000);
  assert.equal(initial.maxTokens, 192000); // three agents at 64K each
  const messageId = randomUUID();
  await query("INSERT INTO messages(id,thread_id,role) VALUES ($1,'a','user')", [messageId]);
  const calls = [],
    events = [],
    delivered = [];
  let loops = 1;
  let reviseFirst = false;
  const invoke = async (input) => {
    const meter = getRequestContext().specialist;
    const pos = members.indexOf(input.agentId) + 1;
    const prior = calls.filter((p) => p === pos).length;
    assert.equal(meter.previousCalls, prior);
    assert.equal(meter.limit, 64000 - 500 * prior);
    if (prior && pos === 1) {
      assert.match(input.context, /update scope/);
      assert.match(input.context, /draft 1 pass 0/);
    }
    if (prior && pos === 2) {
      assert.match(input.context, /clarify criteria/);
      assert.match(input.context, /draft 2/);
    }
    if (prior && pos === 3) assert(!input.context.includes('draft 2 pass 0'));
    calls.push(pos);
    assert(reserveOutput(meter, 4096, 100) >= 400);
    meter.used += 500;
    settleOutput(meter);
    const suggestedNext =
      reviseFirst && pos === 1 && !prior
        ? { action: 'loop_back', reason: 'update scope' }
        : pos === 1
          ? { action: 'handoff', target_role: members[1], reason: 'forward' }
          : pos === 3 && prior < loops
            ? { action: 'loop_back', target_subtask: members[1], reason: 'clarify criteria' }
            : { action: 'complete', reason: 'done' };
    return {
      modelUsed: input.modelOverride,
      response: {
        roleFamily: 'researcher',
        confidence: 1,
        artifact: { type: 'text', content: 'draft ' + pos + ' pass ' + prior },
        suggestedNext,
      },
    };
  };
  const run = async (team) => {
    calls.length = events.length = delivered.length = 0;
    return executeSelection(
      db,
      {
        scope,
        messageId,
        task: 'Review',
        selection: asSelection(team ?? (await read())),
        event: (e) => events.push(e),
        card: (c) => delivered.push(c),
        requestId: randomUUID(),
        evidence: async () => 'input',
      },
      invoke,
      async () => 'primary',
    );
  };
  const { runId, cards } = await run();
  assert.deepEqual(calls, [1, 2, 3, 2, 3]);
  assert.deepEqual(delivered, cards);
  assert.deepEqual(
    cards.map((c) => c.artifact.content),
    ['draft 1 pass 0', 'draft 2 pass 1', 'draft 3 pass 1'],
  );
  assert.equal(events.filter((e) => e.state === 'revision_requested').length, 1);
  assert.equal(events.at(-1).state, 'completed');
  const handovers = events.filter(e => e.handover).map(e => e.handover);
  assert.equal(handovers.length, 5);
  assert.deepEqual(handovers.map(h => h.to), [cards[1].agentName, cards[2].agentName,
    cards[1].agentName, cards[2].agentName, 'Final response']);
  assert.equal(handovers[2].from, cards[2].agentName);
  assert.equal(handovers[2].revision, 1);
  assert.equal(handovers[2].summary, 'clarify criteria');
  assert.equal(handovers[2].revising, true);
  // The actual Chat stream owns this object through delivery. Use the normal
  // SQL receipts and model meter with deterministic providers.
  const {TeamWorkspace}=require('../src/lib/agent-registry/workspace.ts');
  const workspace=new TeamWorkspace();
  const sequence=[];
  const teamJob={scope,messageId,selection:asSelection(initial),workspace,requestId:randomUUID(),
    task:'Supply an architecture diagram',evidence:async()=>'input'};
  const result=await executeSelection(db,teamJob,async input=>{
    const index=members.indexOf(input.agentId);
    const payload=JSON.parse(input.context);
    const meter=getRequestContext().specialist;
    sequence.push(index);
    reserveOutput(meter,4096,100);
    meter.used+=500;
    settleOutput(meter);
    const comment=sequence.length===3;
    if(sequence.length===4) {
      assert.equal(payload.focus.action,'replace');
      assert.equal(payload.focus.section,'S2@1');
      assert.equal(meter.previousCalls,1);
    }
    if(sequence.length===5) {
      assert.equal(payload.focus.action,'verify');
      assert.match(input.context,/new private drawing/);
      assert.doesNotMatch(input.context,/old private drawing/);
    }
    return {modelUsed:input.modelOverride,response:{roleFamily:'planner',confidence:1,
      artifact:{type:'text',content:['## Summary\nRetain me\n## Architecture\nold private drawing',
        'Research with private details','Review the drawing','## Architecture\\nnew private drawing','Accepted'][sequence.length-1],
        metadata:comment?{focus:'S2@1'}:undefined},
      suggestedNext:comment?{action:'loop_back',target_subtask:members[0],reason:'private correction'}:
        {action:'complete',reason:'private approval'}}};
  },async()=>'primary');
  assert.deepEqual(sequence,[0,1,2,0,2]);
  assert.match(workspace.writer(64000),/Retain me/);
  assert.match(workspace.writer(64000),/new private drawing/);
  assert.doesNotMatch(workspace.writer(64000),/old private drawing/);
  assert.deepEqual((await history(db,1,result.runId)).map(r=>r.call_limit),[6,6,6,9,9]);
  const records=(await query('SELECT reason,finding FROM agent_chat_findings WHERE run_id=$1',[result.runId])).rows;
  assert.equal(records.length,5);
  assert.doesNotMatch(JSON.stringify(records),/private|Retain me/);
  assert.match(JSON.stringify(records),/resolve 1/);
  await assert.rejects(finding(db,2,'a',result.runId,4));
  workspace.close();
  assert.throws(()=>workspace.writer(64000),/expired/);
  const {RegistryError}=require('../src/lib/agent-registry/directory');
  const cancelEvents=[];
  calls.length=0;
  const cancelled=new TeamWorkspace();
  await assert.rejects(executeSelection(db,{...teamJob,workspace:cancelled,requestId:randomUUID(),
    event:e=>cancelEvents.push(e),check:async()=>{if(calls.length) throw new RegistryError('Generation was stopped.', 'cancelled');}},invoke,async()=>'primary'));
  assert.equal((await history(db,1,cancelEvents[0].runId)).at(-1).failure_code,'cancelled');
  assert.throws(()=>cancelled.history(),/expired/);
  console.log('Scoped section edit, skipped independent research, re-review, private receipts and cleanup passed');
  const rows = await history(db, 1, runId, 'a');
  assert.deepEqual(
    rows.map((r) => [r.step, r.member_position, r.revision]),
    [
      [1, 1, 0],
      [2, 2, 0],
      [3, 3, 0],
      [4, 2, 1],
      [5, 3, 1],
    ],
  );
  assert(rows.every((r) => r.run_used === 2500 && r.has_finding));
  assert.deepEqual(
    rows.map((r) => [r.prior_calls, r.model_calls, r.call_limit]),
    [
      [0, 1, 6],
      [0, 1, 6],
      [0, 1, 6],
      [1, 1, 9],
      [1, 1, 9],
    ],
  );
  assert.equal(rows[2].requested_action, 'loop_back');
  assert.equal(rows[2].step_status, 'revision_requested');
  loops = 99;
  await assert.rejects(run(), /revision limit/);
  assert.deepEqual(calls, [1, 2, 3, 2, 3, 2, 3]);
  assert.equal(delivered.length, 0);
  const stopped = events[0].runId;
  assert.equal((await history(db, 1, stopped)).at(-1).failure_code, 'revision_limit');
  assert.deepEqual(await finding(db, 1, 'a', stopped, 7), {
    reason: 'clarify criteria',
    finding: 'draft 3 pass 2',
  });
  await assert.rejects(finding(db, 2, 'a', stopped, 7));
  await assert.rejects(finding(db, 1, 'other', stopped, 7));
  assert.doesNotMatch(JSON.stringify(await history(db, 1)), /clarify criteria|draft 3/);
  await configure(db, 1, { ...settings, version: 1, maxRevisions: 1, runTokens: 6000 });
  await assert.rejects(run(initial), /changed/);
  await assert.rejects(run(), /revision limit/);
  assert.deepEqual(calls, [1, 2, 3, 2, 3]);
  await configure(db, 1, { ...settings, version: 2, maxRevisions: 0 });
  assert.equal((await read()).maxTokens, 6000);
  await assert.rejects(run(), /revision limit/);
  assert.deepEqual(calls, [1, 2, 3]);
  loops = 0;
  await run();
  assert.deepEqual(calls, [1, 2, 3]);
  await configure(db, 1, { ...settings, version: 3, maxRevisions: 2, runTokens: 1000 });
  await assert.rejects(run(), /team token budget/);
  assert.deepEqual(calls, [1, 2]);
  const blocked = (await history(db, 1, events[0].runId)).at(-1);
  assert.equal(blocked.run_used, 1000);
  assert.equal(blocked.failure_code, 'run_budget');
  reviseFirst = true;
  await assert.rejects(run(), /team token budget/);
  assert.deepEqual(calls, [1, 1]);
  assert.equal((await history(db, 1, events[0].runId)).at(-1).run_used, 1000);
  await configure(db, 1, { ...settings, version: 4, runTokens: 2000 });
  await run();
  assert.deepEqual(calls, [1, 1, 2, 3]);
  // The team is on revision one, but research and review are making their first visits.
  assert.deepEqual(
    (await history(db, 1, events[0].runId)).map((r) => r.call_limit),
    [6, 9, 6, 6],
  );
  assert.equal(delivered[0].artifact.content, 'draft 1 pass 1');
  await query("UPDATE agent SET enabled=false WHERE id='tpl-critic'");
  await assert.rejects(finding(db, 1, 'a', stopped, 7));
  await query("UPDATE agent SET enabled=true WHERE id='tpl-critic'");
  await query('DELETE FROM messages WHERE id=$1', [messageId]);
  await assert.rejects(finding(db, 1, 'a', stopped, 7));
  assert.equal(
    (await query('SELECT count(*) FROM agent_chat_findings WHERE message_id=$1', [messageId])).rows[0].count,
    '0',
  );
  console.log(
    'Bounded revisions, approved handoffs, team budget, owner recovery and message retention passed',
  );
}

async function proposalCases(scope) {
  const { reserveOutput, proposalMembers } = require('../src/lib/agent-registry/output.ts');
  const { writerEvidence } = require('../src/lib/agent-registry/handoff.ts');
  const receipts = [];
  mock('db/compat/token-usage', { logTokenUsage: async (row) => receipts.push(row) });
  const { recordTokenUsage } = require('../src/lib/token-logger.ts');
  mock('db/compat/agents', {
    getAgentById: async (id) => ({
      id,
      roleFamily: 'planner',
      enabled: true,
      toolAllowlist: [],
    }),
  });
  mock('db/compat/enabled-models', {});
  mock('tools', { AVAILABLE_TOOLS: {} });
  const messages = [];
  mock('logger', { logger: { error: (_, info) => messages.push(info) } });
  const task =
    'Prepare a consulting proposal for the Government of Suriname for a one-stop window covering ten citizen services.';
  let failed = true;
  const events = [];
  const services = [
    'extract',
    'nationality',
    'reports',
    'driving licence',
    'move',
    'identity',
    'passport',
    'birth',
    'child benefit',
    'AOV',
  ];
  mock('openai', {
    generateResponseWithTools: async (_system, _history, context, prompt) => {
      const meter = getRequestContext().specialist;
      assert(prompt.includes(task));
      const n = meter.step;
      assert.equal(meter.limit, 64000);
      const max = reserveOutput(meter, meter.requested, 765);
      assert.equal(max, failed ? 4096 : 16384);
      const usage = {
        input_tokens: 765,
        output_tokens: failed ? 4096 : 9000,
        total_tokens: failed ? 4861 : 9765,
      };
      recordTokenUsage({ category: 'autonomous', model: 'primary', usage });
      if (failed)
        throw { usage, error: { code: 'max_output_tokens', message: 'sensitive fixture text' }, status: 503 };
      for (let i = 1; i < n; i++) {
        assert(context.includes('Conclusion ' + i));
        assert(context.includes('Unresolved ' + i));
        assert(context.includes('https://example.test/' + i));
        assert(context.includes('Shortened for handoff'));
      }
      return {
        content: JSON.stringify({
          artifact: {
            type: 'text',
            content:
              'Conclusion ' +
              n +
              ' ' +
              services.join(', ') +
              ' ' +
              'detail '.repeat(4500) +
              'Unresolved ' +
              n,
            sources: [{ title: 'Agency', url: 'https://example.test/' + n }],
          },
          confidence: 0.9,
          suggestedNext: { action: 'complete', reason: 'done' },
        }),
        totalTokens: 9765,
      };
    },
  });
  const { invokeAgent } = require('../src/lib/agent-registry/invoker.ts');
  const select = async () =>
    asSelection((await directory(db, scope)).options.find((o) => o.id === 'proposal'));
  const job = {
    scope,
    selection: await select(),
    requestId: randomUUID(),
    task,
    event: (e) => events.push(e),
    evidence: async () => 'Public test fixture',
  };
  const noRetry = () => assert.fail('Unexpected retry after billed output');
  await assert.rejects(executeSelection(db, job, invokeAgent, noRetry), /output limit/);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].total_tokens, 4861);
  assert.equal(messages.length, 1);
  assert(!JSON.stringify(messages).includes('sensitive fixture text'));
  const [failure] = await history(db, 1, events[0].runId);
  assert.equal(failure.failure_code, 'output_limit');
  assert.equal(failure.finish_reason, 'max_output_tokens');
  assert.equal(failure.effective_output, 4096);
  assert.equal(failure.tokens, 4861);
  assert.equal(events.filter((e) => e.state === 'step_started').length, 1);
  const current = async () => (await inventory(db)).agents;
  const originals = await current();
  const versions = proposalMembers.map((id) => originals.find((a) => a.id === id).version);
  await assert.rejects(applyProposalOutput(db, 1, [...versions.slice(0, 3), 'stale']));
  assert((await current()).every((a) => a.output_tokens === null));
  await applyProposalOutput(db, 1, versions);
  await assert.rejects(applyProposalOutput(db, 1, versions));
  for (const agent of await current()) {
    assert.equal(agent.output_tokens, proposalMembers.includes(agent.id) ? 16384 : null);
    assert.equal(agent.max_tokens, 64000);
  }
  await assert.rejects(
    executeSelection(db, { ...job, requestId: randomUUID() }, invokeAgent, noRetry),
    /changed/,
  );
  failed = false;
  events.length = 0;
  const updated = { ...job, selection: await select(), requestId: randomUUID() };
  const result = await executeSelection(db, updated, invokeAgent, noRetry);
  assert.equal(receipts.length, 5);
  assert.equal(result.cards.length, 4);
  assert.equal(events.filter((e) => e.state === 'completed').length, 1);
  assert.equal(events.filter((e) => e.state === 'step_completed').length, 4);
  assert(result.cards.every((c) => c.artifact.content.length > 30000));
  const evidence = writerEvidence(result.cards, 32000);
  assert(evidence.length <= 32000);
  for (const service of services) assert(evidence.includes(service));
  for (let n = 1; n <= 4; n++) {
    assert(evidence.includes('Unresolved ' + n));
    assert(evidence.includes('https://example.test/' + n));
  }
  for (const row of await history(db, 1, result.runId)) {
    assert.equal(row.requested_output, 16384);
    assert.equal(row.effective_output, 16384);
    assert.equal(row.tokens, 9765);
  }
  await assert.rejects(executeSelection(db, updated, invokeAgent, noRetry), /already ran/);
  assert.equal(receipts.length, 5);
  console.log(
    'Billed 4,096 failure, atomic 16K opt-in, four long proposal steps, conclusions and sources passed',
  );
}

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
      champ: {
        ...brief,
        specialist: { version: specialist.version, id: specialist.id, kind: specialist.kind },
      },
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
    review: async (_db,_user,input) => input.action==='review' ? {
      head:'current', files:[{path:'private-name',change:'modified'}],
      checks:{items:[{status:'passed',details:'private-details'}]},
    } : ({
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
      if (job.scope.surface === 'sites') {
        assert.equal(JSON.parse(evidence).preview, 'failed');
        assert.equal(job.gitReview,undefined);
      } else {
        const review=await job.gitReview();
        assert.deepEqual(review.checks,['passed']);
        assert.equal(review.changes.find(c=>c.change==='modified').count,1);
        assert(!JSON.stringify(review).includes('private-'));
      }
      calls++;
      return { cards: [] };
    },
  });
  mock('agent-registry/http', { endpoint: (f) => f });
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
const original = "Summarise yesterday's code changes. What has changed in feature list and ui";
async function gitFixture() {
  await query(`CREATE TABLE categories(id int,organization_id int);
    CREATE TABLE category_prompts(category_id int,prompt_addendum text);
    CREATE TABLE category_tool_configs(category_id int,tool_name text,is_enabled int);
    CREATE TABLE tool_configs(tool_name text,is_enabled int);
    CREATE TABLE function_api_configs(id text,base_url text,tools_schema text,endpoint_mappings text,is_enabled int,status text);
    CREATE TABLE function_api_categories(api_id text,category_id int);
    INSERT INTO categories VALUES(7,7),(8,7);
    INSERT INTO category_prompts VALUES(7,'Check facts via GitHub connector in abhirupbanerjee/ai-assistant.'),(8,'Unrelated category instruction');
    INSERT INTO tool_configs VALUES('function_api',1);
    INSERT INTO function_api_categories VALUES('git',7),('api',7),('other',8);
    INSERT INTO thread_categories VALUES('a',7)`);
  for (const [id,base,ops] of [
    ['git','http://github-connector:8091',['github_list_commits','github_create_issue','github_fake_read']],
    ['api','https://api.github.com',['get_commit']],
    ['other','http://github-connector:8091',['github_get_repo']],
  ]) {
    const endpoints=Object.fromEntries(ops.map(name=>[name,id==='api'?
      {method:'GET',path:'/repos/{owner}/{repo}/commits/{ref}'}:{method:'POST',path:'/'+name}]));
    await query("INSERT INTO function_api_configs VALUES($1,$2,$3,$4,1,'active')",
      [id,base,JSON.stringify(ops.map(name=>({function:{name}}))),JSON.stringify(endpoints)]);
  }
}
async function permissionCases(scope) {
  await gitFixture();
  const {migrateMediaSpecialists}=require('../src/lib/agent-registry/migrate.ts');
  await migrateMediaSpecialists(db);
  const messageId=(await query("SELECT id FROM messages WHERE thread_id='a' LIMIT 1")).rows[0].id;
  const {TeamWorkspace}=require('../src/lib/agent-registry/workspace.ts');
  const job=async id=>{
    const selection=asSelection((await directory(db,scope)).options.find(o=>o.id===id));
    return {scope,selection,requestId:randomUUID(),messageId,task:original,evidence:async()=>'',
      workspace:selection.kind==='team'?new TeamWorkspace():undefined};
  };
  const calls=[];
  const invoke=async (input,action='complete')=>{
    const {specialist:meter,categoryIds}=getRequestContext();
    calls.push(input.agentId);
    assert.equal(input.task,original);
    assert.deepEqual(categoryIds,[7]);
    assert.match(input.instructions,/abhirupbanerjee\/ai-assistant/);
    assert.doesNotMatch(input.instructions,/Unrelated category/);
    assert(!meter.tools.some(n=>['github_create_issue','github_fake_read','github_get_repo','site_project','function_api'].includes(n)));
    await assert.doesNotReject(meter.authorize('github_list_commits'));
    assert.equal(meter.bindings.get('get_commit'),'api');
    return {modelUsed:input.modelOverride,response:{
      artifact:{type:'text',content:'Fixture review of commit data'},confidence:0.9,roleFamily:'critic',
      suggestedNext:{action,reason:'Which branch should I check?'}}};
  };
  for (const id of ['tpl-code-critic','tpl-code-executor','consulting']) {
    const spec=await job(id);
    const res=await executeSelection(db,spec,invoke,async()=>'primary');
    assert.equal(res.cards.length,id==='consulting'?3:1);
  }
  assert.equal(calls.length,5);
  for (const id of ['tpl-code-critic','consulting']) {
    const spec=await job(id);
    const res=await executeSelection(db,spec,input=>invoke(input,'escalate'),async()=>'primary');
    assert.equal(res.cards.length,0);
    assert.match(res.clarification.content,/Which branch should I check/);
    const rows=(await query('SELECT r.status,s.status step,s.failure_code FROM agent_runs r JOIN agent_run_steps s ON s.run_id=r.id WHERE r.id=$1',[res.runId])).rows;
    assert.deepEqual(rows,[{status:'needs_input',step:'needs_input',failure_code:null}]);
  }
  for(const [id,tool] of [['tpl-podcast-executor','podcast_gen'],['tpl-infographic-executor','image_gen'],['tpl-pptx-executor','pptx_gen']]){
    const spec=await job(id);
    const res=await executeSelection(db,{...spec,requestedMedia:['podcast_gen','image_gen','pptx_gen'],
      skills:async(ids,tools)=>{assert.deepEqual(tools,[tool]);return 'Test skill '+tool;}},async input=>{
      const meter=getRequestContext().specialist;
      assert.deepEqual(meter.authorTools,[tool]);
      assert(input.instructions.includes('Test skill '+tool));
      meter.proposals=[{name:tool,raw:'{}'}];
      return invoke(input);
    });
    assert.deepEqual(res.exports,[{name:tool,raw:'{}'}]);
  }
  const spec=await job('tpl-code-critic');
  await assert.rejects(executeSelection(db,spec,async input=>{
    await query("INSERT INTO category_tool_configs VALUES (7,'function_api',0)");
    await getRequestContext().specialist.authorize('github_list_commits');
    assert.fail('dispatched after revocation');
  }));
  await executeSelection(db,await job('tpl-code-critic'),async input=>{
    const meter=getRequestContext().specialist;
    assert.equal(meter.bindings.size,0);
    return {modelUsed:input.modelOverride,response:{artifact:{type:'text',content:'No connector available'},
      confidence:1,roleFamily:'critic',suggestedNext:{action:'complete',reason:'done'}}};
  });
  await query("DELETE FROM thread_categories;DELETE FROM category_tool_configs");
  console.log('Original prompt, Git read isolation, revocation, standalone and team clarification, media roles passed');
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
 CREATE TABLE messages(id text PRIMARY KEY DEFAULT gen_random_uuid()::text,thread_id text,role text,metadata_json text,created_at timestamp default now());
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
  await classify(db, 1, [
    { ...tierChange, catalog: 'swarm_full', legacy: 'swarm_full', tier: 'unclassified' },
  ]);
  assert.equal(
    (await query('SELECT count(*) FROM agent_capability_history WHERE author=1')).rows[0].count,
    '3',
  );
  console.log('Capability roles, stale snapshots, atomic rollback, dual writes, history and removal passed');
  await migrateSpecialists(db);
  await migrateSpecialists(db);
  await migrateSpecialistOutput(db);
  await migrateSpecialistOutput(db);
  await migrateTeamLimits(db);
  await migrateTeamLimits(db);
  await migrationCases();
  await migrateTeamCalls(db);
  await migrateTeamCalls(db);
  assert((await inventory(db)).teams.every((t) => t.initial_calls === 6 && t.revision_calls === 3));
  const all = await inventory(db);
  assert.equal(all.agents.length, 20);
  assert.equal(all.teams.length, 9);
  assert.equal((await query('SELECT count(*) FROM agent_versions')).rows[0].count, '20');
  const scope = { surface: 'chat', user: 1, thread: 'a' };
  process.env.AGENT_REGISTRY_SUGGESTIONS = 'true';
  await permissionCases(scope);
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
  const stagedRules = rules;
  assert.equal(
    matchSuggestions('Prepare a consulting proposal for Suriname', options, stagedRules)[0].id,
    'proposal',
  );
  for (const prompt of ['Discuss consulting strategy', 'Review my proposal notes', 'Book a consultation'])
    assert(!matchSuggestions(prompt, options, stagedRules).some((o) => o.id === 'proposal'));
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
  const fail = async (input) => ({
    ...(await invoke(input)),
    error: 'rate limit',
    retryReason: 'rate_limit',
  });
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
  await proposalCases(scope);
  await iterationCases(scope);
  await callLimitCases(scope);
  await largeBudgetCases(scope);
  for (const [surface, id] of [
    ['dev', 'software'],
    ['sites', 'website'],
    ['champ', 'tender'],
    ['chat', 'consulting'],
  ]) {
    const t = (await inventory(db)).teams.find((t) => t.id === id);
    await configure(db, 1, { ...t, kind: 'team', keywords: '', runTokens: 2000000 });
    const selected = (await directory(db, { surface, user: 1 })).options.find((o) => o.id === id);
    assert.equal(selected.maxTokens, 64000 * t.members.length);
  }
  console.log('Admin-only writes and effective team budgets in Chat, Champ, Dev and Sites passed');
  await require('./test-chat-runs.cjs')(db,query);
  await workspaceCases();
  const agent = (await inventory(db)).agents.find((a) => a.id === 'tpl-researcher');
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
  for (const outputTokens of [0, -1, 9.5, '16384', 250001]) {
    await assert.rejects(configure(db, 1, { ...settings, outputTokens }), /whole number/);
  }
  await configure(db, 1, { ...settings, modelId: 'backup', outputTokens: 6000 });
  assert.equal((await inventory(db)).agents.find((a) => a.id === agent.id).output_tokens, 6000);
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
