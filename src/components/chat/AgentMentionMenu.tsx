'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { User, UsersRound } from 'lucide-react';
import type { Option } from '@/lib/agent-registry/catalogue';

interface AgentMentionMenuProps {
  query: string;
  options: Option[];
  loading: boolean;
  error: string;
  onSelect: (option: Option) => void;
  onDismiss: () => void;
}

/** The @ shortcut and the picker share the same versioned, eligible choices. */
export default function AgentMentionMenu({
  query,
  options,
  loading,
  error,
  onSelect,
  onDismiss,
}: AgentMentionMenuProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const active = useRef<HTMLButtonElement>(null);
  const filtered = useMemo(() => {
    const q = query.toLowerCase();
    return options.filter((o) => o.id.toLowerCase().startsWith(q) || o.name.toLowerCase().includes(q));
  }, [options, query]);

  useEffect(() => setSelectedIndex(0), [query, options]);
  useEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, filtered]);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onDismiss();
      } else if (filtered.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        setSelectedIndex((i) => (i + delta + filtered.length) % filtered.length);
      } else if ((e.key === 'Enter' || e.key === 'Tab') && filtered[selectedIndex]) {
        e.preventDefault();
        onSelect(filtered[selectedIndex]);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [filtered, selectedIndex, onSelect, onDismiss]);

  return (
    <div
      role="group"
      aria-label="Agents and teams"
      className="absolute bottom-full left-0 z-50 mb-2 max-h-[min(40dvh,20rem)] w-full max-w-md overflow-y-auto rounded-xl border bg-white shadow-lg dark:border-gray-700 dark:bg-gray-800"
    >
      {!filtered.length && (
        <p role="status" className="p-3 text-sm text-gray-500 dark:text-gray-300">
          {loading ? 'Loading agents and teams…' : error || 'No matching agents or teams.'}
        </p>
      )}
      {filtered.map((item, i) => {
        const team = item.kind === 'team';
        const Icon = team ? UsersRound : User;
        return (
          <button
            key={item.kind + ':' + item.id}
            type="button"
            ref={selectedIndex === i ? active : undefined}
            className={
              'flex w-full items-center gap-2 px-3 py-2.5 text-left ' +
              (selectedIndex === i ? 'bg-teal-50 dark:bg-teal-900/30' : 'hover:bg-gray-50 dark:hover:bg-gray-700')
            }
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onSelect(item)}
            onMouseEnter={() => setSelectedIndex(i)}
          >
            <Icon size={16} className="shrink-0 text-teal-700 dark:text-teal-300" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-gray-900 dark:text-gray-100">{item.name}</span>
              <span className="block break-words text-xs text-gray-600 dark:text-gray-300">
                {item.description}
              </span>
            </span>
            <span className="shrink-0 rounded bg-teal-100 px-2 py-1 text-xs text-teal-900">
              {team ? 'Team' : 'Agent'}
            </span>
          </button>
        );
      })}
    </div>
  );
}
