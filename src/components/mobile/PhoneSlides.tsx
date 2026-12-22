'use client';

import { useEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight, Maximize2, Minimize2 } from 'lucide-react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

function Thumbnail({doc, page, active, select}: {
  doc: PDFDocumentProxy;
  page: number;
  active: boolean;
  select: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    if (active) el.scrollIntoView({block:'nearest', inline:'nearest'});
  }, [active]);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    // Keep only visible thumbnails in memory. A failed thumbnail still has a number.
    let task: RenderTask | undefined;
    let generation = 0;
    const clear = () => {
      generation++;
      task?.cancel();
      el.width = el.height = 0;
    };
    const observer = new IntersectionObserver(([entry]) => {
      clear();
      if (!entry.isIntersecting) return;
      const ticket = generation;
      void doc.getPage(page).then(slide => {
        if (ticket !== generation) return;
        const base = slide.getViewport({scale:1});
        const viewport = slide.getViewport({scale:Math.min(164/base.width, 100/base.height)});
        el.width = Math.ceil(viewport.width);
        el.height = Math.ceil(viewport.height);
        task = slide.render({canvas:el, viewport});
        return task.promise;
      }).catch(()=>{});
    });
    observer.observe(el);
    return () => { observer.disconnect(); clear(); };
  }, [doc, page]);

  return <button aria-label={'Slide '+page} aria-current={active ? 'page' : undefined} onClick={select}
    className="relative w-20 shrink-0 overflow-hidden rounded bg-white ring-2 ring-slate-200 aria-[current=page]:ring-blue-600">
    <canvas className="h-12 w-full object-contain" ref={canvas} aria-hidden="true"/>
    <span className="absolute bottom-0 left-0 rounded-tr bg-slate-900/80 px-1 text-xs text-white">{page}</span>
  </button>;
}

export function SlideThumbnails({doc,page,navigate}: {
  doc: PDFDocumentProxy;
  page: number;
  navigate: (page:number)=>void;
}) {
  return <div className="flex gap-3 overflow-x-auto px-4 pb-3 pt-1 [@media(max-height:460px)]:hidden">
      {Array.from({length:doc.numPages}, (_,i)=><Thumbnail key={i} doc={doc} page={i+1} active={i+1===page} select={()=>navigate(i+1)}/>)}
    </div>;
}

export default function PhoneSlides({doc,page,navigate,expanded,toggle}: {
  doc: PDFDocumentProxy;
  page: number;
  navigate: (page:number)=>void;
  expanded: boolean;
  toggle: ()=>void;
}) {
  return <div className="shrink-0 bg-white text-sm text-slate-700">
    <div className="flex items-center justify-center px-2">
      <button className="grid size-11 place-items-center disabled:opacity-30" aria-label="Previous slide" disabled={page<=1} onClick={()=>navigate(page-1)}><ChevronLeft size={19}/></button>
      <span aria-live="polite" className="font-medium tabular-nums">Slide {page} of {doc.numPages}</span>
      <button className="grid size-11 place-items-center disabled:opacity-30" aria-label="Next slide" disabled={page>=doc.numPages} onClick={()=>navigate(page+1)}><ChevronRight size={19}/></button>
      <button className="ml-auto grid size-11 place-items-center" aria-label={expanded?'Fit width':'Expand slide'} onClick={toggle}>
        {expanded?<Minimize2 size={17}/>:<Maximize2 size={17}/>}
      </button>
    </div>
    {!expanded && <SlideThumbnails doc={doc} page={page} navigate={navigate}/> }
  </div>;
}
