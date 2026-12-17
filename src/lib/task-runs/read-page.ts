import { randomUUID } from 'node:crypto';
import { parseOutcome, type Outcome } from './definition';
import type { Reader } from './champ-urls';

export type ReadPage = (
  url: string,
  term: string,
  signal: AbortSignal,
  discover?: boolean,
  checkFragments?: boolean,
  reader?: Reader,
) => Promise<Outcome>;

// One shared request contract for Test URL and the task worker. An older worker
// must never silently substitute the static shell for requested dynamic content.
export const readPage: ReadPage = async (url, term, signal, discover, checkFragments, reader) => {
  const nonce = randomUUID();
  const response = await fetch(new URL('/public-read', process.env.BROWSER_WORKER_URL), {
    method: 'POST',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
    headers: {
      authorization: 'Bearer ' + process.env.BROWSER_WORKER_SHARED_SECRET,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ url, term, nonce, discover, checkFragments, reader }),
  });
  if (!response.ok) return { status: response.status >= 500 ? 'retry' : 'failed' };
  const result = parseOutcome(await response.json(), nonce);
  if (
    result.status === 'ok' &&
    ((reader === 'tci') !== !!result.tenders ||
      (reader === 'bonfire') !== !!result.opportunities ||
      (reader === 'rendered') !== !!result.renderedDigest)
  )
    return { status: 'failed', reason: 'content' };
  return result;
};
