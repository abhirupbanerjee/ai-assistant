'use client';

import { MessageSquare, Image as ImageIcon, X, Send } from 'lucide-react';
import type { ArtifactComment } from '@/types';

interface CommentSidebarProps {
  slides?: boolean;
  comments: ArtifactComment[];
  onRemove: (commentId: string) => void;
  onSendAll: () => void;
  onClose: () => void;
}

function truncate(text: string, maxLength: number) {
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength).trim() + '…';
}

export default function CommentSidebar({
  comments, slides,
  onRemove,
  onSendAll,
  onClose,
}: CommentSidebarProps) {
  return (
    <section aria-label="Artifact comments" className="artifact-comments flex min-h-0 shrink-0 flex-col border-t bg-white">
      <div className="flex items-center justify-between px-3 py-1 border-b">
        <h4 className="text-sm font-semibold text-gray-900">
          Comments {comments.length > 0 && `(${comments.length})`}
        </h4>
        <button onClick={onClose} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100" aria-label="Collapse comments">
          <X size={16} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {comments.length === 0 ? (
          <div className="text-center py-2 text-gray-500 text-sm">
            Add a general comment or select text to begin.
          </div>
        ) : (
          comments.map((comment) => (
            <div
              key={comment.commentId}
              className="group bg-gray-50 rounded-lg p-3 border border-gray-100"
            >
              <div className="flex items-start gap-2">
                <div className="mt-0.5 text-gray-400">
                  {comment.imageUrl ? <ImageIcon size={14} /> : <MessageSquare size={14} />}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-gray-900 font-medium break-words">
                    {comment.commentText}
                  </p>
                  {comment.selectedText && (
                    <p className="mt-1.5 text-xs text-gray-500 italic border-l-2 border-gray-300 pl-2">
                      “{truncate(comment.selectedText, 140)}”
                    </p>
                  )}
                  {comment.persisted && <p className="text-xs text-gray-500">Saved · {comment.kind}</p>}
                  {comment.pageNumber && (
                    <p className="mt-1 text-xs text-gray-400">{slides ? 'Slide' : 'Page'} {comment.pageNumber}</p>
                  )}
                </div>
                <button
                  onClick={() => onRemove(comment.commentId)}
                  className="text-gray-500 hover:text-red-600 p-0.5 rounded transition-opacity"
                  aria-label="Delete saved comment"
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {comments.length > 0 && <div className="p-2 border-t bg-white">
        <button
          onClick={onSendAll}
          className="w-full flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed rounded-lg transition-colors"
        >
          <Send size={15} />
          Attach to chat ({comments.length})
        </button>
      </div>}
    </section>
  );
}
