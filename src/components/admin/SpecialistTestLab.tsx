'use client';
import { useState } from 'react';
import { SpecialistSelect } from '@/components/chat/SpecialistPanel';
import { RunTable, type Receipt } from '@/components/chat/RunTable';
import type { Selection, Card } from '@/lib/agent-registry/catalogue';
import { scenarios } from '@/lib/agent-registry/scenarios';

export default function TestLab() {
  const [scenario, pick] = useState(scenarios[0]);
  const [selection, choose] = useState<Selection>();
  const [busy, lock] = useState(false);
  const [message, tell] = useState('');
  const [result, set] = useState<{
    runId: string;
    cards: Card[];
    model: string;
    direct: string;
    ms: number;
    tokens: number | null;
    rows: Receipt[];
  }>();
  async function submit(verdict?: string) {
    lock(true);
    tell('');
    try {
      const response = await fetch('/api/admin/agent-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          verdict
            ? { verdict, runId: result?.runId }
            : { scenario: scenario.name, selection, approved: true, requestId: crypto.randomUUID() },
        ),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error);
      if (verdict) tell('Rating saved.');
      else {
        const history = await fetch('/api/agents/runs/' + data.runId, { cache: 'no-store' }).then((r) => r.json());
        set({ ...data, rows: history.rows ?? [] });
      }
    } catch (e) {
      tell((e as Error).message);
    } finally {
      lock(false);
    }
  }
  return (
    <fieldset disabled={busy} className="space-y-3">
      <h3 className="font-bold">Compare an agent or team with a direct answer</h3>
      <label>
        Test case
        <select
          className="block w-full rounded-lg border p-2"
          value={scenario.name}
          onChange={(e) => {
            pick(scenarios.find((s) => s.name === e.target.value)!);
            set(undefined);
          }}
        >
          {scenarios.map((s) => (
            <option key={s.name}>{s.name}</option>
          ))}
        </select>
      </label>
      <p>
        {scenario.evidence} {scenario.task}
      </p>
      <SpecialistSelect
        surface="chat"
        selected={selection}
        onChange={(s) => {
          choose(s);
          set(undefined);
        }}
      />
      <p>
        Uses synthetic evidence only. Tools are off. The direct answer uses the first step’s actual model and up to
        4,096 additional output tokens. Both calls incur provider charges. No chat or deliverable is created.
      </p>
      <button
        disabled={!selection}
        className="rounded bg-teal-800 px-3 py-2 text-white disabled:opacity-40"
        onClick={() => void submit()}
      >
        Run paid comparison
      </button>
      {busy && <p>Working…</p>}
      {message && <p role="status">{message}</p>}
      {result && (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <article>
              <b>
                Direct · {result.model} · {result.ms} ms · {result.tokens ?? 'Unreported'} tokens
              </b>
              <p className="whitespace-pre-wrap">{result.direct}</p>
            </article>
            <article>
              {result.cards.map((c) => (
                <div key={c.agentId}>
                  <b>{c.agentName}</b>
                  <p className="whitespace-pre-wrap">{c.artifact.content}</p>
                </div>
              ))}
            </article>
          </div>
          <RunTable rows={result.rows} />
          <div className="flex flex-wrap gap-2">
            Which result would you accept?
            {['direct', 'assisted', 'tie', 'reject'].map((v) => (
              <button className="rounded border px-2 capitalize" key={v} onClick={() => void submit(v)}>
                {v}
              </button>
            ))}
          </div>
        </>
      )}
    </fieldset>
  );
}
