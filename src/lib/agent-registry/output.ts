// Shared by the registry editor and server. The step budget includes input and every tool round.
export const DEFAULT_OUTPUT = 4096;
export const PROPOSAL_OUTPUT = 16384;
export const MAX_OUTPUT = 250000;
export const proposalMembers = [
  'tpl-business-analyst',
  'tpl-researcher',
  'tpl-solution-architect',
  'tpl-fact-checker',
];

export function outputCeiling(step: number, configured?: number | null, override?: number | null) {
  const cap = override && Number.isSafeInteger(override) && override > 0 ? override : Infinity;
  return Math.min(configured ?? DEFAULT_OUTPUT, Math.floor(step / 2), cap);
}

export type SpecialistMeter = {
  runId: string;
  step: number;
  user: number;
  tools: string[];
  limit: number;
  used: number;
  calls: number;
  requested: number;
  usedBeforeCall?: number;
  compactContext?: (chars: number) => string;
  effective?: number;
  finish?: string;
  error?: Failure;
};

export function reserveOutput(meter: SpecialistMeter, ceiling: number, input: number) {
  const available = Math.min(ceiling, meter.limit - meter.used - input);
  if (meter.calls >= 6 || available < 1) {
    meter.error = meter.calls >= 6 ? 'call_limit' : 'step_budget';
    throw Object.assign(new Error(failures[meter.error]), { code: meter.error, recoverable: false });
  }
  meter.usedBeforeCall = meter.used;
  meter.calls++;
  meter.finish = undefined;
  meter.effective = available;
  return available;
}

export const failures = {
  output_limit: 'The model reached its output limit.',
  step_budget: 'The step has insufficient tokens for another request.',
  call_limit: 'The step reached its six-call limit.',
  input_limit: 'The input exceeds the model context limit.',
  invalid_response: 'The specialist returned an incomplete or invalid result.',
  timeout: 'The provider timed out.',
  provider_error: 'The model call failed.',
  stopped: 'The specialist requested review or another step.',
  access_changed: 'The selection or access changed during the run.',
};
export type Failure = keyof typeof failures;

// Persist only known provider codes, never arbitrary messages or response bodies.
const codes = new Set([
  'length',
  'max_tokens',
  'max_output_tokens',
  'output_limit',
  'timeout',
  'etimedout',
  'invalid_tool_call',
  'invalid_tool_stream',
  'invalid_response',
  'incomplete_output',
  'content_filter',
  'interrupted',
  'step_budget',
  'call_limit',
  'request_budget_exceeded',
  'rate_limit',
  'rate_limit_exceeded',
  'quota_exceeded',
  'model_unavailable',
  'api_error',
  'server_error',
  'refusal',
  'stop',
  'end_turn',
  'tool_calls',
  'completed',
]);
export function finishCode(value: unknown) {
  if (typeof value !== 'string') return;
  const code = value.toLowerCase();
  return codes.has(code) ? code : undefined;
}

export function diagnose(meter: SpecialistMeter, error: unknown) {
  if (meter.error) return meter.error;
  const pending = [error];
  let timeout = false;
  for (let i = 0; i < 12 && pending.length; i++) {
    const e = pending.shift() as Record<string, unknown> | undefined;
    if (!e || typeof e !== 'object') continue;
    pending.push(e.cause, e.error);
    timeout ||= typeof e.message === 'string' && /timed? ?out/i.test(e.message);
    const code = finishCode(e.finishReason) ?? finishCode(e.code) ?? finishCode(e.reason);
    if (!code) continue;
    meter.finish = code;
    if (['length', 'max_tokens', 'max_output_tokens', 'output_limit'].includes(code))
      return (meter.error = 'output_limit');
    if (code === 'request_budget_exceeded') return (meter.error = 'input_limit');
    if (code === 'step_budget' || code === 'call_limit') return (meter.error = code);
    if (/^invalid_|^incomplete_output$/.test(code)) return (meter.error = 'invalid_response');
    timeout ||= code === 'timeout' || code === 'etimedout';
  }
  return (meter.error = timeout ? 'timeout' : 'provider_error');
}
