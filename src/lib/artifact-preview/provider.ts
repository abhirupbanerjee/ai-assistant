import { setTimeout as sleep } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { waitForSlot } from './queue';
import { CONVERT_MS, OUTPUT_LIMIT, SUBMIT_GRACE_MS, PreviewError, providerUrl } from './policy';

export function assertSubmissionLease(leaseUntil: number, now = Date.now()) {
  if (!Number.isFinite(leaseUntil) || leaseUntil - now < CONVERT_MS + SUBMIT_GRACE_MS) throw new PreviewError('PREVIEW_RETRY', 409);
}

export async function boundedBody(response: Response, limit: number, signal?: AbortSignal) {
  if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); throw new PreviewError('OUTPUT_TOO_LARGE', 413); }
  const reader = response.body?.getReader();
  if (!reader) throw new PreviewError('CONVERSION_FAILED', 502);
  const chunks: Buffer[] = []; let size = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new PreviewError('OUTPUT_TOO_LARGE', 413);
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, size);
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}
export async function convert(bytes: Buffer, format: string, signal: AbortSignal, fetcher: typeof fetch = fetch, leaseUntil?: number,
  hooks?: { settled?: (value: boolean) => void; receipt?: RenderReceipt; reauthorize?: () => Promise<number> }) {
  const url = providerUrl();
  const form = new FormData();
  form.set('files', new Blob([new Uint8Array(bytes)]), `source.${format}`);
  form.set('skipHyperlinks', 'true');
  form.set('exportFormFields', 'false');
  form.set('exportBookmarks', 'false');
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(CONVERT_MS)]);
  try {
    for (let attempt = 0; ; attempt++) {
      deadline.throwIfAborted();
      if (attempt && hooks?.reauthorize) leaseUntil = await hooks.reauthorize();
      deadline.throwIfAborted();
      if (leaseUntil !== undefined) assertSubmissionLease(leaseUntil);
      hooks?.settled?.(false);
      if (hooks?.receipt) hooks.receipt.submissions++;
      const response = await fetcher(url, { method: 'POST', body: form, signal: deadline, redirect: 'error' });
      // A definitive refusal is safe to retry. A transport error after sending
      // the body is ambiguous and must keep the lease until provider expiry.
      // A gateway timeout is ambiguous: the backend may still be converting.
      if (response.status !== 502 && response.status !== 504) hooks?.settled?.(true);
      if (response.status === 429 || response.status === 503) {
        await response.body?.cancel();
        const retry = response.headers.get('retry-after')?.trim();
        const delay = retry ? (/^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : 0;
        if (attempt >= 3 || delay > 5000) throw new PreviewError('RENDERER_BUSY', 429);
        await sleep(Math.max(300 * 2 ** attempt, delay || 0), undefined, { signal: deadline });
        continue;
      }
      if (!response.ok || !response.headers.get('content-type')?.toLowerCase().startsWith('application/pdf')) {
        await response.body?.cancel(); throw new PreviewError('CONVERSION_FAILED', 502);
      }
      return await boundedBody(response, OUTPUT_LIMIT, deadline);
    }
  } catch (e) {
    if (e instanceof PreviewError) throw e;
    throw new PreviewError(signal.aborted ? 'REQUEST_CANCELLED' : deadline.aborted ? 'CONVERSION_TIMEOUT' : 'CONVERSION_FAILED', signal.aborted ? 499 : 502);
  }
}

export type RenderReceipt = { queueMs: number; submissions: number; failure?: string };
type ConverterSlots = Pick<typeof import('../db/compat/artifact-previews'), 'acquireReviewConverter' | 'releaseReviewConverter'>;

export async function convertForReview(
  bytes: Buffer, format: string, signal: AbortSignal,
  receipt: RenderReceipt = { queueMs: 0, submissions: 0 },
  repository?: ConverterSlots, fetcher: typeof fetch = fetch,
) {
  signal.throwIfAborted();
  const slots = repository ?? await import('../db/compat/artifact-previews');
  const token = randomUUID(), started = Date.now();
  let until: number | undefined, settled = true;
  try {
    try {
      await waitForSlot(async () => {
        until = await slots.acquireReviewConverter(token);
        return until !== undefined;
      }, signal, Date.now, undefined, started + 30_000);
    } finally {
      receipt.queueMs = Date.now() - started;
    }
    return await convert(bytes, format, signal, fetcher, until, {
      settled: value => { settled = value; }, receipt,
    });
  } catch (error) {
    receipt.failure = signal.aborted ? 'REQUEST_CANCELLED' :
      error instanceof PreviewError ? error.code : 'CONVERSION_FAILED';
    throw error;
  } finally {
    if (until !== undefined && settled) await slots.releaseReviewConverter(token);
  }
}
