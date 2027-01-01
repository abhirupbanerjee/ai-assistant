'use client';

import { useRef } from 'react';
import { Download, X } from 'lucide-react';

interface Props {
  url: string;
  format?: string;
  variant?: 'card' | 'canvas' | 'viewer';
}

export default function ImageDownload({ url, format, variant = 'card' }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const current = format === 'jpeg' ? 'jpg' : format;
  const choices = [
    ...(current === 'svg' ? [['svg', 'SVG', 'Editable vector original']] : []),
    ['png', 'PNG', 'Lossless, preserves transparency'],
    ['jpg', 'JPG', 'White background for transparent areas'],
    ...(current === 'webp'
      ? [['webp', 'WebP', 'Original file']]
      : !current
        ? [['', 'Original', 'As generated']]
        : []),
  ];
  const label = variant === 'card' ? 'hidden sm:inline' : variant === 'canvas' ? 'artifact-action-label' : '';
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label="Download image"
        title="Download image"
        className={`inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium hover:bg-gray-100 ${variant === 'card' ? 'border border-gray-200 text-gray-700' : variant === 'canvas' ? 'bg-gray-100 text-gray-700' : 'text-blue-700'}`}
        onClick={() => dialog.current?.showModal()}
      >
        <Download size={17} />
        <span className={label}>Download</span>
      </button>
      <dialog
        ref={dialog}
        aria-label="Download image"
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close();
        }}
        className="fixed inset-0 m-auto max-h-[90dvh] w-[min(22rem,92vw)] max-w-none overflow-y-auto rounded-2xl bg-white p-0 text-left text-gray-800 shadow-xl backdrop:bg-black/50"
      >
        <div className="p-3">
          <div className="flex items-center justify-between pl-2">
            <span className="text-base font-semibold">Download image</span>
            <button
              type="button"
              aria-label="Close download options"
              className="grid size-11 place-items-center rounded-full hover:bg-gray-100"
              onClick={() => dialog.current?.close()}
            >
              <X size={18} />
            </button>
          </div>
          {choices.map(([key, name, description]) => (
            <a
              key={name}
              className="flex min-h-14 items-center justify-between gap-2 rounded-xl p-3 hover:bg-blue-50 focus-visible:bg-blue-50"
              href={key ? url + (url.includes('?') ? '&' : '?') + 'format=' + key : url}
              download
              aria-label={'Download ' + name}
              onClick={() => dialog.current?.close()}
            >
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-blue-700">{name}</span>
                <span className="block text-xs text-gray-600">{description}</span>
              </span>
              <Download size={17} className="shrink-0 text-blue-700" />
            </a>
          ))}
        </div>
      </dialog>
    </>
  );
}
