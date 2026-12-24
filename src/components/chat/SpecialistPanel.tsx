'use client';
import { useState } from 'react';
import { useDirectory } from './SpecialistPicker';
import {
  asSelection,
  matchSuggestions,
  type Card,
  type Selection,
  type Surface,
} from '@/lib/agent-registry/catalogue';
export function SpecialistSelect({
  surface,
  thread,
  selected,
  onChange,
  text = '',
}: {
  surface: Surface;
  thread?: string;
  selected?: Selection;
  onChange: (s?: Selection) => void;
  text?: string;
}) {
  const { options, rules, error } = useDirectory(surface, thread);
  const key = (o: Selection) => o.kind + ':' + o.id + ':' + o.version;
  const option = options.find((o) => selected && key(o) === key(selected));
  const suggestion = matchSuggestions(text, options, rules)[0];
  if (!options.length && !selected) return null;
  return (
    <div className="space-y-2 sm:col-span-2">
      <label>
        {surface === 'champ' ? 'Analyze confirmed changes with an agent or team' : 'Choose an agent or team'}
        <select
          className="block w-full rounded-lg border bg-white p-2"
          value={selected ? key(selected) : ''}
          onChange={(e) => {
            const o = options.find((o) => key(o) === e.target.value);
            onChange(o ? asSelection(o) : undefined);
          }}
        >
          <option value="">No agent or team</option>
          {selected && !option && <option value={key(selected)}>Unavailable · choose again</option>}
          {(['agent', 'team'] as const).map((kind) => {
            const items = options.filter((o) => o.kind === kind);
            return items.length ? (
              <optgroup key={kind} label={kind === 'team' ? 'Teams' : 'Agents'}>
                {items.map((o) => (
                  <option key={key(o)} value={key(o)}>
                    {o.name}
                  </option>
                ))}
              </optgroup>
            ) : null;
          })}
        </select>
      </label>
      {suggestion && !selected && (
        <button
          type="button"
          className="rounded border px-3 py-1 text-teal-800"
          onClick={() => onChange(asSelection(suggestion))}
        >
          Suggested {suggestion.kind} · {suggestion.name}
        </button>
      )}
      {option && (
        <p>
          {option.description} · {option.models.join(' → ')} · Up to {option.maxTokens.toLocaleString()}{' '}
          additional tokens{' '}
          {surface === 'champ' &&
            'per changed report, billed separately from page checks. No analysis on baseline, partial or unchanged reports.'}
          {option.kind === 'team' && <> Revision limit {option.maxRevisions ?? 0}.</>}
        </p>
      )}
      {error && <p>{error}</p>}
    </div>
  );
}
export default function SpecialistPanel({
  surface,
  target,
  onUse,
  initial = '',
}: {
  surface: 'dev' | 'sites';
  target: object;
  initial?: string;
  onUse: (result: string) => void;
}) {
  const [selected, choose] = useState<Selection>();
  const [question, ask] = useState(
    initial || 'Review this draft and propose changes for the next private preview.',
  );
  const [busy, lock] = useState(false);
  const [error, warn] = useState('');
  const [result, set] = useState<{ cards: Card[]; changes?: string[]; task: string }>();
  const dev = surface === 'dev';
  async function run() {
    lock(true);
    warn('');
    try {
      const task = question.trim();
      const response = await fetch('/api/agents/assist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          surface,
          selection: selected,
          target,
          requestId: crypto.randomUUID(),
          task: dev ? undefined : task,
        }),
      });
      const body = await response.json();
      if (!response.ok) throw Error(body.error);
      set({ ...body, task });
      ask('');
    } catch (e) {
      warn((e as Error).message || 'Review unavailable.');
    } finally {
      lock(false);
    }
  }
  return (
    <fieldset disabled={busy} className="space-y-2 text-sm text-slate-800">
      <SpecialistSelect
        surface={surface}
        selected={selected}
        onChange={(s) => {
          choose(s);
          set(undefined);
        }}
        text={dev ? 'code review' : question}
      />
      {selected && (
        <>
          {dev ? (
            <p>
              Only standard findings, line references and counts go to the model. Your source, path and change
              objective stay local.
            </p>
          ) : (
            <label>
              Review question or selected feedback
              <textarea
                className="block w-full rounded-lg border p-2"
                value={question}
                maxLength={5000}
                onChange={(e) => ask(e.target.value)}
              />
              Includes the saved brief, plan, design, changed filenames and preview check status.
            </label>
          )}
          <button
            type="button"
            className="rounded-lg bg-teal-800 px-3 py-2 text-white disabled:opacity-50"
            disabled={!dev && !question.trim()}
            onClick={() => void run()}
          >
            {busy ? 'Reviewing…' : 'Run review'}
          </button>
          {error && <p role="alert">{error}</p>}
          {result && (
            <div className="space-y-2 rounded-xl bg-slate-50 p-3">
              {result.changes && (
                <details>
                  <summary>Changes from live · {result.changes.length}</summary>
                  {result.changes.map((c) => (
                    <p key={c}>{c}</p>
                  ))}
                </details>
              )}
              {result.cards.map((c) => (
                <article key={c.agentId}>
                  <b>{c.agentName}</b>
                  <p className="whitespace-pre-wrap break-words">{c.artifact.content}</p>
                  <button
                    type="button"
                    className="my-2 rounded border bg-white px-3 py-2"
                    onClick={() =>
                      onUse(
                        (dev ? '' : result.task + '\n') +
                          c.agentName +
                          ' (review suggestion)\n' +
                          c.artifact.content,
                      )
                    }
                  >
                    {dev ? 'Add to change plan' : 'Review in chat'}
                  </button>
                </article>
              ))}
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}
