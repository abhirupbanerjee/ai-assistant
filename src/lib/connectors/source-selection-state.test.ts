import test from 'node:test';
import assert from 'node:assert/strict';
import { autoSourcePolicy, guardedJson, incompleteSourceSelection, OperationCoordinator, SourceSelectionCoordinator,
  sourceSelectionPayload, type SourceOperation } from './source-selection-state';
import type { ProviderBindingSelection, SourcePolicy } from '../../types/hosted-connectors';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Like fetch mocks that ignore AbortSignal, JSON deliberately finishes even after cancellation.
function pendingJson<T>(operation: SourceOperation, commit: (data: T) => void) {
  const json = deferred<T>();
  const result = guardedJson(operation, { json: () => json.promise }).then(data => {
    operation.assertCurrent();
    commit(data);
    return data;
  });
  return { ...json, result };
}
const selected: SourcePolicy = { version: 1, mode: 'selected', sources: ['notion', 'google_drive', 'onedrive'], webEnabled: false };
const bindings: ProviderBindingSelection = { notion: 'notion-a', google_drive: 'google-b', onedrive: 'microsoft-c' };

test('a thread switch aborts an old load even during JSON parsing', async () => {
  const state = new SourceSelectionCoordinator('a');
  const operation = state.start('load');
  const commits: string[] = [];
  const old = pendingJson<string>(operation, value => commits.push(value));
  const rejected = assert.rejects(old.result, /canceled/);
  state.observeThread('b');
  assert.equal(operation.signal.aborted, true);
  old.resolve('a policy');
  await rejected;
  assert.deepEqual(commits, []);
});

test('switching away and back never revives an old submission snapshot', () => {
  const state = new SourceSelectionCoordinator('a');
  const snapshot = state.identity();
  state.observeThread('b'); state.observeThread('a');
  assert.equal(state.accepts(snapshot, 'a'), false);
  assert.throws(() => state.beginPrepare(snapshot, 'a'), /changed/);
});

test('new-thread prepare allows exactly null -> its target while JSON is pending', async () => {
  const state = new SourceSelectionCoordinator(null);
  const snapshot = state.identity();
  const operation = state.beginPrepare(snapshot, 'created');
  const commits: string[] = [];
  const save = pendingJson<string>(operation, value => commits.push(value));
  state.observeThread('created');
  assert.equal(operation.signal.aborted, false);
  assert.equal(state.accepts(snapshot, 'created'), true);
  assert.equal(state.shouldLoad({ threadId: null, ready: true, identity: snapshot }), false);
  save.resolve('selected revision 1');
  await save.result;
  const saved = { threadId: 'created', ready: true, identity: state.targetIdentity('created') };
  state.finish('prepare', operation);
  assert.equal(state.shouldLoad(saved), false, 'a later initial effect cannot load Auto over the save');
  assert.deepEqual(commits, ['selected revision 1']);
});

test('a handoff completed before the thread render is also protected from the initial GET', () => {
  const state = new SourceSelectionCoordinator(null);
  const operation = state.beginPrepare(state.identity(), 'created');
  const saved = { threadId: 'created', ready: true, identity: state.targetIdentity('created') };
  state.finish('prepare', operation);
  state.observeThread('created');
  assert.equal(state.shouldLoad(saved), false);
  assert.equal(state.accepts(saved.identity, 'created'), true);
});

test('the pre-createThread snapshot remains usable when the target rendered first', () => {
  const state = new SourceSelectionCoordinator(null);
  const snapshot = state.identity();
  state.observeThread('created');
  const load = state.start('load');
  const operation = state.beginPrepare(snapshot, 'created');
  assert.equal(load.signal.aborted, true);
  assert.equal(operation.isCurrent(), true);
});

test('an unrelated thread switch aborts new-thread PUT and prevents policy return/commit', async () => {
  const state = new SourceSelectionCoordinator(null);
  const operation = state.beginPrepare(state.identity(), 'created');
  let sent = false;
  const save = pendingJson<string>(operation, () => { sent = true; });
  const rejected = assert.rejects(save.result, /canceled/);
  state.observeThread('unrelated');
  assert.equal(operation.signal.aborted, true);
  save.resolve('old successful PUT');
  await rejected;
  assert.equal(sent, false);
});

test('a switch after the expected handoff still cancels the pending prepare', async () => {
  const state = new SourceSelectionCoordinator(null);
  const operation = state.beginPrepare(state.identity(), 'created');
  const save = pendingJson<string>(operation, () => assert.fail('must not commit'));
  const rejected = assert.rejects(save.result, /canceled/);
  state.observeThread('created'); state.observeThread('unrelated');
  save.resolve('old selected');
  await rejected;
  assert.equal(operation.signal.aborted, true);
});

test('switching to an unrelated thread before prepare refuses before dispatch', () => {
  const state = new SourceSelectionCoordinator(null);
  const snapshot = state.identity();
  state.observeThread('unrelated');
  assert.throws(() => state.beginPrepare(snapshot, 'created'), /changed/);
  state.observeThread('created');
  assert.throws(() => state.beginPrepare(snapshot, 'created'), /changed/);
});

test('an edit while thread creation is pending invalidates the captured draft', () => {
  const state = new SourceSelectionCoordinator(null);
  const snapshot = state.identity();
  state.edited();
  assert.throws(() => state.beginPrepare(snapshot, 'created'), /changed/);
});

test('an edit during pending prepare aborts its PUT and refuses the old result', async () => {
  const state = new SourceSelectionCoordinator(null);
  const operation = state.beginPrepare(state.identity(), 'created');
  const save = pendingJson<string>(operation, () => assert.fail('must not send old policy'));
  const rejected = assert.rejects(save.result, /canceled/);
  state.edited();
  save.resolve('old selected');
  await rejected;
  assert.equal(operation.signal.aborted, true);
});

test('an initial GET cannot overwrite a newer successful Selected save', async () => {
  const state = new SourceSelectionCoordinator('a');
  const loadOperation = state.start('load');
  let policy = 'initial';
  const load = pendingJson<string>(loadOperation, value => { policy = value; });
  const rejected = assert.rejects(load.result, /canceled/);
  state.edited();
  const saveOperation = state.start('save');
  const save = pendingJson<string>(saveOperation, value => { policy = value; });
  save.resolve('selected'); await save.result;
  load.resolve('auto'); await rejected;
  assert.equal(policy, 'selected');
});

test('a stale save cannot replace a later save or finish its busy operation', async () => {
  const state = new SourceSelectionCoordinator('a');
  state.edited();
  const first = state.start('save');
  let policy = '';
  const old = pendingJson<string>(first, value => { policy = value; });
  const rejected = assert.rejects(old.result, /canceled/);
  state.edited();
  const second = state.start('save');
  const latest = pendingJson<string>(second, value => { policy = value; });
  state.finish('save', first);
  assert.equal(state.pending('save'), true);
  latest.resolve('latest'); await latest.result;
  old.resolve('stale'); await rejected;
  assert.equal(first.signal.aborted, true);
  assert.equal(policy, 'latest');
});

test('existing-thread PUT is aborted on thread switch', () => {
  const state = new SourceSelectionCoordinator('a');
  const save = state.start('save');
  state.observeThread('b');
  assert.equal(save.signal.aborted, true);
  assert.equal(save.isCurrent(), false);
});

test('unmount blocks late availability, load, save and prepare JSON, including effect replay', async () => {
  for (const lane of ['availability', 'load', 'save', 'prepare']) {
    const state = new SourceSelectionCoordinator(null);
    const operation = lane === 'prepare' ? state.beginPrepare(state.identity(), 'created') : state.start(lane);
    const pending = pendingJson<string>(operation, () => assert.fail(`${lane} updated after unmount`));
    const rejected = assert.rejects(pending.result, /canceled/);
    state.dispose(); state.activate();
    state.start(lane);
    pending.resolve('old JSON'); await rejected;
    assert.equal(operation.signal.aborted, true);
  }
});

test('prepare after unmount refuses before a request can be dispatched', () => {
  const state = new SourceSelectionCoordinator(null);
  const snapshot = state.identity();
  state.dispose();
  assert.throws(() => state.beginPrepare(snapshot, 'created'), /canceled/);
});

test('JSON is not even read if the response arrives after cancellation', async () => {
  const operations = new OperationCoordinator();
  const operation = operations.start('availability');
  operations.dispose();
  await assert.rejects(guardedJson(operation, { json: async () => assert.fail('JSON must not be read') }), /canceled/);
});

test('profile form changes fence an old save and its follow-up refresh', async () => {
  const operations = new OperationCoordinator();
  const save = operations.start('form');
  let form = 'later binding';
  const refresh = pendingJson<string>(save, value => { form = value; });
  const rejected = assert.rejects(refresh.result, /canceled/);
  operations.cancel('form'); // choose/editForm uses this same fence.
  refresh.resolve('old saved binding'); await rejected;
  assert.equal(form, 'later binding');
  assert.equal(save.signal.aborted, true);
});

test('profile refresh supersedes old load and unmount cancels save/refresh', async () => {
  const operations = new OperationCoordinator();
  const old = operations.start('form');
  const initial = pendingJson<string>(old, () => assert.fail('old load committed'));
  const oldRejected = assert.rejects(initial.result, /canceled/);
  const refresh = operations.start('form');
  const pending = pendingJson<string>(refresh, () => assert.fail('refresh committed after unmount'));
  const refreshRejected = assert.rejects(pending.result, /canceled/);
  operations.dispose();
  initial.resolve('old setup'); pending.resolve('fresh setup');
  await Promise.all([oldRejected, refreshRejected]);
  assert.equal(old.signal.aborted, true);
  assert.equal(refresh.signal.aborted, true);
});

test('Selected blocks empty and incomplete per-provider maps, without falling back to Auto', () => {
  assert.equal(incompleteSourceSelection({ ...selected, sources: [] }, bindings), true);
  for (const missing of selected.sources) {
    const partial = { ...bindings }; delete partial[missing];
    assert.equal(incompleteSourceSelection(selected, partial), true);
    assert.equal(sourceSelectionPayload(selected, partial, 2).policy.mode, 'selected');
  }
  assert.equal(incompleteSourceSelection(selected, bindings), false);
  assert.equal(incompleteSourceSelection(autoSourcePolicy(), {}), false);
});

test('serialization preserves Notion alias, every provider choice and expected revision without mutation', () => {
  const payload = sourceSelectionPayload(selected, bindings, 7);
  assert.deepEqual(JSON.parse(JSON.stringify(payload)), {
    policy: selected, providerBindings: bindings, bindingId: 'notion-a', expectedRevision: 7,
  });
  payload.providerBindings.notion = 'changed';
  assert.equal(bindings.notion, 'notion-a');
  assert.notEqual(payload.policy, selected);
  assert.notEqual(payload.policy.mode === 'selected' && payload.policy.sources, selected.sources);
});

test('serialization filters deselected providers and never uses Drive as the Notion alias', () => {
  const drive: SourcePolicy = { ...selected, sources: ['google_drive', 'onedrive'] };
  assert.deepEqual(sourceSelectionPayload(drive, bindings, 3), {
    policy: drive, providerBindings: { google_drive: 'google-b', onedrive: 'microsoft-c' }, bindingId: null, expectedRevision: 3,
  });
  const auto = { ...autoSourcePolicy(), webEnabled: false };
  assert.deepEqual(sourceSelectionPayload(auto, bindings, 4), { policy: auto, providerBindings: {}, bindingId: null, expectedRevision: 4 });
});
