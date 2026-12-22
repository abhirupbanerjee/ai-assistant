import { ChevronRight, FileText, Loader2, Presentation } from 'lucide-react';
import type { GeneratedDocumentInfo } from '@/types';
import { getExpirationVariant } from '@/lib/artifact-builders';

export function PendingFile({kind}: {kind: string}) {
  return <div role="status" className="mt-2 flex min-h-16 items-center gap-3 rounded-2xl border border-slate-200 p-3 text-sm text-slate-600">
    <Loader2 size={18} className="text-blue-600 motion-safe:animate-spin"/> Creating {kind}…
  </div>;
}

export function PhoneFileRow({doc, open}: {doc: GeneratedDocumentInfo; open: () => void}) {
  const deck = doc.fileType === 'pptx' || /\.pptx$/i.test(doc.filename);
  const expiry = getExpirationVariant(doc.expiresAt);
  const check = doc.presentationCheck;
  return <button type="button" disabled={expiry === 'expired'} onClick={open}
    className="flex min-h-[74px] w-full items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3 text-left disabled:opacity-60">
    <span className={'grid size-11 shrink-0 place-items-center rounded-xl '+(deck?'bg-orange-50 text-orange-700':'bg-blue-50 text-blue-600')}>
      {deck ? <Presentation/> : <FileText/>}
    </span>
    <span className="min-w-0 flex-1">
      <span className="block truncate font-semibold text-slate-900" title={doc.filename}>{doc.filename.replace(/\.(docx|pptx|pdf|xlsx|md|zip|html)$/i,'')}</span>
      <span className="block text-sm text-slate-600">
        {(doc.fileType || 'File').toUpperCase()} · {doc.fileSizeFormatted}
        {expiry === 'expired' ? ' · Deleted' : expiry === 'warning' && doc.expiresAt ? ' · Expires '+new Date(doc.expiresAt).toLocaleDateString() : ''}
      </span>
      {check && <span className="block text-xs text-slate-600">
        {check.verified ? 'Rendering checked' : 'Draft · review before sharing'}
        {check.reviewer && ' · Final review '+check.design+' · '+check.reviewer}
        {!!check.corrections && ' · Corrections rechecked ('+check.corrections+')'}
        {!check.reviewer && check.design==='unavailable' && ' · design review pending'} {check.issue}
      </span>}
    </span>
    <ChevronRight size={18} className="shrink-0 text-slate-500"/>
  </button>;
}
