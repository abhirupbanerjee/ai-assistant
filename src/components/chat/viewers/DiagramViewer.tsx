'use client';

import { useState } from 'react';
import type { ArtifactCanvasItem } from '@/types';
import MermaidDiagram from '@/components/markdown/MermaidDiagram';

export default function DiagramViewer({ artifact }: { artifact: ArtifactCanvasItem }) {
  const [mode, setMode] = useState<'Preview' | 'Source' | 'Split'>('Preview');
  const code = artifact.mermaidCode || '';
  return (
    <div className="diagram-viewer flex h-full min-h-0 min-w-0 flex-col bg-white">
      <div className="flex shrink-0 flex-wrap gap-1 border-b px-2 text-sm">
        {(['Preview', 'Source', 'Split'] as const).map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={mode === name}
            onClick={() => setMode(name)}
            className="min-h-11 rounded-lg px-3 text-slate-600 hover:bg-slate-50 aria-pressed:bg-slate-100 aria-pressed:text-slate-900"
          >
            {name}
          </button>
        ))}
      </div>
      <div
        className={`grid min-h-0 min-w-0 flex-1 ${mode === 'Split' ? 'diagram-split grid-rows-2' : 'grid-rows-1'}`}
      >
        {mode !== 'Source' && (
          <MermaidDiagram
            key={artifact.artifactId}
            title={artifact.title}
            code={code}
            canvas
            preserveDirection={!!artifact.diagramDirection}
          />
        )}
        {mode !== 'Preview' && (
          <pre
            data-mode="source"
            className="m-0 min-h-0 min-w-0 overflow-auto border bg-slate-50 p-3 text-xs"
          >
            <code>{code}</code>
          </pre>
        )}
      </div>
    </div>
  );
}
