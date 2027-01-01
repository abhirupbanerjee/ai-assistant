import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

// A preloaded registry masks partially initialized CommonJS exports.
for (const entry of ['tools/kb-read', 'tools', 'upload-source']) {
  test(`KB tools initialize when ${entry} loads first`, () => {
    const child = spawnSync(process.execPath, ['--import', 'tsx', '-e', `
      const assert = require('node:assert/strict');
      require('./src/lib/${entry}');
      const { kbReadTool } = require('./src/lib/tools/kb-read');
      const { AVAILABLE_TOOLS } = require('./src/lib/tools');
      assert.equal(typeof kbReadTool.execute, 'function');
      assert.equal(AVAILABLE_TOOLS.kb_read.execute, kbReadTool.execute);
    `], { timeout: 60000, encoding: 'utf8' });
    assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  });
}

test('only indexing loads the model client and writes to the owning thread', async () => {
  // Node isolates test files. Replace external services in this process only.
  function stub(id: string, exports: object) {
    const filename = require.resolve(id);
    require.cache[filename] = { id: filename, filename, loaded: true, exports } as NodeModule;
  }
  const writes: unknown[][] = [];
  stub('../db/compat', {
    getUploadDocumentById: async () => ({ thread_id: 'private', filename: 'a.txt', user_id: 1, status: 'ready' }),
  });
  stub('../vector-store', {
    getVectorStore: async () => ({
      collectionExists: async () => true,
      addDocuments: async (...args: unknown[]) => writes.push(args),
    }),
  });
  const uploads: typeof import('../upload-source') = require('../upload-source');
  assert.equal(require.cache[require.resolve('../openai')], undefined);
  stub('../openai', { createEmbeddings: async (texts: string[]) => texts.map(text => [text.length]) });
  await uploads.indexUploadSections('doc', [{ seq: 1, pageStart: 2, pageEnd: 2, charStart: 0, charEnd: 4, text: 'test' }]);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].slice(0, 4), ['uploads-private', ['doc-chunk-1'], [[4]], ['test']]);
});
