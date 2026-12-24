'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RunHistory } from './RunTable';
import { UsersRound, X } from 'lucide-react';
import {
  asSelection,
  assigned,
  mentionIds,
  matchSuggestions,
  type Selection,
  type Option,
  type Surface,
} from '@/lib/agent-registry/catalogue';

type Catalogue = { options: Option[]; rules: Record<string, string> };
export function useDirectory(surface: Surface, threadId?: string | null, category?: number) {
  const [data, set] = useState<Catalogue>({ options: [], rules: {} });
  const [loading, setLoading] = useState(true);
  const [error, warn] = useState('');
  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({ surface });
    if (threadId) params.set('threadId', threadId);
    if (category) params.set('categoryId', String(category));
    set({ options: [], rules: {} });
    setLoading(true);
    warn('');
    fetch('/api/chat/agents?' + params, { cache: 'no-store' })
      .then((r) => r.json())
      .then((result) => {
        if (!active) return;
        if (Array.isArray(result.options)) set(result);
        else warn(result.error || 'No agents or teams available.');
      })
      .catch(() => {
        if (active) warn('Agents and teams are unavailable.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [surface, threadId, category]);
  return { ...data, error, loading };
}

export function useSpecialists(
  message: string,
  thread: string | null,
  category?: number,
  disabled = false,
  editMessage?: (text: string) => void,
) {
  const { options, rules, error, loading } = useDirectory('chat', thread, category);
  const [open, toggle] = useState(false);
  const [chosen, choose] = useState<Selection>();
  const [query, search] = useState('');
  // Lazy settings panels can replay layout effects without a real scope change.
  const previousScope = useRef({ thread, disabled });
  useLayoutEffect(() => {
    if (previousScope.current.thread === thread && previousScope.current.disabled === disabled) return;
    previousScope.current = { thread, disabled };
    choose(undefined);
    toggle(false);
    search('');
  }, [thread, disabled]);
  const mentions = mentionIds(message, new Set(options.flatMap((o) => o.members.map((id) => id.toLowerCase()))));
  let selected: Option | undefined;
  let problem = '';
  try {
    selected = assigned(chosen, mentions, options);
  } catch (e) {
    problem = (e as Error).message;
  }
  const suggestions =
    mentions.length > 1
      ? options.filter(
          (o) => o.kind === 'team' && o.members.map((id) => id.toLowerCase()).join(' ') === mentions.join(' '),
        )
      : matchSuggestions(message, options, rules);
  const pick = (o: Option) => {
    choose(asSelection(o));
    toggle(false);
    search('');
  };
  const clear = () => {
    choose(undefined);
    toggle(false);
    search('');
  };
  const picker = disabled ? (
    mentions.length ? (
      <p role="alert">Remove agent mentions to send with these chat settings.</p>
    ) : null
  ) : (
    <div className="my-1 min-w-0 text-xs text-slate-700 dark:text-slate-200">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => toggle(!open)}
          className={
            'inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 font-medium hover:bg-teal-50 hover:text-teal-900 ' +
            (selected ? 'border-teal-200 bg-teal-50 text-teal-900' : 'border-slate-300')
          }
        >
          <UsersRound size={14} />
          {selected ? (selected.kind === 'team' ? '@ Team · ' : '@ Agent · ') + selected.name : 'Agents & teams'}
        </button>
        {(chosen || (mentions.length > 0 && editMessage)) && (
          <button
            type="button"
            onClick={() => {
              clear();
              if (mentions.length)
                editMessage?.(
                  message
                    .replace(/(^|\s)@([a-z0-9_-]+)/gi, (token, space, id) =>
                      mentions.includes(id.toLowerCase()) ? space : token,
                    )
                    .trimStart(),
                );
            }}
            className="inline-flex items-center gap-1"
          >
            <X size={14} />
            Clear selection
          </button>
        )}
        {!open && !selected && suggestions[0] && (
          <button
            type="button"
            onClick={() => pick(suggestions[0])}
            className="rounded-full bg-teal-50 px-3 py-2 font-medium text-teal-900"
          >
            Suggested {suggestions[0].kind} · {suggestions[0].name}
          </button>
        )}
      </div>
      {selected && (
        <p className="my-1 break-words">
          {selected.description} · {selected.models.join(' → ')} · Up to {selected.maxTokens.toLocaleString()}{' '}
          additional tokens. {selected.kind === 'team' && <>Revision limit {selected.maxRevisions ?? 0}. </>}
          Runs on send.
        </p>
      )}
      {problem && (
        <p role="alert" className="py-1 text-amber-700">
          {problem}
        </p>
      )}
      {open && (
        <div className="my-2 rounded-xl border bg-white p-3 text-slate-800 shadow-sm">
          <p className="mb-2">
            Choose one agent or a team that works in order. Type / in your message to add a command.
          </p>
          <input
            aria-label="Search agents and teams"
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault();
            }}
            placeholder="Search agents and teams"
            className="mb-2 w-full rounded-lg border p-2"
          />
          <div className="max-h-[min(36dvh,18rem)] overflow-y-auto">
            {thread && <RunHistory key={thread} thread={thread} />}
            {loading ? 'Loading agents and teams…' : error || (!options.length && 'No eligible agents or teams.')}
            {['agent', 'team']
              .filter((kind) => options.some((o) => o.kind === kind))
              .map((kind) => (
                <div key={kind}>
                  <p className="px-2 py-1 font-semibold text-teal-800">{kind === 'team' ? 'Teams' : 'Agents'}</p>
                  {options
                    .filter(
                      (o) =>
                        o.kind === kind &&
                        (o.name + ' ' + o.description).toLowerCase().includes(query.toLowerCase()),
                    )
                    .map((o) => (
                      <button
                        key={o.id}
                        type="button"
                        className="block w-full rounded-lg p-2 text-left hover:bg-slate-100"
                        onClick={() => pick(o)}
                      >
                        <strong>{o.name}</strong> · {o.maxTokens.toLocaleString()} tokens max
                        <span className="block break-words text-slate-600">{o.description}</span>
                      </button>
                    ))}
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
  const expanded = !!(open || selected || problem || suggestions[0] || mentions.length);
  const trigger =
    !disabled && options.length > 0 && !expanded ? (
      <button
        type="button"
        aria-label="Agents & teams"
        title="Agents & teams"
        onClick={() => toggle(true)}
        className="grid size-10 shrink-0 place-items-center rounded-full text-slate-600 hover:bg-teal-50 hover:text-teal-900"
      >
        <UsersRound size={18} />
      </button>
    ) : null;
  return {
    trigger,
    menu: { options, loading, error },
    pick,
    expanded,
    chosen,
    restore: choose,
    picker,
    clear,
    problem: disabled ? !!mentions.length : !!problem,
    selection: selected && !disabled ? asSelection(selected) : undefined,
  };
}

export function commandKeys(message: string, known: Set<string>, limit: number) {
  const keys = [...message.matchAll(/(?:^|\s)\/([a-z0-9_-]+)/gi)]
    .map((m) => m[1].toLowerCase())
    .filter((k) => known.has(k));
  return Array.from(new Set(keys)).slice(0, limit);
}
export function CommandChips({
  commands,
  message,
  edit,
}: {
  commands: string[];
  message: string;
  edit: (s: string) => void;
}) {
  if (!commands.length) return null;
  return (
    <div className="my-1 flex flex-wrap items-center gap-2 text-xs">
      {commands.map((key) => (
        <button
          key={key}
          type="button"
          aria-label={'Remove command /' + key}
          className="inline-flex min-h-8 items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 font-medium text-indigo-900"
          onClick={() =>
            edit(
              message
                .replace(/(^|\s)\/([a-z0-9_-]+)/gi, (token, space, id) =>
                  id.toLowerCase() === key ? space : token,
                )
                .trimStart(),
            )
          }
        >
          <span>Command · /{key}</span>
          <X size={13} />
        </button>
      ))}
    </div>
  );
}
