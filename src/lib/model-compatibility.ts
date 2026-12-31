/** Explicit compatibility overrides; unknown models retain their caller's legacy behavior. */
export type ModelReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ModelCompatibility {
  /** Omit temperature, top_p, and other sampling controls rather than forcing defaults. */
  readonly omitSampling: boolean;
  readonly alwaysThinking: boolean;
  readonly defaultEffort: ModelReasoningEffort;
  readonly allowedEfforts: readonly ModelReasoningEffort[];
  readonly reasoningMode: 'effort' | 'adaptive';
  /** Endpoint required for tool turns, independently of the selected reasoning effort. */
  readonly toolEndpoint: 'responses' | 'messages';
  readonly supportsPrefill: boolean;
  /** False means only auto/none, not required/any or a named tool. */
  readonly supportsForcedToolChoice: boolean;
  /** Inferred Claude profiles use catalog limits, with conservative defaults only if absent. */
  readonly useCatalogLimits?: boolean;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
}

/** Keep the same normalization as the legacy thinking helpers, including local model tags. */
export function normalizeModelId(modelId: string): string {
  let id = modelId.toLowerCase().trim();
  id = id.replace(/^(ollama-cloud\/|ollama[-/]|openai\/|anthropic\/|deepseek\/|moonshot\/|mistral\/|gemini\/|google\/)/, '');
  const lastSlash = id.lastIndexOf('/');
  if (lastSlash !== -1) id = id.slice(lastSlash + 1);
  return id.replace(/:.*$/, '');
}

// Direct Mistral API IDs and the two versioned aliases. Other gateways
// may expose different sampling and effort controls.
export function isMistral5(modelId: string): boolean {
  return /^(?:mistral\/)?mistral-5(?:-0)?-(?:flash|nano)$/.test(modelId);
}

const GPT6: ModelCompatibility = Object.freeze({
  omitSampling: true,
  alwaysThinking: false,
  defaultEffort: 'medium',
  allowedEfforts: Object.freeze(['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const),
  reasoningMode: 'effort',
  toolEndpoint: 'responses',
  supportsPrefill: false,
  supportsForcedToolChoice: true,
  contextWindow: 1_050_000,
  maxOutputTokens: 128_000,
});

const CLAUDE: ModelCompatibility = Object.freeze({
  omitSampling: true,
  alwaysThinking: true,
  defaultEffort: 'high',
  allowedEfforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max'] as const),
  reasoningMode: 'adaptive',
  toolEndpoint: 'messages',
  supportsPrefill: false,
  supportsForcedToolChoice: false,
  contextWindow: 1_000_000,
  maxOutputTokens: 128_000,
});

const CLAUDE_MEDIUM: ModelCompatibility = Object.freeze({
  ...CLAUDE,
  defaultEffort: 'medium',
});

const MODEL_COMPATIBILITY: Readonly<Record<string, ModelCompatibility>> = Object.freeze({
  'gpt-6-astra': Object.freeze({
    ...GPT6,
    alwaysThinking: true,
    allowedEfforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max'] as const),
  }),
  'gpt-6-sol': GPT6,
  // This point release rejects "none" even though the base Sol model allows it.
  // Keep the override exact: do not infer the contract of other Sol releases.
  'gpt-6.1-sol': Object.freeze({
    ...GPT6,
    alwaysThinking: true,
    allowedEfforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max'] as const),
  }),
  'gpt-6.2-sol': Object.freeze({
    ...GPT6, alwaysThinking: true,
    allowedEfforts: Object.freeze(['low','medium','high','xhigh','max'] as const),
  }),
  'gpt-6.1-terra': GPT6,
  'claude-fable-5-2': CLAUDE,
  'claude-mythos-5-2': CLAUDE,
  'claude-mythos-5-1': CLAUDE,
  'gpt-6-luna': GPT6,
  'claude-fable-5-1': CLAUDE,
  'claude-opus-5-5': CLAUDE_MEDIUM,
  'claude-opus-5-6': CLAUDE_MEDIUM,
  'claude-sonnet-5-6': CLAUDE_MEDIUM,
});

/**
 * Strict GPT-6 generation-family resolver, future-proofing point releases:
 * exactly `gpt-6` or `gpt-6.<digits>` followed by `-astra` (mandatory thinking) or
 * `-sol` / `-luna`. Deliberately narrower than family-prefix matching — lookalikes
 * (`gpt-6-sol-pro`, `gpt-6-astra-mini`, `gpt-6-sol-2026-09-01`, `gpt-5.6-sol`, bare
 * `gpt-6`) remain unresolved so exact-ID semantics elsewhere are preserved.
 */
const GPT6_FAMILY_RE = /^gpt-6(?:\.\d+)?-(?:astra|sol|luna)$/;

/** True for GPT-6 generation tier IDs, including future point releases. */
export function isGpt6GenerationModel(model: string): boolean {
  return GPT6_FAMILY_RE.test(normalizeModelId(model));
}

function resolveGpt6FamilyCompatibility(id: string): ModelCompatibility | undefined {
  if (!GPT6_FAMILY_RE.test(id)) return undefined;
  return id.endsWith('-astra')
    ? MODEL_COMPATIBILITY['gpt-6-astra']
    : GPT6;
}

// A model ID can predict request syntax, never measured token limits or vision support.
// Keep pre-5.6 optional-thinking releases on their existing paths. Exact overrides win.
function inferredClaude(base: ModelCompatibility): ModelCompatibility {
  return Object.freeze({ ...base, useCatalogLimits: true, contextWindow: 200_000, maxOutputTokens: 8192 });
}
const CLAUDE_FAMILY = Object.freeze({
  opus: inferredClaude(CLAUDE_MEDIUM),
  sonnet: inferredClaude(CLAUDE_MEDIUM),
  haiku: inferredClaude(CLAUDE_MEDIUM),
  fable: inferredClaude(CLAUDE),
  mythos: inferredClaude(CLAUDE),
});

function resolveClaudeFamily(id: string): ModelCompatibility | undefined {
  const match = /^claude-(opus|sonnet|haiku|fable|mythos)-([5-9]|[1-9]\d+)(?:-(0|[1-9]\d{0,2}))?(?:-\d{8})?$/.exec(id);
  if (!match) return;
  const family = match[1] as keyof typeof CLAUDE_FAMILY;
  if (match[2] === '5') {
    const minor = Number(match[3] ?? 0);
    if (family === 'fable' || family === 'mythos') {
      if (!minor) return;
    } else if (minor < 6 && !(family === 'opus' && minor === 5)) return;
  }
  return CLAUDE_FAMILY[family];
}

/** Explicit exceptions take precedence over versioned family request defaults. */
export function getModelCompatibility(model: string): ModelCompatibility | undefined {
  const id = normalizeModelId(model);
  if (Object.hasOwn(MODEL_COMPATIBILITY, id)) return MODEL_COMPATIBILITY[id];
  // Do not apply native request assumptions to a different provider's Claude alias.
  if (/^(?:anthropic\/)?claude-/i.test(model.trim())) return resolveClaudeFamily(id);
  return resolveGpt6FamilyCompatibility(id);
}
