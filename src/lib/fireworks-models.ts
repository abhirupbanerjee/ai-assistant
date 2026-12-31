// Standard serverless USD per million tokens, checked 2026-12-31.
// Each source is https://fireworks.ai/models/fireworks/<model>. Other hosts,
// regional deployments and Flex/Priority routers have different rates.
const standardRates = {
  'kimi-k3p2-flash': [0.30, 0.006, 1.20],
  'glm-5p4': [1.40, 0.26, 4.40],
  'glm-5p3': [1.40, 0.26, 4.40],
  'glm-5p3-flash': [0.15, 0.03, 0.50],
  'minimax-m4': [0.80, 0.05, 3.10],
} as const;

export function fireworksRates(model: string) {
  const id = /^(?:fireworks|accounts\/fireworks\/models)\/([^/]+)$/.exec(model)?.[1];
  if (!id || !Object.hasOwn(standardRates, id)) return;
  const [inputCostPer1M, cachedInputCostPer1M, outputCostPer1M] = standardRates[id as keyof typeof standardRates];
  return { inputCostPer1M, cachedInputCostPer1M, outputCostPer1M };
}

// Conservative app output budget. Parallel calls are left off until verified.
export function fireworksDefaults(id: string) {
  if (id !== 'fireworks/kimi-k3p2-flash' && id !== 'fireworks/glm-5p4') return;
  return {
    ...fireworksRates(id)!,
    toolCapable: true, visionCapable: true, thinkingCapable: true,
    forcedToolCapable: true, parallelToolCapable: false,
    maxInputTokens: id === 'fireworks/glm-5p4' ? 1_048_576 : 1_000_000,
    maxOutputTokens: 32_768,
  };
}
