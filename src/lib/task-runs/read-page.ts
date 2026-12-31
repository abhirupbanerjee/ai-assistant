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
  threatFeed?: boolean,
) => Promise<Outcome>;

// One shared request contract for Test URL and the task worker. An older worker
// must never silently substitute an excerpt for a full comparison.
export const readPage: ReadPage = async (url, term, signal, discover, checkFragments, reader, threatFeed = true) => {
  const nonce = randomUUID();
  const response = await fetch(new URL(reader ? '/champ-read' : '/comparison-read', process.env.BROWSER_WORKER_URL), {
    method: 'POST',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
    headers: {
      authorization: 'Bearer ' + process.env.BROWSER_WORKER_SHARED_SECRET,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ url, term, nonce, discover, checkFragments, reader, threatFeed }),
  });
  if (!response.ok) return { status: response.status >= 500 ? 'retry' : 'failed' };
  const result = parseOutcome(await response.json(), nonce);
  if (result.status !== 'ok') return result;
  const expectedReader =
    reader === 'rendered' ? 'rendered' : reader === 'text' || reader === 'linked' ? 'static' : undefined;
  // Test URL can display a script warning. The scheduler marks it missing.
  if (
    (reader === 'tci') !== !!result.tenders ||
    (reader === 'bonfire') !== !!result.opportunities ||
    (result.needsScript && expectedReader === 'static'
      ? !!result.textComparison
      : result.textComparison?.reader !== expectedReader) ||
    (result.textComparison && (result.textComparison.matches !== null) !== !!term.trim())
  )
    return { status: 'failed', reason: 'content' };
  return result;
};
