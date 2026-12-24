import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

test('the standalone task worker bundles without app aliases or the agent registry', async () => {
  // Match Dockerfile's task-builder stage, which has no tsconfig.json.
  const result = await build({
    entryPoints: ['src/lib/task-runs/worker.ts'],
    bundle: true,
    platform: 'node',
    target: 'node20',
    external: ['pg-native'],
    tsconfigRaw: {},
    write: false,
    metafile: true,
    logLevel: 'silent',
  });
  for (const path of Object.keys(result.metafile.inputs)) {
    assert.ok(
      path.split('/').includes('node_modules') || path.startsWith('src/lib/') || path === 'public/solution-engine.js',
      `Missing from the task-builder Docker stage: ${path}`,
    );
    assert.ok(!path.startsWith('src/lib/agent-registry/'), `App-only dependency in task worker: ${path}`);
  }
});
