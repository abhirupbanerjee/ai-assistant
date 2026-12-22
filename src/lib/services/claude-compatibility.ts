import { applyAnthropicRequestPolicy } from '../anthropic-native-state';
import { buildThinkingRequestProfile } from '../llm-thinking';
import { getModelCompatibility } from '../model-compatibility';

export type ClaudeCheck = {
  status: 'passed' | 'rejected' | 'unavailable';
  message: string;
};

export class ClaudeCompatibilityError extends Error {
  constructor(id: string, readonly check: ClaudeCheck) {
    super(`${id}: ${check.message}`);
  }
}

const unavailable = (message: string): ClaudeCheck => ({ status: 'unavailable', message });

// Count tokens validates Messages inputs without generating text or running tools.
// No user prompts, actual tool definitions or chat history enter these requests.
async function checkModel(id: string, key: string, signal: AbortSignal): Promise<ClaudeCheck> {
  const model = id.replace(/^anthropic\//, '');
  if (!/^claude-[a-z0-9][a-z0-9._-]*$/.test(model)) {
    return { status: 'rejected', message: 'Unrecognized native Claude model ID.' };
  }
  const policy = getModelCompatibility(model);
  const cases = [
    { name: 'Chat', mode: 'standard', tools: false },
    { name: 'Tools', mode: 'deep', tools: true },
    ...(policy?.useCatalogLimits ? [
      { name: 'Low effort', mode: 'off', tools: false },
      { name: 'Review', mode: 'deep', tools: false },
    ] as const : []),
  ] as const;
  for (const sample of cases) {
    if (signal.aborted) return unavailable('Check timed out. Retry discovery.');
    const { requestParams } = buildThinkingRequestProfile({
      modelId: model, thinkingCapable: true, toolsEnabled: sample.tools, maxTokens: 16384,
      effort: { mode: sample.mode, stage: sample.name === 'Review' ? 'critic' : 'chat' },
    });
    const body = applyAnthropicRequestPolicy({
      model, messages: [{ role: 'user', content: 'Check compatibility.' }],
      ...requestParams,
      ...(sample.tools ? {
        tools: [{ name: 'check', description: 'Compatibility check', input_schema: { type: 'object', properties: {} } }],
        tool_choice: { type: 'auto' as const },
      } : {}),
    });
    try {
      const response = await fetch('https://api.anthropic.com/v1/messages/count_tokens', {
        method: 'POST', cache: 'no-store', redirect: 'error',
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        // Never echo provider response bodies, headers or raw exceptions to administrators.
        const status = response.status;
        if ([400, 404, 422].includes(status)) {
          return { status: 'rejected', message: `${sample.name} request rejected (HTTP ${status}). Check model access and request settings.` };
        }
        return unavailable(status === 401 || status === 403
          ? 'Check the Anthropic credential and model access.'
          : `Check unavailable (HTTP ${status}). Retry discovery.`);
      }
      const count = (await response.json())?.input_tokens;
      if (!Number.isSafeInteger(count) || count <= 0) return unavailable('Invalid count response. Retry discovery.');
    } catch {
      return unavailable('Could not reach the token counter. Retry discovery.');
    }
  }
  return { status: 'passed', message: 'Chat and tool inputs accepted by Anthropic’s token counter.' };
}

/** Bound parallelism and total latency. A failed check never removes a model from discovery. */
export async function checkClaudeModels(ids: string[], key: string | null): Promise<Map<string, ClaudeCheck>> {
  const results = new Map<string, ClaudeCheck>();
  const queue = Array.from(new Set(ids)).values();
  const signal = AbortSignal.timeout(20000);
  async function worker() {
    for (const id of queue) {
      results.set(id, key ? await checkModel(id, key, signal) : unavailable('Configure an Anthropic API key first.'));
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return results;
}

/** Recheck using the server credential before any writes, even for manual or batch additions. */
export async function requireClaudeCompatibility(
  models: { id: string; providerId: string }[],
  readKey: (provider: string) => Promise<string | null>,
) {
  const ids = models.filter(m => m.providerId === 'anthropic' || /^(?:anthropic\/|claude-)/.test(m.id)).map(m => m.id);
  if (!ids.length) return;
  const results = await checkClaudeModels(ids, await readKey('anthropic'));
  for (const [id, check] of results) {
    if (check.status !== 'passed') throw new ClaudeCompatibilityError(id, check);
  }
}
