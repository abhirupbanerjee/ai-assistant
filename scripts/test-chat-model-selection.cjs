// Run in a separate Node process. Stub database and classifier dependencies only.
const assert = require('node:assert/strict');
const mod = (name) => require.resolve(process.cwd() + '/src/lib/' + name);
// Resolve the real route predicates before supplying the fake catalog.
require(mod('llm-fallback'));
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
override('db/compat/enabled-models', { getActiveModels: async () => rows });
override('db/compat/config', {
  getRoutesSettings: async () => routes,
  getModelScoringWeights: async () => ({ contextFit: 0.2, cost: 0.1, latency: 0.1 }),
});
override('db/compat/model-latency', { getAllModelP50Latencies: async () => ({}) });
override('tool-routing', { resolveToolRouting: async () => ({ matches: [] }) });
override('classifier/prompt-category', { classifyPrompt: async () => ({ dimension: 'reasoning' }) });
override('model-quality', { getModelQualityScores: async () => new Map() });
override('services/model-discovery', { DEPRECATED_MODELS: new Set() });
override('mcp/mcp-tools', { isMcpTool: () => false });
override('tools', { AVAILABLE_TOOLS: {} });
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
  rows.push({...rows[2],id:'gpt-6-sol',maxInputTokens:4096,capabilityScores:{reasoning:1,function_calling:1}});
  const brief={userMessage:'Research a PowerPoint with editable charts',categoryIds:[],estimatedTokens:2500,hasImages:false};
  process.env.PRESENTATION_AUTO_ROUTING='false';
  assert.equal((await selectBestModel(brief)).modelId,'gpt-6-sol');
  process.env.PRESENTATION_AUTO_ROUTING='true';
  assert.equal((await selectBestModel(brief)).modelId,live);
  rows.pop();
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
