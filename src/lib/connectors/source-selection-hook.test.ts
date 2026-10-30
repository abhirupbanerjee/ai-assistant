import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';
import type { useThreadSources } from '../../hooks/useThreadSources';

type Controls = ReturnType<typeof useThreadSources>;
type Effect = () => void | (() => void);
type Slot = { value: unknown; deps?: readonly unknown[]; cleanup?: () => void };
const auto = { policy: { version: 1, mode: 'auto', webEnabled: true }, revision: 0, bindingId: null, providerBindings: {} };
const selected = { policy: { version: 1, mode: 'selected', sources: ['notion'], webEnabled: false }, revision: 3,
  bindingId: 'binding', providerBindings: { notion: 'binding' } };

/** Execute the unchanged hook with deterministic hook slots and controlled fetch.
 * This catches state-machine regressions; it is not a browser/React renderer test. */
function harness(fetcher: (url: string, options?: RequestInit) => Promise<Response>) {
  const slots: Slot[] = [];
  let index = 0;
  let thread: string | null = 'thread';
  let value: Controls;
  const effects: (() => void)[] = [];
  const same = (a?: readonly unknown[], b?: readonly unknown[]) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const react = {
    useState(initial: unknown) {
      const i = index++;
      slots[i] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [slots[i].value, (next: unknown) => { slots[i].value = typeof next === 'function' ? next(slots[i].value) : next; }];
    },
    useRef(initial: unknown) { const i = index++; slots[i] ??= { value: { current: initial } }; return slots[i].value; },
    useCallback(callback: unknown, deps: readonly unknown[]) {
      const i = index++;
      if (!same(slots[i]?.deps, deps)) slots[i] = { value: callback, deps };
      return slots[i].value;
    },
    useEffect(effect: Effect, deps: readonly unknown[]) {
      const i = index++;
      if (same(slots[i]?.deps, deps)) return;
      const previous = slots[i]?.cleanup;
      slots[i] = { value: null, deps };
      effects.push(() => { previous?.(); const cleanup = effect(); if (cleanup) slots[i].cleanup = cleanup; });
    },
  };
  const filename = resolve('src/hooks/useThreadSources.ts');
  const originalRequire = createRequire(filename);
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} as { useThreadSources: typeof useThreadSources } };
  new Function('require', 'module', 'exports', 'fetch', compiled)(
    (name: string) => name === 'react' ? react : originalRequire(name), module, module.exports, fetcher);
  const render = () => {
    index = 0;
    value = module.exports.useThreadSources(thread, true);
    for (const effect of effects.splice(0)) effect();
    return value;
  };
  render();
  return {
    get value() { return value; },
    async flush() { for (let i = 0; i < 4; i++) { await new Promise(resolve => setImmediate(resolve)); render(); } return value; },
    switchThread(id: string) { thread = id; render(); },
    close() { for (const slot of slots) slot.cleanup?.(); },
  };
}

test('failed source GET does not disable ordinary chat or assert/save an Auto policy; retry restores saved Selected', async () => {
  let fail = true;
  let writes = 0;
  const h = harness(async (url, options) => {
    if (options?.method === 'PUT') writes++;
    if (url === '/api/connectors/sources') return Response.json({ providers: [], bindings: [] });
    return fail ? Response.json({ code: 'TEMPORARY_FAILURE' }, { status: 500 }) : Response.json(selected);
  });
  try {
    const failed = await h.flush();
    assert(failed.loadError); assert.equal(failed.error, null); assert.equal(failed.blocked, false);
    assert.deepEqual(await failed.prepareSubmission('thread'), {});
    assert.equal(writes, 0);
    fail = false;
    await failed.retry();
    const recovered = await h.flush();
    assert.equal(recovered.loadError, null); assert.equal(recovered.selection.policy.mode, 'selected');
    assert.equal(recovered.blocked, false);
    assert.deepEqual(await recovered.prepareSubmission('thread'), { sourcePolicy: selected.policy, sourcePolicyRevision: 3 });
  } finally { h.close(); }
});

test('a known Selected policy survives reload failure and remains blocked, never silently downgraded', async () => {
  let fail = false;
  const h = harness(async url => url === '/api/connectors/sources' ? Response.json({ providers: [], bindings: [] })
    : fail ? Response.json({ code: 'TEMPORARY_FAILURE' }, { status: 503 }) : Response.json(selected));
  try {
    await h.flush(); fail = true;
    await h.value.retry();
    const failed = await h.flush();
    assert.equal(failed.selection.policy.mode, 'selected'); assert.equal(failed.blocked, true);
    await assert.rejects(failed.prepareSubmission('thread'), /Retry loading source settings/);
    await failed.change(auto.policy as Parameters<Controls['change']>[0], {});
    assert.equal((await h.flush()).selection.policy.mode, 'selected');
  } finally { h.close(); }
});

test('late retry response cannot replace the next conversation policy', async () => {
  let pending = false;
  let release!: (response: Response) => void;
  const h = harness(async url => {
    if (url === '/api/connectors/sources') return Response.json({ providers: [], bindings: [] });
    if (url.includes('/next/')) return Response.json(selected);
    if (pending) return new Promise<Response>(resolve => { release = resolve; });
    return Response.json(auto);
  });
  try {
    await h.flush(); pending = true;
    const retry = h.value.retry();
    h.switchThread('next'); await h.flush();
    release(Response.json(auto)); await retry;
    const next = await h.flush();
    assert.equal(next.selection.threadId, 'next'); assert.equal(next.selection.policy.mode, 'selected');
    assert.equal(next.loadError, null);
  } finally { h.close(); }
});

test('only explicit PostgreSQL-required response is treated as unsupported legacy storage', async () => {
  const h = harness(async url => url === '/api/connectors/sources'
    ? Response.json({ code: 'HOSTED_DISABLED' }, { status: 503 })
    : Response.json({ code: 'POSTGRES_REQUIRED' }, { status: 503 }));
  try {
    const result = await h.flush();
    assert.equal(result.loadError, null); assert.equal(result.blocked, false);
    assert.equal((await result.prepareSubmission('thread')).sourcePolicy?.mode, 'auto');
  } finally { h.close(); }
});
