import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_TEAM_TOKENS, effectiveTeamBudget, validTeamBudget, memberCallLimit } from './catalogue';
import { nextMember } from './iterations';
import { charged, reserveOutput, settleOutput, type SpecialistMeter } from './output';

test('additional calls are bounded by actual repeats and the revision maximum', () => {
  assert.deepEqual(
    [0, 1, 2, 3].map((n) => memberCallLimit(6, 3, n)),
    [6, 9, 12, 12],
  );
  assert.equal(memberCallLimit(12, 6, 2), 24);
  assert.equal(memberCallLimit(4, 0, 2), 4);
  assert.equal(memberCallLimit(50, 50, 5), 24);
});

const members = [
  { id: 'planner', name: 'Business Analyst', role_family: 'planner' },
  { id: 'research', name: 'Research Analyst', role_family: 'researcher' },
  { id: 'review', name: 'Reviewer', role_family: 'critic' },
];
const correction = { action: 'loop_back', reason: 'Check the evidence' } as const;

test('handoffs allow only the next member, even when revisions are disabled', () => {
  const handoff = { action: 'handoff', reason: 'verify' } as const;
  for (const target_role of [undefined, 'Research Analyst', 'researcher', 'research', 'step 2']) {
    assert.deepEqual(nextMember(members, 0, 0, 0, { ...handoff, target_role }), { index: 1, revision: 0 });
  }
  for (const target_role of ['planner', 'review', 'unpublished']) {
    assert.deepEqual(nextMember(members, 0, 0, 2, { ...handoff, target_role }), { stop: 'invalid_handoff' });
  }
  assert.deepEqual(nextMember(members, 2, 0, 2, handoff), { stop: 'invalid_handoff' });
  assert.deepEqual(nextMember(members, 0, 0, 2, { action: 'escalate', reason: 'approval' }), {
    stop: 'escalated',
  });
});

test('a revision can correct the first draft, a named predecessor or its own work, never a future agent', () => {
  assert.deepEqual(nextMember(members, 0, 0, 2, correction), { index: 0, revision: 1 });
  assert.deepEqual(nextMember(members, 2, 1, 2, correction), { index: 1, revision: 2 });
  assert.deepEqual(nextMember(members, 2, 1, 2, { ...correction, target_subtask: 'planner' }), {
    index: 0,
    revision: 2,
  });
  assert.deepEqual(nextMember(members, 2, 0, 2, { ...correction, target_subtask: 'review' }), {
    index: 2,
    revision: 1,
  });
  for (const target_subtask of ['review', 'another', 'step 3']) {
    assert.deepEqual(nextMember(members, 1, 0, 2, { ...correction, target_subtask }), {
      stop: 'invalid_revision',
    });
  }
  assert.deepEqual(nextMember(members, 0, 0, 0, correction), { stop: 'revision_limit' });
  assert.deepEqual(nextMember(members, 2, 2, 99, correction), { stop: 'revision_limit' });
});

const meter = (): SpecialistMeter => ({
  runId: 'test',
  step: 4,
  user: 1,
  tools: [],
  limit: 3000,
  runRemaining: 1000,
  requested: 4096,
  used: 0,
  calls: 0,
});
test('remaining team tokens clamp output on each tool call, with no spend after exhaustion', () => {
  const m = meter();
  assert.equal(reserveOutput(m, 4096, 200), 800);
  m.used = 650;
  settleOutput(m);
  assert.equal(reserveOutput(m, 4096, 100), 250);
  m.used = 1000;
  settleOutput(m);
  assert.throws(() => reserveOutput(m, 4096, 1), { code: 'run_budget' });
  assert.equal(m.calls, 2);
});
test('missing receipts consume the unreported reservation without inflating known billed tokens', () => {
  const m = meter();
  reserveOutput(m, 300, 100);
  settleOutput(m);
  settleOutput(m);
  assert.equal(charged(m), 400);
  assert.equal(m.used, 0);
  assert.equal(reserveOutput(m, 4096, 150), 450);
  m.used = 250;
  settleOutput(m);
  assert.equal(charged(m), 650);
  assert.throws(() => reserveOutput(m, 4096, 350), { code: 'run_budget' });
});
test('unexpected provider overruns stop execution and revisions cannot reset previously spent calls', () => {
  const m = meter();
  reserveOutput(m, 600, 200);
  m.used = 1100;
  assert.throws(() => settleOutput(m), { code: 'run_budget' });
  const retry = { ...meter(), previousCalls: 5 };
  reserveOutput(retry, 100, 50);
  retry.used = 90;
  settleOutput(retry);
  assert.throws(() => reserveOutput(retry, 500, 50), { code: 'call_limit' });
  assert.equal(retry.calls, 1);
});

test('team budget boundaries, defaults and member ceilings are independent', () => {
  assert.equal(DEFAULT_TEAM_TOKENS, 500000);
  for (const value of [1000, 128001, 500000, 2000000]) assert(validTeamBudget(value));
  for (const value of [null, undefined, NaN, Infinity, false, 999, 1000.5, '500000', 2000001])
    assert(!validTeamBudget(value));
  assert.equal(effectiveTeamBudget(3000000, Array(5).fill({ max_tokens: 500000 })), 2000000);
  assert.equal(effectiveTeamBudget(128000, [{ max_tokens: 128000 }, { max_tokens: 64000 }]), 128000);
});

test('Suriname research still respects its own allowance when the team ceiling increases', () => {
  const runRemaining =
    effectiveTeamBudget(
      DEFAULT_TEAM_TOKENS,
      [64000, 128000, 64000].map((max_tokens) => ({ max_tokens })),
    ) - 10289;
  assert.equal(runRemaining, 245711);
  const research = { ...meter(), runRemaining, used: 43988, limit: 128000 };
  assert.throws(() => reserveOutput({ ...research, limit: 64000 }, 16384, 20012), { code: 'step_budget' });
  assert.equal(reserveOutput(research, 16384, 32000), 16384);
});
