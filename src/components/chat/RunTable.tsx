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
  member_position?: number;
  revision?: number;
  revision_limit?: number;
  call_limit?: number;
  model_calls?: number;
  prior_calls?: number;
  requested_action?: string;
  token_limit?: number;
  run_used?: number;
  has_finding?: boolean;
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
function Findings({ thread, row }: { thread: string; row: Receipt }) {
  const [detail, set] = useState<{ reason: string; finding: string }>();
  const [error, warn] = useState(false);
  return (
    <details
      onToggle={async (e) => {
        if (!e.currentTarget.open) return;
        set(undefined);
        warn(false);
        try {
          const query = new URLSearchParams({ threadId: thread, step: String(row.step) });
          const response = await fetch('/api/agents/runs/' + encodeURIComponent(row.id) + '?' + query, {
            cache: 'no-store',
          });
          if (!response.ok) throw Error();
          set(await response.json());
        } catch {
          warn(true);
        }
      }}
    >
      <summary className="cursor-pointer underline">Review step details</summary>
      {error ? (
        'Unavailable'
      ) : !detail ? (
        'Loading…'
      ) : (
        <div className="max-h-60 min-w-56 max-w-md overflow-auto whitespace-pre-wrap break-words p-2">
          <p className="font-semibold">{detail.reason}</p>
          <p>{detail.finding}</p>
        </div>
      )}
    </details>
  );
}

export function RunTable({ rows, thread }: { rows: Receipt[]; thread?: string }) {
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
                <p>{r.status === 'needs_input' ? 'Needs input' : r.status}</p>
                {r.token_limit != null && (
                  <p>
                    Budget used {r.run_used?.toLocaleString() ?? '—'} / {r.token_limit.toLocaleString()}
                  </p>
                )}
                {r.scenario && (
                  <p>
                    {r.scenario} · {r.verdict || 'Awaiting rating'} · Direct {r.direct_tokens ?? '—'} tokens,{' '}
                    {r.direct_ms} ms
                  </p>
                )}
              </td>
              <td>
                {r.member_position ?? r.step} {r.agent_id}
                {r.revision_limit != null && (
                  <p>
                    Revision {r.revision} / {r.revision_limit}
                  </p>
                )}
                {r.call_limit != null && r.model_calls != null && (
                  <p>
                    Calls {r.model_calls + (r.prior_calls ?? 0)} / {r.call_limit} ·{' '}
                    {Math.max(0, r.call_limit - (r.prior_calls ?? 0) - r.model_calls)} left
                    {r.prior_calls ? ` (${r.model_calls} this step)` : ''}
                  </p>
                )}
                {r.requested_action && <p>{r.requested_action.replaceAll('_', ' ')}</p>}
                {thread && r.has_finding && <Findings thread={thread} row={r} />}
                <p>{r.step_status === 'needs_input' ? 'Needs input' : r.step_status}</p>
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
      {error ? 'Unavailable' : rows ? <RunTable rows={rows} thread={thread} /> : 'Loading…'}
    </details>
  );
}
