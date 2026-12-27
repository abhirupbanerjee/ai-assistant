import test from 'node:test';
import assert from 'node:assert/strict';
import { updateToolExecutions } from './tool-executions';
import type { ToolExecutionState } from '@/types/stream';

test('operations keep independent status and duration for repeated and parallel tool calls', () => {
  let rows: ToolExecutionState[] = [];
  const name = 'web_extract';
  const start = (callId?: string) => {
    rows = updateToolExecutions(rows, { type: 'tool_start', name, displayName: 'Web Extract', callId }, 5);
  };
  const end = (success: boolean, callId?: string) => {
    rows = updateToolExecutions(rows, {
      type: 'tool_end', name, callId, success, duration: success ? 135 : 0, error: success ? undefined : 'limit',
    }, 140);
  };
  start('a');
  start('b');
  end(false, 'b');
  end(false, 'unknown');
  assert.deepEqual(rows.map(r => r.status), ['running', 'error']);
  end(true, 'a');
  end(false, 'a');
  start();
  start();
  end(true);
  assert.deepEqual(rows.map(r => [r.status, r.duration, r.error]), [
    ['success', 135, undefined], ['error', 0, 'limit'], ['success', 135, undefined],
    ['running', undefined, undefined],
  ]);
});

test('expected tool stops keep their reason and do not report successful results', () => {
  for (const outcome of ['skipped','limited','quota'] as const) {
    const name='web_search';
    const rows = updateToolExecutions([], {type:'tool_start',name,displayName:'Web Search'}, 1);
    const [end] = updateToolExecutions(rows, {type:'tool_end',name,duration:3,success:false,outcome}, 4);
    assert.equal(end.outcome,outcome);
    assert.notEqual(end.status,'success');
  }
});
