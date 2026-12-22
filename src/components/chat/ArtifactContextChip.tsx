'use client';

import { useDesktopChat } from './DesktopChat';
import { usePhoneChat } from '@/components/mobile/PhoneChat';
import { useState } from 'react';
import { MessageSquare, Image as ImageIcon, X } from 'lucide-react';
import type { ArtifactComment } from '@/types';

interface ArtifactContextChipProps {
  comment: ArtifactComment;
  index: number;
  total: number;
  onRemove?: (commentId: string) => void;
}

function truncate(text: string, maxLength: number) {
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength).trim() + '…';
}

export default function ArtifactContextChip({
  comment,
  index,
  total,
  onRemove,
}: ArtifactContextChipProps) {
  const phone = usePhoneChat();
  const desktop = useDesktopChat();
  const inline = phone || desktop;
  const office = /\.(pptx|docx)$/i.test(comment.artifactTitle);
  const [expanded, setExpanded] = useState(false);
  const isImage = Boolean(comment.imageUrl);
  const label = isImage
    ? `Image: ${comment.artifactTitle}`
    : comment.selectedText && !(desktop && office)
      ? `“${truncate(comment.selectedText, 40)}”`
      : comment.artifactTitle;

  return (
    <div className={'relative inline-flex min-w-0 max-w-full items-center gap-1'+(inline ? ' flex-wrap' : '')}>
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
        className="inline-flex min-w-0 items-center gap-1.5 px-2 py-1 text-xs font-medium text-gray-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-full transition-colors"
        title={comment.commentText}
      >
        {isImage ? <ImageIcon className="shrink-0" size={12} /> : <MessageSquare className="shrink-0" size={12} />}
        <span className="truncate">{label}</span>
        {inline && comment.pageNumber && <span className="shrink-0">· {/\.pptx$/i.test(comment.artifactTitle) ? 'Slide' : 'Page'} {comment.pageNumber}</span>}
        {total > 1 && (
          <span className="shrink-0 text-[10px] text-blue-500">{index + 1}/{total}</span>
        )}
      </button>

      {expanded && (
        <div className={(inline ? 'order-last w-full ' : 'absolute bottom-full left-0 mb-2 z-20 w-64 ')+'[overflow-wrap:anywhere] bg-white rounded-lg shadow-lg border border-gray-200 p-3 text-left'}>
          <p className="text-xs font-medium text-gray-900 mb-1">
            {comment.artifactTitle}
          </p>
          {comment.pageNumber && (
            <p className="text-[10px] text-gray-500 mb-1">{inline && /\.pptx$/i.test(comment.artifactTitle) ? 'Slide' : 'Page'} {comment.pageNumber}</p>
          )}
          {comment.selectedText && (
            <p className="text-xs text-gray-600 italic mb-2 border-l-2 border-gray-300 pl-2">
              “{truncate(comment.selectedText, 180)}”
            </p>
          )}
          <p className="text-xs text-gray-800">{comment.commentText}</p>
        </div>
      )}

      {onRemove && (
        <button
          type="button"
          onClick={() => onRemove(comment.commentId)}
          className="flex size-8 shrink-0 items-center justify-center rounded-full text-gray-500 hover:bg-red-50 hover:text-red-600"
          aria-label="Remove artifact comment"
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}
