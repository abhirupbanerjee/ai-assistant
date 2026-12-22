// Run in a separate Node process. Stub database and classifier dependencies only.
const assert = require('node:assert/strict');
const mod = (name) => require.resolve(process.cwd() + '/src/lib/' + name);
const routes = { route2Enabled: true, route3Enabled: false, route5Enabled: false };
const live = 'gpt-6.3-astra';
const rows = [
  { id: 'ollama-local', isDefault: true },
  { id: 'ollama-cloud/other', isDefault: true },
  {
    id: live,
    isDefault: false,
    toolCapable: true,
    maxInputTokens: 128000,
    capabilityScores: { reasoning: 0.9 },
  },
];
function override(name, stub) {
  const file = mod(name);
  require.cache[file] = { filename: file, id: file, loaded: true, exports: stub };
}
override('provider-credential', {
  resolveProviderCredentialForRequest: async () => ({ available: true, credentialId: 'test', credentialVersion: 1 }),
});
override('db/compat/enabled-models', { getActiveModels: async () => rows });
override('db/compat/config', {
  getRoutesSettings: async () => routes,
  getAutoToolModelMap: async () => ({ pptx_gen: live }),
  getModelScoringWeights: async () => ({ contextFit: 0.2, cost: 0.1, latency: 0.1 }),
});
override('db/compat/model-latency', { getAllModelP50Latencies: async () => ({}) });
override('tool-routing', {
  resolveToolRouting: async (text) => ({
    matches: text.includes('PowerPoint') ? [{ toolName: 'pptx_gen', forceMode: 'required' }] : [],
  }),
});
override('classifier/prompt-category', { classifyPrompt: async () => ({ dimension: 'reasoning' }) });
override('model-quality', { getModelQualityScores: async () => new Map() });
override('services/model-discovery', { DEPRECATED_MODELS: new Set() });
override('mcp/mcp-tools', { isMcpTool: () => false });
override('tools', { AVAILABLE_TOOLS: {} });
delete require.cache[mod('llm-fallback')];
delete require.cache[mod('chat-models')];
delete require.cache[mod('auto-model-selector')];
const { selectBestModel, isAutoSentinel } = require(mod('auto-model-selector'));
const { getChatModels, threadSelection } = require(mod('chat-models'));
(async () => {
  for (const userMessage of ['Review the workbook', 'Compare Q3 KPIs']) {
    const models = await getChatModels();
    assert.deepEqual(
      models.map((m) => m.id),
      [live],
    );
    const choice = threadSelection(null, models);
    assert.ok(isAutoSentinel(choice.effectiveModel));
    const pick = await selectBestModel({
      userMessage,
      categoryIds: [],
      estimatedTokens: 2500,
      hasImages: false,
    });
    assert.equal(pick.modelId, live);
    console.log(choice.effectiveModel, pick.modelId, pick.reason);
  }
  rows.push({
    ...rows[2],
    id: 'gpt-6-sol',
    maxInputTokens: 4096,
    capabilityScores: { reasoning: 1, function_calling: 1 },
  });
  const brief = {
    userMessage: 'Research a PowerPoint with editable charts',
    categoryIds: [],
    estimatedTokens: 2500,
    hasImages: false,
  };
  assert.equal((await selectBestModel(brief)).modelId, live);
  const candidate = (id, maxInputTokens, strength, extra = {}) => ({
    ...rows[2],
    id,
    maxInputTokens,
    capabilityScores: { reasoning: strength, function_calling: strength },
    ...extra,
  });
  rows.push(
    candidate('model-a', 1048576, 0.8, { visionCapable: true }),
    candidate('model-b', 1000000, 0.95, { inputCostPer1M: 100 }),
    candidate('model-c', 2000000, 1, { toolCapable: false }),
  );
  for (const userMessage of [
    brief.userMessage,
    'Build an Excel file',
    'Prepare spreadsheets',
    'Research transit',
    'Create a deck',
    'Build presentations',
  ]) {
    assert.equal((await selectBestModel({ ...brief, userMessage })).modelId, 'model-b');
  }
  assert.equal((await selectBestModel({ ...brief, hasImages: true })).modelId, 'model-a');
  rows[4].maxInputTokens = 600000;
  rows[5].maxInputTokens = 500000;
  assert.equal((await selectBestModel(brief)).modelId, 'model-a');
  rows[4].toolCapable = false;
  assert.equal((await selectBestModel(brief)).modelId, 'model-b');
  rows.splice(3);
  routes.route2Enabled = false;
  assert.equal(threadSelection(null, await getChatModels()).effectiveModelValid, false);
  await assert.rejects(
    selectBestModel({ userMessage: 'Lookup', categoryIds: [], hasImages: false }),
    /No models/,
  );
  console.log('Route filtering, actual automatic scoring and no-route guard passed');
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
