'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { Minus, Plus, X } from 'lucide-react';

export interface Drawing {
  svg: string;
  width: number;
  height: number;
}

// Use the same viewport in chat, Canvas, Split, and the full-screen dialog.
// Size the actual layout box so the browser exposes the entire scroll range.
export default function DiagramSurface({
  drawing,
  title,
  canvas,
  onOpenCanvas,
  openCanvasLabel,
  description,
  expanded,
  onClose,
}: {
  drawing: Drawing;
  title: string;
  canvas: boolean;
  onOpenCanvas?: () => void;
  openCanvasLabel: string;
  description: string;
  expanded: boolean;
  onClose: () => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number | null>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const moved = useRef(false);
  const viewer = canvas || expanded;
  useLayoutEffect(() => {
    if (expanded) dialog.current?.showModal();
    const el = viewport.current;
    if (!el) return;
    setZoom(null);
    const feed = viewer ? null : el.closest('.scroll-container');
    const measure = () => {
      // Inline cards grow with the drawing. Use the CSS ceiling, never the
      // previous SVG height, so the card can grow again after a resize.
      const width = el.clientWidth;
      const height = viewer ? el.clientHeight : Math.min(
        parseFloat(getComputedStyle(el).maxHeight) || window.innerHeight * 0.65,
        feed?.clientHeight || Infinity,
      );
      setSize((last) => last.width === width && last.height === height ? last : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (feed) observer.observe(feed);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [viewer, expanded]);
  const fit = Math.min(1, size.width / drawing.width, size.height / drawing.height);
  const scale = zoom ?? fit;
  const pannable = scale > fit && (drawing.width * scale > size.width || drawing.height * scale > size.height);
  const zoomBy = (delta: number) => setZoom(Math.max(Math.min(fit, 0.25), Math.min(4, scale + delta)));
  const reset = () => {
    setZoom(null);
    viewport.current?.scrollTo(0, 0);
  };
  const controls = (
    <div className="flex flex-wrap items-center gap-1 px-1 text-sm text-slate-700">
      <button
        type="button"
        aria-label="Zoom out"
        title="Zoom out"
        disabled={scale <= Math.min(0.25, fit)}
        className="grid size-11 place-items-center rounded-lg hover:bg-slate-100 disabled:opacity-40"
        onClick={() => zoomBy(-0.25)}
      >
        <Minus size={16} />
      </button>
      <button
        type="button"
        className="min-h-11 min-w-11 rounded-lg px-1 hover:bg-slate-100"
        title="Fit diagram"
        aria-label="Fit diagram"
        onClick={reset}
      >
        {zoom === null ? 'Fit' : Math.round(scale * 100) + '%'}
      </button>
      <button
        type="button"
        aria-label="Zoom in"
        title="Zoom in"
        disabled={scale >= 4}
        className="grid size-11 place-items-center rounded-lg hover:bg-slate-100 disabled:opacity-40"
        onClick={() => zoomBy(0.25)}
      >
        <Plus size={16} />
      </button>
      <button
        type="button"
        className="min-h-11 rounded-lg px-2 hover:bg-slate-100"
        title="Actual size"
        onClick={() => setZoom(1)}
      >
        1:1
      </button>
      {expanded && (
        <button
          type="button"
          aria-label="Close full screen"
          className="ml-auto grid size-11 place-items-center rounded-lg hover:bg-slate-100"
          onClick={() => dialog.current?.close()}
        >
          <X size={18} />
        </button>
      )}
    </div>
  );
  const view = (
    <div
      ref={viewport}
      data-diagram-viewport=""
      tabIndex={0}
      role={!viewer && onOpenCanvas ? 'button' : 'region'}
      aria-label={!viewer && onOpenCanvas ? openCanvasLabel : title}
      className={`min-h-0 min-w-0 overflow-auto overscroll-x-contain focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 ${viewer ? 'flex-1' : 'max-h-[min(65dvh,560px)]'} ${pannable ? 'cursor-grab active:cursor-grabbing' : !viewer && onOpenCanvas ? 'cursor-pointer' : ''}`}
      onClick={(event) => {
        if (!viewer && !moved.current && !event.defaultPrevented) onOpenCanvas?.();
      }}
      onKeyDown={(e) => {
        if (!viewer && onOpenCanvas && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onOpenCanvas();
        }
        if (viewer && (e.key === '+' || e.key === '=')) zoomBy(0.25);
        if (viewer && e.key === '-') zoomBy(-0.25);
        if (e.key === '0') reset();
        if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) e.stopPropagation();
      }}
      onPointerDown={(e) => {
        moved.current = false;
        if (!pannable || e.pointerType !== 'mouse' || e.button !== 0) return;
        const el = e.currentTarget;
        drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
        el.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const start = drag.current;
        if (!start) return;
        const dx = e.clientX - start.x,
          dy = e.clientY - start.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) moved.current = true;
        if (moved.current) e.currentTarget.scrollTo(start.left - dx, start.top - dy);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
    >
      <div
        className="diagram-surface max-w-full mx-auto"
        style={{ width: drawing.width * scale, maxWidth: 'none', height: drawing.height * scale }}
        role="img"
        aria-label={title}
        aria-description={description}
        dangerouslySetInnerHTML={{ __html: drawing.svg }}
      />
    </div>
  );
  if (expanded)
    return (
      <dialog
        ref={dialog}
        aria-label={title}
        onClose={() => {
          setZoom(null);
          onClose();
        }}
        onKeyDown={(event) => event.stopPropagation()}
        className="fixed inset-0 m-auto h-dvh max-h-none w-screen max-w-none bg-white p-2 backdrop:bg-slate-900/50"
      >
        <div className="flex h-full flex-col">
          <strong className="truncate px-3 pt-2">{title}</strong>
          {controls}
          {view}
        </div>
      </dialog>
    );
  return (
    <>
      {canvas && controls}
      {view}
      {!canvas && (fit < 1 || zoom !== null) && (
        <div className="flex items-center justify-center gap-3 text-xs text-slate-600">
          <span>{pannable ? 'Scroll to explore' : 'Overview'}</span>
          <button
            type="button"
            className="min-h-11 px-2 font-medium text-blue-700"
            onClick={() => (zoom === null ? setZoom(1) : reset())}
          >
            {zoom === null ? 'Readable size' : 'Fit diagram'}
          </button>
        </div>
      )}
    </>
  );
}
