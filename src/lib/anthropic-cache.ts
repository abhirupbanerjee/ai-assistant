import type Anthropic from '@anthropic-ai/sdk';

type Options = {
  /** Exact prefix captured before retrieval, memory and turn-specific instructions. */
  stableSystem?: string;
  /** Only growing conversations and tool loops should write the changing tail. */
  conversation?: boolean;
  mode?: string;
};

/** Apply only to Messages generation, after compatibility policy. Never change replay blocks. */
export function withClaudeCache<T extends Anthropic.MessageCreateParams>(
  request: T, baseURL: string, options: Options = {},
): T {
  const mode = options.mode ?? process.env.ANTHROPIC_PROMPT_CACHE ?? 'auto';
  if ((mode !== 'auto' && mode !== 'prefix') ||
      !/^https:\/\/api\.anthropic\.com\/?$/i.test(baseURL) ||
      !/^(?:anthropic\/)?claude-/.test(request.model)) return request;

  // Leave caller-specified TTLs and breakpoints alone. This helper adds at most
  // three of the API's four markers, all with the default five-minute lifetime.
  const marked = (block: object) => 'cache_control' in block && !!block.cache_control;
  if (request.cache_control || request.tools?.some(marked) ||
      (Array.isArray(request.system) && request.system.some(marked)) ||
      request.messages.some(m => Array.isArray(m.content) && m.content.some(marked))) return request;

  const result = { ...request };
  const cache_control = { type: 'ephemeral' as const };
  if (request.tools?.length) {
    result.tools = request.tools.map((tool, i, tools) =>
      i === tools.length - 1 ? { ...tool, cache_control } : tool);
  }
  const prefix = options.stableSystem;
  if (prefix?.trim() && typeof request.system === 'string' && request.system.startsWith(prefix)) {
    const rest = request.system.slice(prefix.length);
    if (!rest || rest.trim()) {
      result.system = [{ type: 'text', text: prefix, cache_control }];
      if (rest) result.system.push({ type: 'text', text: rest });
    }
  }
  if (mode === 'auto' && options.conversation && request.messages.length) {
    result.cache_control = cache_control;
  }
  return result;
}
