import { randomUUID } from 'node:crypto';
import { openPreviewSmokeSession, closePreviewSmokeSession } from '../db/compat';
import { makePreviewToken } from './tokens';
import { reviewReport } from './review';
import { SiteError, siteOrigin } from './policy';
import { readSiteManifest } from './store';
import { smokeEvidence, type RunEvidence } from './checks';
import type { SmokeStatus } from './lifecycle-policy';

// The owner supplies no URL, browser steps, credentials or result. Never surface
// transport errors: Playwright and fetch diagnostics may contain request data.
const reasons = {
  busy: 'The browser worker is busy. Retry in a moment.',
  host: 'The browser worker does not allow this preview host. Check its Sites base URL.',
  debug: 'Browser tracing must be off during private preview checks.',
  launch: 'The worker could not start sandboxed Chromium. Check the worker image and sandbox configuration.',
  configuration: 'Check the browser worker connection settings and HTTPS preview configuration.',
  worker: 'Check the browser worker connection, authorization and preview check support.',
};

export async function verifyPreview(
  id: string,
  revision: string,
  subdomain: string,
  run = randomUUID(),
): Promise<{ status: SmokeStatus; message?: string; evidence?: RunEvidence }> {
  const started = Date.now();
  const result = await runPreview(id, revision, subdomain, undefined, undefined, run).catch(() => ({
    status: 'not_run',
    reason: 'worker',
    steps: undefined,
  }));
  const evidence = smokeEvidence({ ...result, run }, started);
  if (result.status === 'not_run') {
    const reason =
      typeof result.reason === 'string' && Object.hasOwn(reasons, result.reason)
        ? (result.reason as keyof typeof reasons)
        : 'worker';
    return {
      status: 'not_run',
      message: reasons[reason],
      evidence: { ...evidence, reason: reasons[reason] },
    };
  }
  return { status: result.status === 'passed' ? 'passed' : 'failed', evidence };
}

export async function reviewPreview(id: string, revision: string, subdomain: string, page: string) {
  const result = await runPreview(id, revision, subdomain, page).catch(() => null);
  if (!result || result.status === 'not_run') throw new SiteError('REVIEW_UNAVAILABLE', 503);
  return reviewReport(result);
}

export async function runPreview(
  id: string,
  revision: string,
  subdomain: string,
  reviewPage?: string,
  checks?: { question: string; scope: string }[],
  run = randomUUID(),
) {
  const worker = process.env.BROWSER_WORKER_URL;
  const key = process.env.BROWSER_WORKER_SHARED_SECRET;
  const origin = siteOrigin(subdomain, true);
  if (!worker || !key || !origin.startsWith('https://'))
    return { status: 'not_run', reason: 'configuration' };
  const manifest = await readSiteManifest(id, revision);
  const session = manifest.login ? openPreviewSmokeSession(id, revision) : undefined;
  try {
    const response = await fetch(new URL('/site-smoke', worker), {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(45_000),
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        id,
        revision,
        run,
        origin,
        reviewPage,
        checks,
        preview: makePreviewToken(id, revision),
        session,
        pages: manifest.files.filter((f) => f.endsWith('.html')),
        collections: manifest.collections.map((c) => c.name),
        prefix: process.env.NODE_ENV === 'production' ? '__Host-' : '',
      }),
    });
    if (!response.ok) return { status: 'not_run', reason: 'worker' };
    const result = await response.json();
    if (result.id !== id || result.revision !== revision || result.run !== run)
      throw new SiteError('PREVIEW_MISMATCH', 502);
    return result;
  } finally {
    if (session) closePreviewSmokeSession(id, revision, session);
  }
}
