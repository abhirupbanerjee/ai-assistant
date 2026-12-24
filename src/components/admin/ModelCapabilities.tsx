'use client';

import { useState } from 'react';

export type RegistryModel = {
  id: string;
  name: string;
  tier: string;
  catalog: string | null;
  legacy: string | null;
  tools: boolean;
  isDefault: boolean;
  maxOutput?: number | null;
  maxInput?: number | null;
  override?: number;
};
export type Classification = { id: string; catalog: string | null; legacy: string | null; tier: string };
const labels: Record<string, string> = {
  unclassified: 'Unclassified',
  swarm_limited: 'Limited',
  swarm_full: 'Full',
};

export default function ModelCapabilities({
  models,
  canEdit,
  save,
  busy,
}: {
  models: RegistryModel[];
  canEdit: boolean;
  save: (changes: Classification[]) => Promise<boolean>;
  busy: boolean;
}) {
  const [pending, set] = useState<Record<string, Classification>>({});
  const edits = Object.values(pending);
  return (
    <fieldset disabled={busy} className="min-w-0 space-y-3 rounded-xl border p-4">
      <legend className="px-1 font-semibold">Model capabilities</legend>
      <p>
        These settings apply to all workspaces and organizations. They control which roles a model can perform in a
        team, including during Auto fallback. Individual agents can use any compatible route.
      </p>
      <div className="grid gap-2 sm:grid-cols-3">
        {[
          ['Full', 'All roles, including planning and review.'],
          ['Limited', 'Execution, research and presentation only.'],
          ['Unclassified', 'Individual agents only.'],
        ].map(([title, message]) => (
          <div key={title} className="rounded-lg bg-slate-50 p-3">
            <strong className="block">{title}</strong>
            {message}
          </div>
        ))}
      </div>
      <p>
        Only classify models validated for the selected roles. Tool support, credentials, workspace permissions and
        Swarm Control still apply.
      </p>
      {!canEdit && <p>Only a super admin can change capability tiers.</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr>
              {['Active model', 'Tool support', 'Current tier', 'Team eligibility'].map((s) => (
                <th scope="col" key={s} className="p-2">
                  {s}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {models.map(({ id, name, catalog, legacy, tier, tools, isDefault }) => {
              const mismatch = catalog !== null && legacy !== null && catalog !== legacy;
              return (
                <tr key={id} className={'border-t ' + (pending[id] ? 'bg-teal-50' : '')}>
                  <th scope="row" className="p-2 font-medium">
                    {name || id}
                    {isDefault && ' · Default'}
                    {name && name !== id && <small className="block">{id}</small>}
                    {mismatch && (
                      <span className="block text-amber-800">
                        Catalogue {labels[catalog]} · Legacy {labels[legacy]}. Choose a tier to align both.
                      </span>
                    )}
                  </th>
                  <td className="p-2">{tools ? 'Yes' : 'No'}</td>
                  <td className="p-2">{labels[tier]}</td>
                  <td className="p-2">
                    <select
                      className="w-full rounded-lg border bg-white p-2"
                      aria-label={'Tier for ' + id}
                      disabled={!canEdit}
                      value={pending[id]?.tier ?? (mismatch ? '' : tier)}
                      onChange={(e) => {
                        const choice = e.target.value;
                        const next = { ...pending };
                        if (choice && (mismatch || choice !== tier))
                          next[id] = { id, catalog, legacy, tier: choice };
                        else delete next[id];
                        set(next);
                      }}
                    >
                      {mismatch && <option value="">Choose tier</option>}
                      {Object.entries(labels).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {canEdit && (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="rounded-lg bg-teal-800 px-4 py-2 font-semibold text-white disabled:opacity-50"
            disabled={!edits.length}
            onClick={async () => {
              if (await save(edits)) set({});
            }}
          >
            Save classifications
          </button>
          <button
            type="button"
            className="rounded-lg border px-3 py-2 disabled:opacity-50"
            disabled={!edits.length}
            onClick={() => set({})}
          >
            Discard edits
          </button>
          <span>{edits.length} pending</span>
        </div>
      )}
    </fieldset>
  );
}
