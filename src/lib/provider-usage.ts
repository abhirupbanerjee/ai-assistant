/** Only numeric counters may cross the usage boundary. Null means unreported. */
function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

type Details = { cached_tokens?: number; cache_write_tokens?: number; reasoning_tokens?: number };
type Usage = Record<string, unknown> & {
  input_tokens_details?: Details;
  prompt_tokens_details?: Details;
  output_tokens_details?: Details;
  completion_tokens_details?: Details;
  cache_creation?: { ephemeral_1h_input_tokens?: number; ephemeral_5m_input_tokens?: number };
};

export function providerUsage(raw: unknown, reported = 0) {
  const u = (raw && typeof raw === 'object' ? raw : {}) as Usage;
  const details = u.input_tokens_details ?? u.prompt_tokens_details;
  const cachedInput = count(u.cache_read_input_tokens ?? details?.cached_tokens ??
    u.cachedContentTokenCount ?? u.prompt_cache_hit_tokens);
  const hour = count(u.cache_creation?.ephemeral_1h_input_tokens);
  const short = count(u.cache_creation?.ephemeral_5m_input_tokens);
  const writtenInput = count(u.cache_creation_input_tokens ?? details?.cache_write_tokens) ??
    (hour !== null && short !== null ? hour + short : null);
  const reasoning = count(u.completion_tokens_details?.reasoning_tokens ??
    u.output_tokens_details?.reasoning_tokens ?? u.thoughtsTokenCount);
  let input = count(u.input_tokens ?? u.prompt_tokens ?? u.promptTokens ?? u.promptTokenCount ?? u.prompt_eval_count);
  // Only Anthropic excludes both cache buckets from the base input count.
  if (input !== null && ('cache_read_input_tokens' in u || 'cache_creation_input_tokens' in u || 'cache_creation' in u)) {
    input += (writtenInput ?? 0) + (cachedInput ?? 0);
  }
  const candidates = count(u.candidatesTokenCount);
  const output = candidates === null ? count(u.output_tokens ?? u.completion_tokens ?? u.completionTokens ?? u.eval_count)
    : candidates + (reasoning ?? 0);
  const sum = input !== null && output !== null ? input + output : null;
  const total = count(u.total_tokens ?? u.totalTokens ?? u.totalTokenCount) ?? sum ?? (count(reported) || null);
  return { input, cachedInput, writtenInput, hour, output, reasoning, total, reconciled: sum === null ? null : sum === total };
}

// Standard rates for direct API requests, relative to configured input cost.
// https://platform.claude.com/docs/en/build-with-claude/prompt-caching
// https://developers.openai.com/api/docs/guides/prompt-caching
export function cacheSavingsTokens(model: string, usage: ReturnType<typeof providerUsage>): number | null {
  const { input, cachedInput: read, writtenInput: write, hour } = usage;
  if (!usage.reconciled || input === null || read === null || write === null ||
      read + write > input || (hour ?? 0) > write) return null;
  const id = model.replace(/^(anthropic|openai)\//, '').replace(/-\d{8}$/, '');
  if (/^claude-/.test(id)) {
    const rate = /^claude-(fable|mythos)-5-[12]$/.test(id) ? 0.025
      : /^claude-(opus|sonnet)-5-[56]$/.test(id) ? 0.05 : 0.1;
    // Five minutes is the only TTL we request. A reported one-hour write costs 2x.
    return read * (1 - rate) - write * 0.25 - (hour ?? 0) * 0.75;
  }
  if (/^gpt-(?:6(?:\.|-|$)|5\.[6-9](?:-|$))/.test(id)) {
    const rate = /^gpt-6\.(?:[23]-astra|[12]-sol|1-terra)$/.test(id) ? 0.05 : 0.1;
    return read * (1 - rate) - write * 0.25;
  }
  return null;
}
