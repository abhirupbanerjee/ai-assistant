import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AgentAdminError, agentMutationError, assertAgentReferences, effectiveAgentModel,
  filterAgentModels, parseAgentInput,
} from './admin-validation';

const create = { id: 'my-agent', name: 'My agent', roleFamily: 'executor' };
const existing = { modelId: 'legacy-model', categoryId: 3 };

test('create accepts the minimal form and trims the name', () => {
  assert.deepEqual(parseAgentInput({ ...create, name: ' My agent ' }, 'create'), create);
});

test('create preserves explicit null bindings and false/empty values', () => {
  const input = { ...create, categoryId: null, modelId: null, enabled: false, systemPrompt: '', toolAllowlist: [], config: {} };
  assert.deepEqual(parseAgentInput(input, 'create'), input);
});

test('agent ids retain the OpenAI tool-name charset and length constraints', () => {
  for (const id of ['', 'white space', 'bad.id', 'a'.repeat(58), 1, null]) {
    assert.throws(() => parseAgentInput({ ...create, id }, 'create'), AgentAdminError);
  }
  assert.equal(parseAgentInput({ ...create, id: 'a'.repeat(57) }, 'create').id.length, 57);
});

test('malformed top-level payloads are rejected', () => {
  for (const value of [null, [], 'agent', 12, true]) {
    assert.throws(() => parseAgentInput(value, 'create'), AgentAdminError);
    assert.throws(() => parseAgentInput(value, 'update'), AgentAdminError);
  }
});

test('invalid field types are rejected before reaching PostgreSQL or tool iteration', () => {
  const invalid = [
    { name: '' }, { name: '  ' }, { name: 1 }, { roleFamily: 'unknown' }, { roleFamily: null },
    { categoryId: '3' }, { categoryId: 0 }, { categoryId: -1 }, { categoryId: 1.2 },
    { modelId: '' }, { modelId: 1 }, { enabled: 1 }, { enabled: null },
    { systemPrompt: null }, { toolAllowlist: 'kb_search' }, { toolAllowlist: [1] },
    { toolAllowlist: [''] }, { config: [] }, { config: null },
  ];
  for (const patch of invalid) {
    assert.throws(() => parseAgentInput({ ...create, ...patch }, 'create'), AgentAdminError);
    assert.throws(() => parseAgentInput(patch, 'update'), AgentAdminError);
  }
});

test('partial updates preserve omissions, ignore immutable/unknown fields, and reject empty patches', () => {
  assert.deepEqual(parseAgentInput({ enabled: false, id: 'changed', unexpected: true }, 'update'), { enabled: false });
  for (const patch of [{}, { id: 'changed' }, { unexpected: true }]) {
    assert.throws(() => parseAgentInput(patch, 'update'), /editable agent field/);
  }
});

test('model options exclude catalog-only, disabled, and disabled-provider models', () => {
  const models = [
    { id: 'active', enabled: true, providerEnabled: true },
    { id: 'catalog-only', enabled: true, providerEnabled: true },
    { id: 'disabled', enabled: false, providerEnabled: true },
    { id: 'provider-disabled', enabled: true, providerEnabled: false },
    { id: 'legacy-provider-unspecified', enabled: true },
  ];
  const legacyIds = new Set(['active', 'disabled', 'provider-disabled', 'legacy-provider-unspecified']);
  assert.deepEqual(filterAgentModels(models, legacyIds).map(m => m.id), ['active', 'legacy-provider-unspecified']);
  assert.equal(models.length, 5);
});

test('new valid model and category references are accepted', async () => {
  const checked: unknown[] = [];
  await assertAgentReferences({ categoryId: 4, modelId: 'active' }, undefined, {
    categoryExists: async id => { checked.push(id); return true; },
    modelIsSelectable: async id => { checked.push(id); return true; },
  });
  assert.deepEqual(checked, [4, 'active']);
});

test('catalog-only or otherwise unavailable model bindings produce a validation error', async () => {
  await assert.rejects(assertAgentReferences({ modelId: 'catalog-only' }, undefined, {
    categoryExists: async () => true,
    modelIsSelectable: async () => false,
  }), /Selected model is not available/);
});

test('deleted categories produce a validation error', async () => {
  await assert.rejects(assertAgentReferences({ categoryId: 99 }, undefined, {
    categoryExists: async () => false,
    modelIsSelectable: async () => true,
  }), /category no longer exists/);
});

test('unchanged disabled bindings survive unrelated edits without selectable-model checks', async () => {
  const never = async (): Promise<boolean> => { assert.fail('unchanged bindings should not be checked'); };
  await assertAgentReferences({ ...existing, name: 'Renamed' }, existing, { categoryExists: never, modelIsSelectable: never });
  await assertAgentReferences({ name: 'Renamed' }, existing, { categoryExists: never, modelIsSelectable: never });
});

test('cleared bindings do not trigger reference lookups', async () => {
  const never = async (): Promise<boolean> => { assert.fail('null bindings should not be looked up'); };
  await assertAgentReferences({ modelId: null, categoryId: null }, existing, { categoryExists: never, modelIsSelectable: never });
});

test('changing an existing binding still validates the newly selected model', async () => {
  await assert.rejects(assertAgentReferences({ modelId: 'unavailable' }, existing, {
    categoryExists: async () => true,
    modelIsSelectable: async () => false,
  }), AgentAdminError);
});

test('capability warnings use null when a model is explicitly cleared, not the previous binding', () => {
  assert.equal(effectiveAgentModel({ modelId: null }, existing), null);
  assert.equal(effectiveAgentModel({}, existing), 'legacy-model');
  assert.equal(effectiveAgentModel({ modelId: 'replacement' }, existing), 'replacement');
});

test('duplicate-id database races return a 409 conflict', () => {
  const result = agentMutationError({ code: '23505', constraint: 'agent_pkey' }, 'Failed');
  assert.equal(result.status, 409);
  assert.equal(result.code, 'DUPLICATE_ERROR');
  assert.match(result.error, /ID already exists/);
});

test('model and category foreign-key races return actionable validation errors', () => {
  for (const constraint of ['agent_model_id_fkey', 'agent_category_id_fkey']) {
    const result = agentMutationError({ code: '23503', constraint }, 'Failed');
    assert.equal(result.status, 400);
    assert.equal(result.code, 'VALIDATION_ERROR');
    assert.match(result.error, /Refresh/);
  }
});

test('invalid JSON and application validation failures return 400', () => {
  assert.equal(agentMutationError(new SyntaxError('Unexpected token'), 'Failed').status, 400);
  assert.deepEqual(agentMutationError(new AgentAdminError('Choose a model'), 'Failed'), {
    status: 400, error: 'Choose a model', code: 'VALIDATION_ERROR',
  });
});

test('unexpected errors are not mislabeled as validation failures or exposed to clients', () => {
  for (const error of [new Error('secret SQL details'), null, { code: '23503', constraint: 'other_fk' }]) {
    assert.deepEqual(agentMutationError(error, 'Failed to save agent'), {
      status: 500, error: 'Failed to save agent', code: 'SERVICE_ERROR',
    });
  }
});
