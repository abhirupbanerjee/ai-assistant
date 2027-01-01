import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

// A preloaded registry masks partially initialized CommonJS exports.
for (const entry of ['tools/kb-read', 'tools', 'upload-source']) {
  test(`KB tools initialize when ${entry} loads first`, () => {
    execFileSync(process.execPath, ['--import', 'tsx', '-e', `
      const assert = require('node:assert/strict');
      require('./src/lib/${entry}');
      const { kbReadTool } = require('./src/lib/tools/kb-read');
      const { AVAILABLE_TOOLS } = require('./src/lib/tools');
      assert.equal(typeof kbReadTool.execute, 'function');
      assert.equal(AVAILABLE_TOOLS.kb_read.execute, kbReadTool.execute);
    `], { timeout: 60000 });
  });
}
