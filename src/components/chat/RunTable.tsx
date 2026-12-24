'use client';
import { failures, type Failure } from '@/lib/agent-registry/output';
import { useState } from 'react';
export type Receipt = {
  scenario?: string;
  verdict?: string;
  direct_ms?: number;
  direct_tokens?: number;
  id: string;
  name: string;
  created_at: string;
  surface: string;
  status: string;
  step: number;
  step_status: string;
  agent_id: string;
  primary_model: string | null;
  model: string;
  fallback_reason?: string;
  failure_code?: Failure;
  finish_reason?: string;
  requested_output?: number;
  effective_output?: number;
  tokens?: number;
  cached?: number;
  written?: number;
  cost?: number;
  estimated: boolean;
  ms?: number;
};
export function RunTable({ rows }: { rows: Receipt[] }) {
  return (
    <div className="max-h-80 overflow-auto text-xs">
      <table className="w-full text-left">
        <thead>
          <tr>
            {['Started', 'Run', 'Step', 'Model used', 'Tokens · read / write', 'USD', 'Time'].map((label) => (
              <th key={label} className="p-2">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id + ':' + r.step} className="border-t">
              <td className="p-2">{new Date(r.created_at).toLocaleString()}</td>
              <td>
                {r.surface} · {r.name}
                <p>{r.status}</p>
                {r.scenario && (
                  <p>
                    {r.scenario} · {r.verdict || 'Awaiting rating'} · Direct {r.direct_tokens ?? '—'} tokens,{' '}
                    {r.direct_ms} ms
                  </p>
                )}
              </td>
              <td>
                {r.step} {r.agent_id}
                <p>{r.step_status}</p>
                {r.failure_code && <p className="text-amber-800">{failures[r.failure_code]}</p>}
                {r.finish_reason && <p>{r.finish_reason}</p>}
              </td>
              <td>
                {r.model}
                {r.fallback_reason && (
                  <p>
                    Auto from {r.primary_model} · {r.fallback_reason}
                  </p>
                )}
              </td>
              <td>
                {r.requested_output != null && (
                  <p>
                    Output cap {r.requested_output} requested / {r.effective_output ?? '—'} last call
                  </p>
                )}
                {r.tokens ?? '—'} · {r.cached ?? '—'} / {r.written ?? '—'}
              </td>
              <td>{r.cost == null ? '—' : (r.estimated ? '≈' : '') + Number(r.cost).toFixed(5)}</td>
              <td>{r.ms == null ? '—' : r.ms + ' ms'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <p>No recorded runs.</p>}
    </div>
  );
}
export function RunHistory({ thread }: { thread: string }) {
  const [rows, set] = useState<Receipt[]>();
  const [error, warn] = useState(false);
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open) {
          warn(false);
          fetch('/api/agents/runs?threadId=' + encodeURIComponent(thread), { cache: 'no-store' })
            .then((r) => r.json())
            .then((d) => {
              if (!d.rows) throw Error();
              set(d.rows);
            })
            .catch(() => warn(true));
        }
      }}
    >
      <summary className="cursor-pointer p-2 font-semibold">Run history</summary>
      {error ? 'Unavailable' : rows ? <RunTable rows={rows} /> : 'Loading…'}
    </details>
  );
}
