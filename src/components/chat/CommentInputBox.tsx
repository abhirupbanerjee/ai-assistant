'use client';

import { useState, useEffect, useRef } from 'react';
import { X, CornerDownLeft } from 'lucide-react';

interface CommentInputBoxProps {
  position?: { x: number; y: number };
  flipBelow?: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
  placeholder?: string;
  /** Mobile composition pins the composer above browser chrome and the keyboard. */
  mobile?: boolean;
  saving?: boolean;
  attachLabel?: string;
}

export default function CommentInputBox({
  position,
  flipBelow = false,
  onSave,
  onCancel,
  placeholder = 'Add a comment…',
  mobile = false,
  saving = false,
  attachLabel,
}: CommentInputBoxProps) {
  const [text, setText] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!attachLabel && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const trimmed = text.trim();
      if (trimmed && !saving) {
        onSave(trimmed);
      }
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      onCancel();
    }
  };

  const containerClasses = mobile
    ? 'fixed z-50 left-3 right-3'
    : position
    ? 'absolute z-50 w-72 max-w-[calc(100%-1rem)]'
    : 'absolute z-50 left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-80 max-w-[calc(100%-1rem)]';

  return (
    <div
      className={containerClasses}
      style={
        mobile
          // Fixed controls are already anchored to the visual viewport by
          // mobile browsers when the software keyboard opens. Adding a manual
          // visualViewport inset moves the composer a second time.
          ? { bottom: 'max(0.75rem, env(safe-area-inset-bottom))' }
          : position
          ? {
              left: `clamp(min(50%, 152px), ${position.x}px, max(50%, 100% - 152px))`,
              top: flipBelow ? `min(${position.y}px, max(0px, 100% - 200px))` : position.y,
              transform: flipBelow ? 'translate(-50%, 0%)' : 'translate(-50%, -100%)',
            }
          : undefined
      }
    >
      <div className="bg-white rounded-lg shadow-lg border border-gray-200 p-3">
        {position && (
          <div
            className={
              flipBelow
                ? 'absolute left-1/2 -translate-x-1/2 -top-2 w-3 h-3 bg-white border-t border-l border-gray-200 rotate-45'
                : 'absolute left-1/2 -translate-x-1/2 -bottom-2 w-3 h-3 bg-white border-b border-r border-gray-200 rotate-45'
            }
            aria-hidden="true"
          />
        )}
        <div className="flex items-center justify-between mb-2">
          <span className={attachLabel ? 'min-w-0 truncate text-sm font-medium text-slate-600' : 'text-xs font-medium text-gray-500 flex items-center gap-1'}>
            {!attachLabel && <CornerDownLeft size={12} />}
            {attachLabel || 'Enter to save'}
          </span>
          <button
            onClick={onCancel}
            className="text-gray-400 hover:text-gray-600 p-0.5 rounded"
            aria-label="Cancel comment"
          >
            <X size={14} />
          </button>
        </div>
        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          rows={3}
          maxLength={4000}
          disabled={saving}
          className={(attachLabel ? 'text-base ' : 'text-sm ')+'w-full text-gray-900 placeholder-gray-400 bg-gray-50 rounded-md border border-gray-200 p-2 focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none'}
        />
        <div className="flex justify-end mt-2 gap-2">
          <button
            onClick={onCancel}
            className="px-2.5 py-1 text-xs font-medium text-gray-600 hover:bg-gray-100 rounded-md transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={() => {
              const trimmed = text.trim();
              if (trimmed) onSave(trimmed);
            }}
            disabled={!text.trim() || saving}
            className={attachLabel ? 'min-h-11 flex-1 rounded-xl bg-blue-600 text-white disabled:opacity-40' : 'px-2.5 py-1 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed rounded-md transition-colors'}
          >
            {saving ? 'Saving…' : attachLabel ? 'Add to chat' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
