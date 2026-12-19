import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewCheck, smokeEvidence, checkSummary } from './checks';

test('attribution, old status-only history, revision changes and feedback', () => {
  const events = [{ action: 'smoke_passed', note: 'one', revision: 'r1' }];
  const site = {
    id: 'one',
    draft_revision: 'r1',
    history_json: JSON.stringify(events),
    stage: 'preview' as const,
    live_revision: null,
    approved_revision: null,
  };
  const item = previewCheck(site, 'r1');
  assert.equal(item.provider, 'Sites browser worker');
  assert.equal(item.history?.[0].evidence, undefined);
  assert.equal(checkSummary({ items: [item] }), '1 of 1 recorded check passed.');
  assert.equal(previewCheck(site, 'r2').history?.length, 0);
  assert.match(checkSummary({ items: [previewCheck(site, 'r2')] }), /No current/);
  assert.equal(
    previewCheck(
      { ...site, history_json: JSON.stringify([...events, { action: 'feedback', revision: 'r1' }]) },
      'r1',
    ).status,
    'not_run',
  );
  assert.match(checkSummary({ items: [item], partial: true }), /partial/);
  assert.match(checkSummary({ items: [], unavailable: true }), /unavailable/);
});
test('ignore browser payloads outside the fixed protocol', () => {
  const safe = smokeEvidence(
    {
      run: 'private',
      steps: {
        document: { status: 'passed', ms: 4, log: 'private' },
        navigation: { status: 'skipped' },
        session: { status: 'failed' },
        rogue: 'private',
      },
    },
    Date.now(),
  );
  assert.doesNotMatch(JSON.stringify(safe), /private/);
  assert.deepEqual(
    safe.steps.map((s) => s.status),
    ['passed', 'skipped', 'failed', 'not reached', 'not reached'],
  );
});

test('completed runs supersede reservations and lost workers are visible', () => {
  const state = {
    id: 'one',
    draft_revision: 'v1',
    stage: 'preview' as const,
    live_revision: null,
    approved_revision: null,
  };
  const event = {
    at: new Date(0).toISOString(),
    note: 'one',
    revision: 'v1',
    action: 'smoke_not_run',
    evidence: { run: 'same', pending: true },
  };
  const review = (items: unknown[]) => previewCheck({ ...state, history_json: JSON.stringify(items) }, 'v1');
  assert.equal(review([event]).history?.[0].status, 'interrupted');
  const pass = review([event, { ...event, action: 'smoke_passed', evidence: { run: 'same', steps: [] } }]);
  assert.equal(pass.history?.length, 1);
  assert.equal(pass.status, 'passed');
});
