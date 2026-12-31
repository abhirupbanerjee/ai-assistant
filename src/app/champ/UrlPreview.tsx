import type { Opportunity, Outcome, Tender } from '@/lib/task-runs/definition';
import { textCoverage, type Reader } from '@/lib/task-runs/champ-urls';

export function Opportunities({ items }: { items: Opportunity[] }) {
  if (!items.length) return <p>No open opportunities matched this check.</p>;
  return (
    <ol
      className="mt-2 max-h-80 divide-y overflow-auto rounded-lg border bg-white px-3 text-sm"
      tabIndex={0}
      aria-label="Open opportunities"
    >
      {items.map((item) => (
        <li className="break-words py-2" key={item.id}>
          <a
            className="font-semibold text-teal-800 underline"
            target="_blank"
            rel="noreferrer"
            href={'https://bahamas.bonfirehub.com/opportunities/' + item.id}
          >
            {item.name}
          </a>
          <p className="mt-1 text-xs text-slate-600">
            {item.reference} · Closes{' '}
            <time dateTime={item.closes}>
              {new Date(item.closes).toLocaleString(undefined, {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
                timeZoneName: 'short',
              })}
            </time>
          </p>
        </li>
      ))}
    </ol>
  );
}

export function Tenders({ items }: { items: Tender[] }) {
  if (!items.length) return <p>No listed tenders matched this check.</p>;
  return (
    <ol
      className="mt-2 max-h-80 divide-y overflow-auto rounded-lg border bg-white px-3 text-sm"
      tabIndex={0}
      aria-label="TCI government tenders"
    >
      {items.map((item) => (
        <li className="break-words py-2" key={item.reference}>
          {item.comparison && (
            <p className="mb-1 font-semibold">
              {item.reference} ·{' '}
              {item.comparison === 'changed' ? 'Updated' : item.comparison === 'new' ? 'New' : item.comparison}
            </p>
          )}
          <a className="text-teal-800 underline" target="_blank" rel="noreferrer" href={item.url}>
            {item.notice}
          </a>
        </li>
      ))}
    </ol>
  );
}

export type UrlTest = { reader: Reader; result: Outcome };
export function UrlPreview({ test: { reader, result } }: { test: UrlTest }) {
  if (result.status !== 'ok') {
    const message =
      result.status === 'waiting'
        ? result.reason === 'login'
          ? 'This page requires sign-in or denied public access.'
          : 'Redirect detected. Paste the final public URL instead.'
        : result.reason === 'host'
          ? 'This host is restricted. Use a public HTTPS site.'
          : result.reason === 'threat'
            ? 'CHAMP blocked this domain because it appears on the threat list.'
          : result.reason === 'feed'
            ? 'CHAMP could not verify the threat list. No page was opened. Try again later.'
          : result.reason === 'render'
            ? 'JavaScript rendering is disabled for this host. Try checking public HTML instead.'
            : result.reason === 'content'
              ? 'Could not verify the requested content. Check the source before saving.'
              : result.status === 'retry'
                ? 'The worker could not finish the check. Try again later.'
                : 'No readable public page was returned.';
    return (
      <p className="mt-2 text-amber-900" role="alert">
        {message}
      </p>
    );
  }
  return (
    <div className="mt-2 rounded-lg bg-teal-50 p-3 text-sm font-normal">
      <p role="status" className="font-semibold">
        {result.needsScript
          ? 'JavaScript may be required'
          : reader === 'tci'
            ? 'Full tender list'
            : reader === 'bonfire'
              ? 'Bonfire public feed'
              : reader === 'rendered'
                ? 'Rendered page'
                : 'Static page'}{' '}
        · {result.title}
      </p>
      {result.needsScript && (
        <p className="text-amber-900">
          The page may be missing its content. Try isolated JavaScript rendering and check the result.
        </p>
      )}
      <p>{result.heading}</p>
      {result.textComparison && <p className="text-xs">{textCoverage(result.textComparison)}</p>}
      {result.tenders ? (
        <Tenders items={result.tenders} />
      ) : result.opportunities ? (
        <Opportunities items={result.opportunities} />
      ) : (
        <p className="mt-1">
          {result.textComparison && result.excerpt ? 'Preview · ' : ''}
          {result.excerpt || 'No matching text found.'}
        </p>
      )}
    </div>
  );
}
