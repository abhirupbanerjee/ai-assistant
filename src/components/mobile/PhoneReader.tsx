'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { ChevronLeft, Download, Ellipsis, Files, MessageSquare, MessageSquarePlus } from 'lucide-react';
import type { ArtifactCanvasItem } from '@/types';
import MobileMenuDrawer from '@/components/ui/MobileMenuDrawer';

const Cloud = dynamic(() => import('@/components/chat/SaveToDriveButton').then(m => m.SaveToCloudButtons), {ssr:false});

// In-memory only. The owning workspace discards the map when the conversation changes.
export type ReaderPosition = {
  version?: string;
  slide?: number;
  zoom?: number;
  layout?: boolean;
  readTop?: number;
  pageTop?: number;
};

export function PhoneReaderHeader({file, close, files, comments, count, general}: {
  file: ArtifactCanvasItem;
  close: () => void;
  files: () => void;
  comments: () => void;
  count: number;
  general: () => void;
}) {
  const [open, setOpen] = useState(false);
  const action = (run:()=>void) => () => { setOpen(false); run(); };
  const deck = file.artifactType === 'pptx';
  return <>
    <header className="flex shrink-0 items-center gap-1 border-b border-slate-200 px-2 py-1.5 text-slate-700">
      <button className="flex min-h-11 items-center pr-1 text-sm font-medium text-blue-700" aria-label="Back to chat" onClick={close}>
        <ChevronLeft size={18}/> Chat
      </button>
      <div className="min-w-0 flex-1 pl-1">
        <h2 title={file.title} className="truncate font-semibold text-slate-900">{file.title.replace(/\.(docx|pptx)$/i,'')}</h2>
        <p className="text-xs text-slate-500">{deck ? 'PPTX · Converted preview' : 'DOCX'}</p>
      </div>
      {file.downloadUrl && <a className="grid size-11 place-items-center" href={file.downloadUrl} download aria-label="Download original">
        <Download size={19}/>
      </a>}
      <button className="grid size-11 place-items-center" onClick={()=>setOpen(true)} aria-label="File options" aria-haspopup="dialog">
        <Ellipsis size={20}/>
      </button>
    </header>
    {open && <MobileMenuDrawer isOpen side="right" sheet title="File options" onClose={()=>setOpen(false)}>
      <div className="flex flex-col gap-2 px-5 pb-5 pt-2 text-sm text-slate-700">
        <button className="flex min-h-11 items-center gap-3" onClick={action(files)}><Files size={18}/> Switch file</button>
        <button className="flex min-h-11 items-center gap-3" onClick={action(comments)}><MessageSquare size={18}/> Comments ({count})</button>
        <button className="flex min-h-11 items-center gap-3" onClick={action(general)}><MessageSquarePlus size={18}/> Comment on whole file</button>
        {file.source?.kind==='output' && <Cloud outputId={Number(file.source.id)} context="thread" convertToGoogleFormat label="Drive" tooltip="Save to Google Drive"/>}
      </div>
    </MobileMenuDrawer>}
  </>;
}
