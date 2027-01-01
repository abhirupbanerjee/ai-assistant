'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { MessageSquarePlus, Minus, Plus } from 'lucide-react';
import type { ArtifactCanvasItem } from '@/types';

interface ImageViewerProps {
  artifact: ArtifactCanvasItem;
  onAddImageComment?: () => void;
}

export default function ImageViewer(props: ImageViewerProps) {
  return <ZoomableImage key={props.artifact.downloadUrl} {...props} />;
}

function ZoomableImage({ artifact, onAddImageComment }: ImageViewerProps) {
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState(false);
  const [ratio, setRatio] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const center = useRef({ x: 0.5, y: 0.5 });

  useLayoutEffect(() => {
    const box = viewport.current!;
    const resize = new ResizeObserver(() => setSize({ width: box.clientWidth, height: box.clientHeight }));
    resize.observe(box);
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || !event.deltaY) return;
      event.preventDefault();
      setZoom((value) => Math.max(1, Math.min(8, value + (event.deltaY > 0 ? -0.25 : 0.25))));
    };
    box.addEventListener('wheel', wheel, { passive: false });
    return () => {
      resize.disconnect();
      box.removeEventListener('wheel', wheel);
    };
  }, []);

  // Resize the actual scrollable image so the top and left edges stay reachable.
  const width = Math.min(size.width, size.height * ratio) * zoom;
  useLayoutEffect(() => {
    const box = viewport.current!;
    box.scrollLeft = box.scrollWidth * center.current.x - box.clientWidth / 2;
    box.scrollTop = box.scrollHeight * center.current.y - box.clientHeight / 2;
  }, [width, size]);

  const control =
    'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-gray-100 disabled:opacity-40';
  return (
    <div className="flex h-full w-full min-w-0 flex-col bg-gray-100">
      <div
        ref={viewport}
        className="flex min-h-0 flex-1 overflow-auto overscroll-contain"
        onScroll={({ currentTarget: box }) => {
          center.current = {
            x: (box.scrollLeft + box.clientWidth / 2) / (box.scrollWidth || 1),
            y: (box.scrollTop + box.clientHeight / 2) / (box.scrollHeight || 1),
          };
        }}
      >
        {error ? (
          <p className="m-auto p-4 text-sm text-gray-600">Image unavailable</p>
        ) : (
          <img
            src={artifact.downloadUrl}
            alt={artifact.title}
            draggable={false}
            onError={() => setError(true)}
            onLoad={({ currentTarget: img }) => setRatio(img.naturalWidth / img.naturalHeight)}
            style={{ width: width || undefined, transition: 'none' }}
            className="m-auto h-auto max-w-none shrink-0 self-start bg-white"
          />
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-1 border-t bg-white px-1 py-1 text-sm text-gray-700">
        {!error && (
          <>
            <button
              type="button"
              className={control}
              aria-label="Zoom out"
              disabled={zoom <= 1}
              onClick={() => setZoom((z) => Math.max(1, z - 0.5))}
            >
              <Minus size={18} />
            </button>
            <span aria-live="polite" className="w-12 text-center tabular-nums">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              className={control}
              aria-label="Zoom in"
              disabled={zoom >= 8}
              onClick={() => setZoom((z) => Math.min(8, z + 0.5))}
            >
              <Plus size={18} />
            </button>
            <button type="button" className={control + ' px-3 text-blue-700'} onClick={() => setZoom(1)}>
              Fit
            </button>
          </>
        )}
        {onAddImageComment && (
          <button
            type="button"
            onClick={onAddImageComment}
            className={control + ' gap-2 sm:px-3'}
            aria-label="Comment on image"
            title="Comment on image"
          >
            <MessageSquarePlus size={17} />
            <span className="hidden sm:inline">Comment on image</span>
          </button>
        )}
      </div>
    </div>
  );
}
