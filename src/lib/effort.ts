import { getModelCompatibility, isMistral5, normalizeModelId } from './model-compatibility';

export const effortModes = ['auto', 'quick', 'standard', 'deep', 'off'] as const;
export type EffortMode = (typeof effortModes)[number];
export type EffortStage = 'chat' | 'plan' | 'draft' | 'critic' | 'utility';
export type EffortRequest = { mode: EffortMode; stage?: EffortStage; task?: string };

export function readEffort(mode: unknown, legacy?: unknown): EffortMode {
  return effortModes.includes(mode as EffortMode)
    ? (mode as EffortMode)
    : legacy === false
      ? 'off'
      : legacy === true
        ? 'standard'
        : 'auto';
}

export function selectEffort({ mode, stage = 'chat', task = '' }: EffortRequest) {
  if (mode !== 'auto') return mode;
  if (stage === 'plan' || stage === 'critic') return 'deep';
  if (stage === 'utility') return 'quick';
  if (stage === 'draft') return 'standard';
  if (
    /\b(presentation|powerpoint|slides?|deck|pptx|storyboard|audit|reconcile|architect(?:ure)?|investigate|strategy|scenario|debug|multi-step|comprehensive)\b/i.test(
      task,
    ) ||
    task.length > 2500
  )
    return 'deep';
  if (
    task.length < 180 &&
    /^(?:hi|hello|thanks|translate|rephrase|fix (?:a )?typo|what time|spell|define)\b/i.test(task.trim())
  )
    return 'quick';
  return 'standard';
}

// Every encoder describes a *wire protocol*. A gateway can host a model with
// the same name as a direct provider but a different reasoning contract.
type Protocol = 'effort' | 'adaptive' | 'budget' | 'deepseek' | 'kimi' | 'level' | 'geminiBudget' | 'think';
type Value = string | boolean | number;
interface Control {
  protocol: Protocol;
  levels: readonly Value[];
  optional?: boolean;
}
const normal = ['low', 'medium', 'high'];
const sparse = ['low', 'high', 'max'];
function control(protocol: Protocol, levels: readonly Value[], optional = false): Control {
  return { protocol, levels, optional };
}

export function effortControl(model: string): Control | undefined {
  const id = normalizeModelId(model);
  if (/^(?:accounts\/)?fireworks\//i.test(model)) {
    if (
      /^(gpt-oss-(20|120)b|glm-5p[13](-flash)?|glm-5p4|kimi-k3p2-flash|qwen3p7-plus|kimi-k2p[56]|deepseek-v4-(pro|flash)|nemotron-3-ultra-nvfp4)$/.test(
        id,
      )
    )
      return control('effort', normal);
    return;
  }
  const cloud = model.startsWith('ollama-cloud/') || model.endsWith('-cloud') || model.includes(':cloud');
  if (cloud || /^ollama[/-]/i.test(model)) {
    if (/^gpt-oss(?:-|$)/.test(id)) return control(cloud ? 'think' : 'effort', normal);
    if (/^(qwen3|deepseek-r1|qwq)/.test(id))
      return cloud ? control('think', [false, true], true) : control('effort', normal, true);
    return;
  }
  if (/^mistral\/zai-glm-5-3(-flash)?$/.test(model)) return control('effort', sparse);
  if (isMistral5(model)) return control('effort', sparse);
  if (/^mistral-(small-2603|medium-3[.-]5)$/.test(id)) return control('effort', ['none', 'high'], true);
  if (/^mistral-large-4[.-]0$/.test(id)) return control('effort', normal);
  if (/^deepseek-(?:flash|v4-(?:pro|flash))$/.test(id)) return control('deepseek', sparse, true);
  if (/^kimi-k3(?:[.p]1-pro)?$/.test(id)) return control('effort', sparse);
  if (/^kimi-k2[.p][56]$/.test(id)) return control('kimi', [false, true], true);
  if (/^gemini-2\.5-(pro|flash(?:-lite)?)$/.test(id))
    return control('geminiBudget', [512, 2048, 8192], !id.endsWith('pro'));
  if (id === 'gemini-3-pro-preview') return control('level', ['low', 'high']);
  if (/^gemini-(?:3\.1-pro-preview|3\.[78]-flash|4-(argon|carbon))$/.test(id))
    return control('level', normal);
  if (/^gemini-3(?:\.[156])?-flash(?:-lite)?(?:-preview)?$/.test(id))
    return control('level', ['minimal', ...normal]);
  const known = getModelCompatibility(model);
  if (known)
    return control(
      known.reasoningMode === 'adaptive' ? 'adaptive' : 'effort',
      known.allowedEfforts,
      !known.alwaysThinking,
    );
  if (/^claude-(?:sonnet|opus)-4-6$/.test(id)) return control('adaptive', [...normal, 'max'], true);
  if (/^claude-(?:opus-4-[78]|(?:opus|haiku|sonnet)-5(?:-5)?|(?:mythos|fable)-5(?:-[12])?)$/.test(id))
    return control('adaptive', [...normal, 'xhigh', 'max'], !/^claude-(?:mythos|fable)/.test(id));
  if (/^claude-(?:(?:sonnet|opus)-4(?:-[15])?|haiku-4-5)(?:-\d{8})?$/.test(id))
    return control('budget', [1024, 2048, 4096], true);
  if (/^gpt-5(?:-mini|-nano)?$/.test(id)) return control('effort', ['minimal', ...normal]);
  if (/^gpt-5\.[1-6](?:-mini|-nano|-sol|-terra|-luna)?$/.test(id))
    return control(
      'effort',
      [
        'none',
        ...normal,
        ...(id.startsWith('gpt-5.1') ? [] : ['xhigh']),
        ...(/^gpt-5\.6(?:-sol)?$/.test(id) ? ['max'] : []),
      ],
      true,
    );
  if (/^(o3(?:-mini)?|o4-mini|o1)$/.test(id)) return control('effort', normal);
}

export function resolveEffort(model: string, request: EffortRequest, maxTokens = 4096) {
  const spec = effortControl(model);
  const tier = selectEffort(request);
  const params: Record<string, unknown> = {};
  if (!spec) return { tier, value: 'provider default', enabled: false, params, supported: false };
  const { levels, protocol } = spec;
  const off = tier === 'off' && spec.optional;
  const quick = tier === 'quick' || tier === 'off';
  const choice = (v: Value) => levels.includes(v);
  let value: Value = off
    ? 'none'
    : quick
      ? choice('minimal')
        ? 'minimal'
        : choice('low')
          ? 'low'
          : levels[0]
      : tier === 'standard' && choice('medium')
        ? 'medium'
        : choice('high')
          ? 'high'
          : levels[tier === 'standard' ? Math.floor(levels.length / 2) : levels.length - 1];
  // Mistral 5 exposes exactly low/high/max for Quick/Standard/Deep.
  if (tier === 'deep' && isMistral5(model)) value = 'max';
  // Escalate only a difficult review with sufficient output allowance.
  if (tier === 'deep' && request.stage === 'critic' && maxTokens >= 16000)
    value = choice('xhigh') ? 'xhigh' : choice('max') ? 'max' : value;
  if (protocol === 'budget' && maxTokens < 2048) value = 'none';
  if (protocol === 'budget' && typeof value === 'number') value = Math.min(value, maxTokens - 1024);
  const enabled = value !== 'none' && value !== false;
  switch (protocol) {
    case 'deepseek':
      params.thinking = { type: enabled ? 'enabled' : 'disabled' };
      if (enabled) params.reasoning_effort = value;
      break;
    case 'effort':
      params.reasoning_effort = value;
      break;
    case 'adaptive':
      params.thinking = enabled ? { type: 'adaptive', display: 'summarized' } : { type: 'disabled' };
      if (enabled) params.output_config = { effort: value };
      break;
    case 'budget':
      if (enabled) params.thinking = { type: 'enabled', budget_tokens: value };
      break;
    case 'kimi':
      params.thinking = enabled
        ? { type: 'enabled', ...(/2[.p]6$/.test(model) && { keep: 'all' }) }
        : { type: 'disabled' };
      break;
    case 'think':
      params.think = enabled ? value : false;
      break;
    case 'level':
      params.thinkingConfig = { thinkingLevel: String(value).toUpperCase() };
      break;
    case 'geminiBudget':
      params.thinkingConfig = { thinkingBudget: enabled ? value : 0 };
      break;
  }
  return { tier, value, enabled, params, supported: true };
}
