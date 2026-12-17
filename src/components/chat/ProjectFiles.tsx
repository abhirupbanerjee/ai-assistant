'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';

type Entry = { name: string; chat?: string; version?: number; file?: string };
type Panel = { name: string; id: string; files: Entry[] };

export default function ProjectFiles({ thread }: { thread: string }) {
  const [panel, set] = useState<Panel | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      try {
        const response = await fetch('/api/projects?panel=' + encodeURIComponent(thread), {
          cache: 'no-store',
          signal: controller.signal,
        });
        const payload = response.ok ? await response.json() : null;
        if (!controller.signal.aborted) set(payload);
      } catch {
        if (!controller.signal.aborted) set(null);
      }
    }
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      controller.abort();
      window.removeEventListener('focus', refresh);
    };
  }, [thread]);
  return (
    <div className="border-b px-4 py-3 text-sm">
      <Link className="text-blue-700 hover:underline" href={'/projects?thread=' + encodeURIComponent(thread)}>
        {panel ? panel.name + ' · Manage project' : 'Link chats and project files'}
      </Link>
      {panel && (
        <details className="mt-2">
          <summary className="cursor-pointer text-slate-700">Project sources ({panel.files.length})</summary>
          <ul className="max-h-64 space-y-2 overflow-auto py-2">
            {panel.files.map((f, i) => (
              <li key={i} className="break-all">
                {f.file ? (
                  <a
                    href={'/api/projects?id=' + panel.id + '&file=' + f.file}
                    className="text-blue-700 hover:underline"
                  >
                    {f.name} · v{f.version}
                  </a>
                ) : (
                  <>
                    {f.name}
                    <div className="text-xs text-slate-500">{f.chat}</div>
                  </>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
