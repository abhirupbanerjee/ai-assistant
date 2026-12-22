import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryExtractionOptions } from './memory-extraction-model';

test('legacy and cleared memory settings preserve the existing default without a catalog lookup', async () => {
  for (const selection of [undefined, null]) {
    assert.deepEqual(await memoryExtractionOptions(selection, async () => assert.fail('unexpected lookup')), {});
  }
});

test('a memory override requires an active internal model on every use', async () => {
  const id = 'deepseek-v4-flash';
  const models = [{ id }, { id: 'openai/gpt-4o-mini' }];
  const list = async () => models;
  assert.deepEqual(await memoryExtractionOptions(id, list), { model: id });
  models.shift();
  assert.equal(await memoryExtractionOptions(id, list), null);
  assert.deepEqual(await memoryExtractionOptions('openai/gpt-4o-mini', list), { model: 'openai/gpt-4o-mini' });
});

test('Auto, unsupported and malformed selections cannot become memory routes', async () => {
  for (const id of ['auto', 'unknown/provider', '', ' deepseek-v4-flash', 42, false, {}, []]) {
    assert.equal(await memoryExtractionOptions(id, async () => [{ id: String(id) }]), null);
  }
});
