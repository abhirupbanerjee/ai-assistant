'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { Ellipsis, Presentation, FileText, FileSpreadsheet, FileCode, Globe, FileArchive, Download, ExternalLink, Eye, Clock, AlertTriangle } from 'lucide-react';
import type { ArtifactCanvasItem, GeneratedDocumentInfo } from '@/types';
import { buildDocCanvasItem } from '@/lib/artifact-builders';

const SaveToCloudButtons = dynamic(() => import('./SaveToDriveButton').then((m) => m.SaveToCloudButtons), {
  ssr: false,
});

interface DocumentResultCardProps {
  document: GeneratedDocumentInfo;
  compact?: boolean;
  /**
   * Which outputs table the document id belongs to. Currently always
   * 'thread' — this card is only rendered by MessageBubble (main chat).
   * Workspace artifact cards can pass 'workspace' when they adopt this card.
   */
  context?: 'thread' | 'workspace';
  /**
   * Open this document in the Artifact Canvas side panel. When provided, the
   * primary action button becomes "Open" (Eye icon) instead of "Download" —
   * the user can download locally from the Canvas toolbar after previewing.
   * Falls back to a direct download when omitted (e.g. workspace cards).
   */
  onOpenCanvas?: (item: ArtifactCanvasItem) => void;
}

/**
 * Get icon component based on file type
 */
function getFileIcon(fileType: string) {
  switch (fileType) {
    case 'pdf':
      return <FileText size={20} className="text-red-500" />;
    case 'docx':
      return <FileSpreadsheet size={20} className="text-blue-500" />;
    case 'md':
      return <FileCode size={20} className="text-gray-600" />;
    case 'html':
      return <Globe size={20} className="text-emerald-500" />;
    case 'zip':
      return <FileArchive size={20} className="text-amber-600" />;
    default:
      return <FileText size={20} className="text-gray-500" />;
  }
}

/**
 * Get label for file type
 */
function getFileTypeLabel(fileType: string): string {
  switch (fileType) {
    case 'pdf':
      return 'PDF Document';
    case 'pptx':
      return 'PowerPoint';
    case 'docx':
      return 'Word Document';
    case 'md':
      return 'Markdown';
    case 'html':
      return 'HTML Page';
    case 'zip':
      return 'ZIP Archive';
    default:
      return 'Document';
  }
}

/**
 * Format expiration date for display.
 * Returns text and variant: 'none' (normal), 'warning' (≤10 days), or 'expired'.
 */
function formatExpiration(expiresAt: string | null): { text: string | null; variant: 'none' | 'warning' | 'expired' } {
  if (!expiresAt) return { text: null, variant: 'none' };

  const expDate = new Date(expiresAt);
  const now = new Date();
  const diffDays = Math.ceil((expDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays <= 0) return { text: 'This artifact has been deleted', variant: 'expired' };
  if (diffDays === 1) return { text: 'Expires tomorrow', variant: 'warning' };
  if (diffDays <= 10) return { text: `Expires in ${diffDays} days`, variant: 'warning' };

  return { text: `Expires ${expDate.toLocaleDateString()}`, variant: 'none' };
}

export default function DocumentResultCard({ document, context = 'thread', onOpenCanvas, compact }: DocumentResultCardProps) {
  const [details, setDetails] = useState(false);
  const { text: expirationText, variant: expirationVariant } = formatExpiration(document.expiresAt);
  const isExpired = expirationVariant === 'expired';
  const isWarning = expirationVariant === 'warning';
  const isHtml = document.fileType === 'html';

  const handleDownload = () => {
    if (isExpired) return;
    window.open(document.downloadUrl, '_blank');
  };

  const handleOpen = () => {
    if (isExpired) return;
    if (onOpenCanvas) {
      onOpenCanvas(buildDocCanvasItem(document));
    } else {
      // No canvas wiring (e.g. workspace card) — fall back to a direct open.
      window.open(document.downloadUrl, '_blank');
    }
  };

  const outputId = document.id ? Number(document.id) : undefined;
  const isConvertible = document.fileType === 'pptx' || document.fileType === 'docx' || document.fileType === 'xlsx';

  const cloud = !isExpired && outputId !== undefined && !Number.isNaN(outputId) && (
    <SaveToCloudButtons outputId={outputId} context={context} convertToGoogleFormat={isConvertible}
      label="Drive" tooltip="Save to Google Drive"/>
  );

  if (compact) {
    const deck = buildDocCanvasItem(document).artifactType === 'pptx';
    const check = document.presentationCheck;
    const review = document.artifactCheck;
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-2 text-sm">
        <div className="flex items-center gap-1">
          <button type="button" disabled={isExpired} onClick={handleOpen} title={document.filename}
            className="flex min-w-0 flex-1 items-center gap-3 rounded-xl p-1 text-left enabled:hover:bg-slate-50 disabled:opacity-60">
            <span className={'grid size-10 shrink-0 place-items-center rounded-xl '+(deck?'bg-orange-50 text-orange-700':'bg-blue-50 text-blue-700')}>
              {deck ? <Presentation size={21}/> : <FileText size={21}/>}
            </span>
            <span className="min-w-0">
              <span className="block truncate font-semibold text-slate-900">{document.filename}</span>
              <span className="block text-xs text-slate-600">{deck ? 'PPTX' : 'DOCX'} · {document.fileSizeFormatted}</span>
            </span>
          </button>
          {!isExpired && <button type="button" aria-label={'File actions for '+document.filename} aria-expanded={details}
            className="grid size-9 shrink-0 place-items-center rounded-full text-slate-600 hover:bg-slate-100 aria-expanded:bg-blue-50"
            onClick={()=>setDetails(value=>!value)}><Ellipsis size={18}/></button>}
        </div>
        {(isExpired || isWarning) && <p className="px-1 text-xs text-amber-800">{expirationText}</p>}
        {review && <p className="px-1 text-xs text-slate-700 [overflow-wrap:anywhere]">
          {review.verified ? 'Review passed' : 'Draft · review before sharing'} {review.issue}
        </p>}
        {check && <p className="px-1 text-xs text-slate-700 [overflow-wrap:anywhere]">
          {check.disposition ?? (check.verified ? 'Rendering checked' : 'Draft · review before sharing')}
          {check.coverage && ' · '+check.coverage+' pages reviewed'}
          {!!check.exceptions?.length && ' · Text hints on '+check.exceptions.join(', ')}
          {check.design === 'unavailable' && ' · design review pending'} {check.issue}
        </p>}
        {details && !isExpired && <div className="mt-2 space-y-2 border-t p-2 text-xs text-slate-700 [overflow-wrap:anywhere]">
          {review?.reviewer && <p>Review · {review.reviewer}</p>}
          {!!review?.corrections && <p>Corrections applied · {review.corrections}</p>}
          {!!check?.unchecked?.length&&<p>Unchecked pages · {check.unchecked.join(', ')}</p>}
          {check?.backup && <p>Backup reviewer · {check.backup}</p>}
          {check?.reviewer && <p>Final review · {check.reviewer} · {check.design}</p>}
          {!!check?.corrections && <p>Corrections rechecked ({check.corrections})</p>}
          {!isWarning && expirationText && <p>{expirationText}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <a href={document.downloadUrl} download className="flex items-center gap-2 rounded-lg bg-blue-50 px-3 py-2 text-blue-800">
              <Download size={15}/> Download original
            </a>
            {cloud}
          </div>
        </div>}
      </div>
    );
  }

  return (
    <div className={`document-result rounded-lg border mt-3 ${isExpired ? 'bg-gray-50 border-gray-200 opacity-60' : 'bg-green-50 border-green-200'}`}>
      <div className="document-result-body flex flex-wrap items-center gap-2 p-4">
        <div className="flex min-w-0 flex-[1_1_12rem] items-start gap-3">
          {/* File icon */}
          <div className="document-result-icon shrink-0 p-2 bg-white rounded-lg shadow-sm">
            {getFileIcon(document.fileType)}
          </div>

          {/* Document info */}
          <div className="flex-1 min-w-0">
            <h4 title={document.filename} className={`font-medium truncate ${isExpired ? 'text-gray-400 line-through' : 'text-green-900'}`}>
              {document.filename}
            </h4>
            <div className={`flex flex-wrap items-center gap-x-1.5 text-sm mt-0.5 ${isExpired ? 'text-gray-400' : 'text-green-700'}`}>
              <span>{getFileTypeLabel(document.fileType)}</span>
              <span className={isExpired ? 'text-gray-300' : 'text-green-400'}>•</span>
              <span>{document.fileSizeFormatted}</span>
            </div>
            {document.artifactCheck&&<div className="mt-1 break-words text-xs text-gray-700">
              <p>{document.artifactCheck.verified?'Review passed':'Draft · review before sharing'} {document.artifactCheck.reviewer}</p>
              {!!document.artifactCheck.corrections&&<p>Corrections applied · {document.artifactCheck.corrections}</p>}
              {document.artifactCheck.issue&&<p>{document.artifactCheck.issue}</p>}
            </div>}
            {document.fileType==='pptx'&&document.presentationCheck&&(
              <div className="mt-1 text-xs text-gray-700">
                <p>{document.presentationCheck.disposition ?? (document.presentationCheck.verified?'Rendering checked':'Draft · review before sharing')}
                  {document.presentationCheck.coverage && ' · '+document.presentationCheck.coverage+' pages reviewed'}
                  {!!document.presentationCheck.exceptions?.length && ' · Text hints on '+document.presentationCheck.exceptions.join(', ')}{document.presentationCheck.design==='unavailable'?' · design review pending':''}</p>
                {!!document.presentationCheck.unchecked?.length&&<p>Unchecked pages · {document.presentationCheck.unchecked.join(', ')}</p>}
                {document.presentationCheck.backup&&<p>Backup reviewer · {document.presentationCheck.backup}</p>}
                {document.presentationCheck.reviewer && <p className="break-words">
                  Final review · {document.presentationCheck.reviewer} · {document.presentationCheck.design}
                  {!!document.presentationCheck.corrections && ' · Corrections rechecked ('+document.presentationCheck.corrections+')'}
                </p>}
                {document.presentationCheck.issue&&<p>{document.presentationCheck.issue}</p>}
              </div>
            )}
            {expirationText && (
              <div className={`flex items-center gap-1 text-xs mt-1 ${
                isExpired ? 'text-red-500' : isWarning ? 'text-amber-600' : 'text-green-600'
              }`}>
                {isExpired ? <AlertTriangle size={12} /> : isWarning ? <AlertTriangle size={12} /> : <Clock size={12} />}
                <span>{expirationText}</span>
              </div>
            )}
          </div>
        </div>

        {/* Action buttons */}
        <div className="document-result-actions flex max-w-full flex-wrap items-center gap-2 [&>div]:contents">
          {cloud}
          {isExpired ? (
            <span className="text-xs text-gray-400 italic px-3 py-2">Deleted</span>
          ) : onOpenCanvas ? (
            <button
              onClick={handleOpen}
              title="Open in canvas"
              aria-label="Open in canvas"
              className="flex items-center gap-2 px-3 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors text-sm font-medium"
            >
              <Eye size={16} />
              Open
            </button>
          ) : isHtml ? (
            <button
              onClick={handleOpen}
              className="flex items-center gap-2 px-3 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition-colors text-sm font-medium"
            >
              <ExternalLink size={16} />
              Open
            </button>
          ) : (
            <button
              onClick={handleDownload}
              className="flex items-center gap-2 px-3 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors text-sm font-medium"
            >
              <Download size={16} />
              Download
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
