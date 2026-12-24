import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnose, outputCeiling, reserveOutput, type SpecialistMeter } from './output';
import { excerpt, handoff, stepContext, writerEvidence } from './handoff';
import type { Card } from './catalogue';

function step(): SpecialistMeter {
  return { runId: 'test', step: 1, user: 1, tools: [], limit: 64000, requested: 16384, calls: 0, used: 0 };
}

test('per-call ceiling never inflates small steps or explicit model limits', () => {
  assert.equal(outputCeiling(64000), 4096);
  assert.equal(outputCeiling(64000, 16384), 16384);
  assert.equal(outputCeiling(12001, 16384), 6000);
  assert.equal(outputCeiling(64000, 16384, 6000), 6000);
  assert.equal(outputCeiling(64000, 16384, 128000), 16384);
  const meter = step();
  meter.used = 50000;
  assert.equal(reserveOutput(meter, 16384, 6000), 8000);
  assert.throws(() => reserveOutput(meter, 16384, 14000), /insufficient/);
  assert.equal(meter.calls, 1);
  assert.equal(meter.error, 'step_budget');
});

test('seventh call fails before transport and no diagnostic contains raw provider text', () => {
  const meter = step();
  for (let i = 0; i < 6; i++) assert.equal(reserveOutput(meter, 16384, 1000), 16384);
  assert.throws(() => reserveOutput(meter, 16384, 1000), /model call limit/);
  assert.equal(meter.calls, 6);
  for (const [error, code] of [
    [{ cause: { finishReason: 'length' } }, 'output_limit'],
    [{ code: 'REQUEST_BUDGET_EXCEEDED' }, 'input_limit'],
    [{ error: { code: 'invalid_tool_call' } }, 'invalid_response'],
    [{ message: 'timed out waiting for content' }, 'timeout'],
    [{ code: 'private input', message: 'private input' }, 'provider_error'],
  ] as const) {
    const attempt = step();
    assert.equal(diagnose(attempt, error), code);
    assert(!JSON.stringify(attempt).includes('private input'));
  }
});

test('overlong citations are omitted whole, and writer JSON stays bounded after escaping', () => {
  const url = 'https://example.test/' + 'x'.repeat(10000);
  const artifact = {
    type: 'text',
    content: 'Opening ' + '"'.repeat(24000) + ' Issue\n' + url,
    sources: [url],
  };
  const c = { agentName: 'Agent', artifact } as Card;
  const summary = handoff([c], 3000)[0][1];
  assert(summary.includes('Opening') && summary.includes('Shortened'));
  const small = JSON.parse(stepContext([c, c, c], 'evidence'.repeat(4000), 3000));
  assert(small.evidence.includes('Shortened'));
  assert(small.prior.every((entry: string[]) => entry[1].includes('Issue')));
  assert(summary.includes('Issue'));
  assert(summary.includes('sources omitted'));
  assert(!summary.includes('https://'));
  const output = writerEvidence([c, c, c, c], 8192);
  assert(output.length <= 8192);
  assert.equal(output.match(/Issue/g)?.length, 4);
  assert.equal(writerEvidence([], 4096), '');
  assert.equal(excerpt('short', 100), 'short');
});
