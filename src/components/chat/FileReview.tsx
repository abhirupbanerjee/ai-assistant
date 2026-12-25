import type { GeneratedDocumentInfo } from '@/types';

// Keep the release decision visible even with the review transcript collapsed.
export function FileReview({ document }: { document: GeneratedDocumentInfo }) {
  const deck = document.presentationCheck;
  const check = deck ?? document.artifactCheck;
  if (!check) return null;
  const status = check.verified ? deck?.disposition ?? (deck ? 'Rendering checked' : 'Review passed')
    : 'Draft · review before sharing';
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
