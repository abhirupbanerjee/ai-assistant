import { randomUUID } from 'node:crypto';
import { getRequestContext, type RequestContext } from '../request-context';

const traces = new WeakMap<RequestContext, string>();

// Correlate loop iterations without logging user, thread, file or message IDs.
export function projectTrace() {
  if (process.env.PROJECT_SEARCH_METRICS !== 'true') return;
  const ctx = getRequestContext();
  if (!ctx.projectEvidence?.project) return;
  let trace = traces.get(ctx);
  if (!trace) {
    trace = randomUUID();
    traces.set(ctx, trace);
  }
  return trace;
}

type Usage = {
  input_tokens?: number;
  input_tokens_details?: { cached_tokens?: number };
  output_tokens?: number;
  prompt_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  completion_tokens?: number;
  total_tokens?: number;
};

export function usageCounts(usage: Usage) {
  return {
    input: usage.input_tokens ?? usage.prompt_tokens ?? null,
    cachedInput:
      usage.input_tokens_details?.cached_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? null,
    output: usage.output_tokens ?? usage.completion_tokens ?? null,
    total: usage.total_tokens ?? null,
  };
}

export function recordProjectUsage(usage?: Usage | null) {
  const trace = projectTrace();
  if (trace && usage) console.info('[Projects] provider usage', { trace, ...usageCounts(usage) });
}
