import { providerUsage } from '../provider-usage';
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

export function usageCounts(usage: unknown) {
  const { input, cachedInput, writtenInput, output, total } = providerUsage(usage);
  return { input, cachedInput, ...(writtenInput === null ? {} : { writtenInput }), output, total };
}

export function recordProjectUsage(usage?: unknown) {
  const trace = projectTrace();
  if (trace && usage) console.info('[Projects] provider usage', { trace, ...usageCounts(usage) });
}
