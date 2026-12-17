'use client';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';

export const DIVIDER = 8;
export const MIN_CHAT = 320;
export const MIN_ARTIFACTS = 216;

export function clampWidth(value: number, min: number, max: number) {
  return Math.max(min, Math.min(Math.round(value), max));
}

// Ignore hidden workspace routes. The last visible size is useful on return.
export function useLayoutWidth() {
  const [width, setWidth] = useState(0);
  const ref = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const measure = () => {
      if (element.clientWidth) setWidth(element.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

// Save the user's choice, never the temporary width imposed by a small window.
export function usePanelPreference(panel: 'navigation' | 'artifacts' | 'viewer') {
  const key = 'workspace-chat-width:' + panel;
  const [width, setWidth] = useState<number>();
  const [collapsed, setCollapsed] = useState(panel === 'artifacts');
  useLayoutEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || 'null');
      if (Number.isFinite(saved?.width) && saved.width > 0) setWidth(saved.width);
      if (panel !== 'viewer' && typeof saved?.collapsed === 'boolean') setCollapsed(saved.collapsed);
    } catch {
      /* Storage is optional. */
    }
  }, [key, panel]);

  function change(nextWidth?: number, hide = false) {
    setWidth(nextWidth);
    setCollapsed(hide);
    try {
      localStorage.setItem(key, JSON.stringify({ width: nextWidth, collapsed: hide }));
    } catch {
      /* Keep resizing available when storage is disabled. */
    }
  }
  return { width, collapsed, change };
}

interface Props {
  side: 'left' | 'right';
  controls: string;
  label: string;
  width: number;
  min: number;
  max: number;
  onResize: (width?: number) => void;
  onCollapse?: () => void;
}

export default function ChatSplitter({ side, controls, label, width, min, max, onResize, onCollapse }: Props) {
  const drag = useRef<{ id: number; x: number; start: number } | null>(null);
  const direction = side === 'left' ? 1 : -1;
  const collapsed = width < min;
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-controls={controls}
      aria-valuenow={width}
      aria-valuemin={Math.min(width, min)}
      aria-valuemax={max}
      aria-valuetext={collapsed ? 'Collapsed' : width + ' pixels'}
      tabIndex={0}
      title={label + ' · Drag or use arrow keys. Double-click to reset.'}
      className="group relative z-10 hidden shrink-0 touch-none select-none items-center justify-center bg-slate-100 hover:bg-blue-100 focus-visible:bg-blue-100 focus-visible:outline-blue-500 active:bg-blue-200 md:flex cursor-col-resize"
      style={{ width: DIVIDER }}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX, start: width };
      }}
      onPointerMove={(event) => {
        const current = drag.current;
        if (!current || event.pointerId !== current.id) return;
        const delta = direction * (event.clientX - current.x);
        // A short pull from the 56px rail must open it without crossing a percentage threshold.
        if (current.start < min && delta < 4) {
          if (!collapsed) onCollapse?.();
          return;
        }
        const next = Math.max(current.start, min) + delta;
        if (onCollapse && next < min - 32) onCollapse();
        else onResize(clampWidth(next, min, max));
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onDoubleClick={() => onResize()}
      onKeyDown={(event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Enter') return onResize();
        if (event.key === 'Home') return onCollapse ? onCollapse() : onResize(min);
        if (event.key === 'End') return onResize(max);
        const delta = direction * (event.key === 'ArrowRight' ? 12 : -12);
        if (delta < 0 && width <= min && onCollapse) return onCollapse();
        onResize(clampWidth(width + delta, min, max));
      }}
    >
      <span className="absolute -inset-x-1 inset-y-0" />
      <span className="h-9 w-0.5 rounded-full bg-slate-400 group-hover:bg-blue-600 group-focus-visible:bg-blue-600" />
    </div>
  );
}
