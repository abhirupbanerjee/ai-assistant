import test from 'node:test';
import assert from 'node:assert/strict';
import { strictSourceModelError } from './source-model-policy';
import { supportsInternalCompletionModel } from '../llm-client';

test('strict UI requires a server-advertised supported named model, never Auto', () => {
  for (const model of [undefined, null, '', 'auto', 'unrecognized-provider/model']) {
    const compatible = !!model && supportsInternalCompletionModel(model);
    assert.match(strictSourceModelError(true, model, compatible)!, /Choose a supported model/);
  }
  assert.match(strictSourceModelError(true, 'auto', true)!, /Auto model selection is not supported/);
  assert.match(strictSourceModelError(true, 'openai/gpt-4o-mini', false)!, /supported named model/);
  assert.equal(strictSourceModelError(true, 'openai/gpt-4o-mini', supportsInternalCompletionModel('openai/gpt-4o-mini')), null);
});

test('ordinary Auto source mode is unaffected by strict-model restrictions', () => {
  assert.equal(strictSourceModelError(false, 'auto', false), null);
  assert.equal(strictSourceModelError(false, undefined, false), null);
});
