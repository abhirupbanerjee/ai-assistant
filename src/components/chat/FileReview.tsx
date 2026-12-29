import { chooseDeck } from './PresentationTarget';
import type { GeneratedDocumentInfo } from '@/types';

// Keep the release decision visible even with the review transcript collapsed.
export function FileReview({ document, threadId }: { document: GeneratedDocumentInfo; threadId?: string }) {
  const deck = document.presentationCheck;
  const check = deck ?? document.artifactCheck;
  if (!check) return null;
  const status = check.verified ? deck?.disposition ?? (deck ? 'Rendering checked' : 'Review passed')
    : deck?.disposition === 'Verification incomplete' || deck?.disposition === 'Delivered with exceptions'
      ? deck.disposition : 'Draft · review before sharing';
  const affected = deck?.affected ?? [];
  const details = check.details || [
    check.issue,
    deck?.coverage && 'Pages reviewed · ' + deck.coverage,
    deck?.unchecked?.length && 'Unchecked pages · ' + deck.unchecked.join(', '),
    deck?.exceptions?.length && 'Pages with placeholders · ' + deck.exceptions.join(', '),
    deck?.design === 'unavailable' && 'Design review pending',
    deck?.backup && 'Backup reviewer · ' + deck.backup,
    check.reviewer && 'Reviewer · ' + check.reviewer,
    check.corrections && 'Corrections · ' + check.corrections,
  ].filter(Boolean).join('\n');
  return (
    <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1 px-1 text-xs [overflow-wrap:anywhere]">
      <span className={check.verified ? 'text-slate-700' : 'font-medium text-amber-900'}>{status}</span>
      {deck?.coverage && <span className="text-slate-600">{deck.coverage} slides reviewed</span>}
      {!!deck?.dataWarnings?.length && <span className="basis-full font-medium text-red-700">
        Original data shown with a red warning on {deck.dataWarnings.length === 1 ? 'slide' : 'slides'} {deck.dataWarnings.join(', ')}.
      </span>}
      {deck?.recovery && <span className="basis-full text-amber-900">{deck.recovery === 'withheld'
        ? 'Disputed content removed. The new file needs visual review.'
        : 'Repairs stopped. The last checked version was kept.'}</span>}
      {!check.verified && affected.length > 0 && <span className="text-slate-700">Check slides {affected.join(', ')}</span>}
      {!check.verified && deck?.revisable && threadId && <button type="button"
        className="min-h-8 font-medium text-blue-700 hover:underline"
        onClick={() => chooseDeck(threadId, document.id, deck.retryPages ?? (affected.length ? affected : deck.unchecked ?? []))}>
        Retry corrections
      </button>}
      {details && (
        <details className="min-w-0 text-slate-700 open:basis-full">
          <summary className="cursor-pointer text-blue-700 hover:underline">Review details</summary>
          <div className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 leading-5">
            {details}
          </div>
        </details>
      )}
    </div>
  );
}
