import { randomUUID } from 'node:crypto';
import { openPreviewSmokeSession, closePreviewSmokeSession } from '../db/compat';
import { makePreviewToken } from './tokens';
import { reviewReport } from './review';
import { SiteError, siteOrigin } from './policy';
import { readSiteManifest } from './store';
import type { SmokeStatus } from './lifecycle-policy';

// The owner supplies no URL, browser steps, credentials or result. Never surface
// transport errors: Playwright and fetch diagnostics may contain request data.
export async function verifyPreview(id: string, revision: string, subdomain: string): Promise<SmokeStatus> {
  const result = await runPreview(id, revision, subdomain);
  if (!result) return 'not_run';
  return result.status === 'passed' || result.status === 'not_run' ? result.status : 'failed';
}

export async function reviewPreview(id: string, revision: string, subdomain: string, page: string) {
  const result = await runPreview(id, revision, subdomain, page).catch(() => null);
  if (!result) throw new SiteError('REVIEW_UNAVAILABLE', 503);
  return reviewReport(result);
}

async function runPreview(id: string, revision: string, subdomain: string, reviewPage?: string) {
  const worker = process.env.BROWSER_WORKER_URL;
  const key = process.env.BROWSER_WORKER_SHARED_SECRET;
  const origin = siteOrigin(subdomain, true);
  if (!worker || !key || !origin.startsWith('https://')) return null;
  const run = randomUUID();
  const manifest = await readSiteManifest(id, revision);
  const session = manifest.login ? openPreviewSmokeSession(id, revision) : undefined;
  try {
    const response = await fetch(new URL('/site-smoke', worker), {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(45_000),
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id, revision, run, origin, reviewPage, preview: makePreviewToken(id, revision), session,
        pages: manifest.files.filter(f => f.endsWith('.html')), collections: manifest.collections.map(c => c.name),
        prefix: process.env.NODE_ENV === 'production' ? '__Host-' : '' }),
    });
    if (!response.ok) return null;
    const result = await response.json();
    if (result.id !== id || result.revision !== revision || result.run !== run) throw new SiteError('PREVIEW_MISMATCH', 502);
    return result;
  } finally {
    if (session) closePreviewSmokeSession(id, revision, session);
  }
}
