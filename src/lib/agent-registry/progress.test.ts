import assert from 'node:assert/strict';
import test from 'node:test';
import { findingSummary, specialistStatus } from './progress';

test('live handovers are short plain text and retain the revision and current position', () => {
  const line = findingSummary('## Findings\n**Five pilot services** identified. [Source](https://example.org)\nPrivate appendix', 'Pending');
  assert.equal(line, 'Five pilot services identified. Source');
  assert.equal(findingSummary('https://example.org/long-url', 'Pending'), 'Pending');
  assert.ok(findingSummary('lengthy result '.repeat(100), 'Pending').length <= 200);
  assert.equal(specialistStatus({ type:'specialist', runId:'1', state:'step_started', step:2,
    total:3, revision:1, name:'Research Analyst' }), 'Research Analyst · Step 2 of 3 · Revision 1');
});
