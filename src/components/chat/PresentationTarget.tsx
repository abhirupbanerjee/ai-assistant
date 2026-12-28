'use client';
import type { ThreadOutputItem } from '@/types';
import type { DeckLabel } from '@/lib/pptxgen/selection';

export function chooseDeck(thread: string | null, output: string, repair?: number[]) {
  if (thread)
    window.dispatchEvent(
      new CustomEvent('chat:revise-presentation', { detail: { thread, output: Number(output), repair } }),
    );
}
export function PresentationTarget({
  outputs,
  selected,
  onChange,
  required,
}: {
  outputs: ThreadOutputItem[];
  selected?: DeckLabel;
  onChange: (value?: DeckLabel) => void;
  required: boolean;
}) {
  const choices = outputs.filter((o) => o.presentation?.editable);
  if (!choices.length && !selected) return null;
  const active = choices.find((o) => o.presentation?.revision === selected?.revision);
  const stale = selected && (!active || active.presentation?.head !== selected.head);
  return (
    <div className="mb-1 flex min-w-0 items-center gap-2 rounded-lg bg-slate-50 px-3 py-1 text-xs">
      <label className="flex min-w-0 grow items-center gap-2">
        <span className="shrink-0 font-semibold text-slate-700">{required ? 'Revise' : 'PowerPoint'}</span>
        <select
          aria-label="Presentation to revise"
          value={selected?.revision ?? ''}
          onChange={(e) =>
            onChange(choices.find((o) => o.presentation?.revision === e.target.value)?.presentation)
          }
          className="min-h-9 min-w-0 grow truncate bg-transparent text-slate-800"
        >
          <option value="">{required ? 'Select a presentation' : 'Revise a presentation…'}</option>
          {choices.map((o) => (
            <option key={o.id} value={o.presentation!.revision}>
              {o.filename} · v{o.presentation!.ordinal} · {o.presentation!.disposition} ·{' '}
              {new Date(o.createdAt).toLocaleString()}
            </option>
          ))}
        </select>
      </label>
      {stale && <span role="alert">Version changed. Select again.</span>}
      {selected && (
        <button
          type="button"
          className="min-h-9 px-2 text-blue-700"
          aria-label="Clear presentation selection"
          onClick={() => onChange()}
        >
          Clear
        </button>
      )}
    </div>
  );
}
