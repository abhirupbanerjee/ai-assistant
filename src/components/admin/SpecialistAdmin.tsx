'use client';
import ModelCapabilities, { type RegistryModel, type Classification } from './ModelCapabilities';
import { useEffect, useRef, useState } from 'react';
import SlashCommandsTab from './SlashCommandsTab';
import TestLab from './SpecialistTestLab';
import AgentRegistryTab from './AgentRegistryTab';
import {
  DEFAULT_OUTPUT,
  MAX_OUTPUT,
  PROPOSAL_OUTPUT,
  outputCeiling,
  proposalMembers,
} from '@/lib/agent-registry/output';
import {
  DEFAULT_TEAM_TOKENS,
  DEFAULT_INITIAL_CALLS,
  DEFAULT_REVISION_CALLS,
  MAX_INITIAL_CALLS,
  MAX_REVISION_CALLS,
  validInitialCalls,
  validRevisionCalls,
  memberCallLimit,
  effectiveTeamBudget,
  validTeamBudget,
  TEAM_TOKEN_RANGE,
  MAX_REVISIONS,
  MAX_TEAM_TOKENS,
  MIN_TEAM_TOKENS,
  surfaces,
  type Surface,
} from '@/lib/agent-registry/catalogue';
import type { Member, Team } from '@/lib/agent-registry/directory';
import { RunTable, type Receipt } from '@/components/chat/RunTable';

type Agent = Member & { model?: string; tier?: string; modelSource: string };
type Data = {
  models: RegistryModel[];
  canClassify: boolean;
  teamsEnabled: boolean;
  champEnabled: boolean;
  agents: Agent[];
  teams: Team[];
  rules: Record<string, string>;
};
type Draft = {
  kind: 'team' | 'agent';
  id: string;
  name: string;
  version: number | string;
  surfaces: Surface[];
  keywords: string;
  published?: boolean;
  members?: string[];
  maxRevisions?: number;
  runTokens?: number;
  initialCalls?: number;
  revisionCalls?: number;
  description?: string;
  maxTokens?: number;
  outputTokens?: number | null;
  modelId?: string | null;
  autoFallback?: boolean;
};
const field = 'block w-full rounded-lg border p-2 text-sm bg-white';
const button = 'rounded-lg border px-3 py-2 font-medium hover:bg-teal-50 disabled:opacity-50';
const budgetPresets = [128_000, 250_000, DEFAULT_TEAM_TOKENS, 1_000_000, MAX_TEAM_TOKENS];

function TeamBudgetPreview({
  agents,
  members,
  configured,
  compact = false,
}: {
  agents: Agent[];
  members: string[];
  configured: number;
  compact?: boolean;
}) {
  const selected = members.flatMap((id) => agents.filter((a) => a.id === id));
  const ready = selected.length === members.length && new Set(members).size === members.length;
  const effective = ready ? effectiveTeamBudget(configured, selected) : undefined;
  return (
    <div className="text-xs text-slate-600" aria-live={compact ? undefined : 'polite'}>
      <span>
        Configured {configured.toLocaleString()} · Effective {effective?.toLocaleString() ?? '—'} tokens per
        run
      </span>
      {!compact &&
        (effective === undefined ? (
          <p>Choose distinct agents to see the effective budget.</p>
        ) : (
          effective < configured && (
            <p className="mt-1 text-amber-800">
              Member limits cap this team at {effective.toLocaleString()} tokens.{' '}
              {selected.map((a) => a.name + ' ' + a.max_tokens.toLocaleString()).join(' + ')}. Changing an
              agent’s allowance affects every team that uses it.
            </p>
          )
        ))}
    </div>
  );
}

const sections = [
  'Overview',
  'Agents',
  'Teams',
  'Model capabilities',
  'Commands',
  'Usage',
  'Model & prompt editor',
  'Test lab',
];
type ProposalUpdate = { kind: 'proposal-output'; versions: string[] };
function OutputPreview({
  data,
  agent,
  value,
  step,
  model,
}: {
  data: Data;
  agent: string;
  value: number;
  step: number;
  model?: string | null;
}) {
  const bound = data.models.find((m) => (model ? m.id === model : m.isDefault));
  const effective = Math.min(
    outputCeiling(step, value, bound?.override),
    bound?.maxOutput || 8192,
    Math.max(1, Math.floor(((bound?.maxInput || 128000) - 512) / 2)),
  );
  const teams = data.teams.filter((t) => t.members.includes(agent)).map((t) => t.name);
  return (
    <div className="space-y-1 text-xs text-slate-600">
      <p className={effective < value ? 'font-semibold text-amber-800' : ''}>
        {bound ? (
          <>
            Up to {effective.toLocaleString('en-US')} output tokens per call on {bound.name}.
            {effective < value && ' Limited by the step budget, model or administrator override.'}
          </>
        ) : (
          'The effective ceiling depends on the model selected at runtime.'
        )}
      </p>
      <p>Shared teams — {teams.join(', ') || 'None'}</p>
    </div>
  );
}
async function api(
  url: string,
  body?: Draft | ProposalUpdate | { kind: 'capabilities'; changes: Classification[] },
) {
  const resp = await fetch('/api/admin/' + url, {
    cache: 'no-store',
    ...(body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  });
  const data = await resp.json();
  if (!resp.ok) throw Error(data.error || 'Unavailable');
  return data;
}
export default function SpecialistAdmin() {
  const [page, show] = useState(sections[0]);
  const [data, set] = useState<Data>();
  const [draft, edit] = useState<Draft>();
  const [recent, setRecent] = useState<
    {
      last_message: string;
      legacy: boolean;
      runs: number;
      completed: number;
      delivered: number;
      names: string[];
    }[]
  >([]);
  const [rows, history] = useState<Receipt[]>([]);
  const [message, tell] = useState('');
  const [saving, lock] = useState(false);
  const [query, search] = useState('');
  const request = useRef(0);
  const [loading, load] = useState(true);
  async function refresh() {
    const id = ++request.current;
    load(true);
    try {
      const [registry, usage] = await Promise.all([api('agent-teams'), api('agent-usage')]);
      if (id !== request.current) return;
      set(registry);
      history(usage.rows);
      setRecent(usage.recent ?? []);
    } catch {
      if (id === request.current) tell('Some registry data could not be loaded. Refresh the page.');
    } finally {
      if (id === request.current) load(false);
    }
  }
  async function classify(changes: Classification[]) {
    lock(true);
    tell('');
    try {
      await api('agent-teams', { kind: 'capabilities', changes });
      tell('Classifications saved. Reopen existing team selections to see the updated models.');
      await refresh();
      return true;
    } catch (e) {
      tell((e as Error).message || 'Unable to save classifications.');
      return false;
    } finally {
      lock(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, [page]);
  async function save() {
    if (!draft) return;
    lock(true);
    tell('');
    try {
      await api('agent-teams', draft);
      edit(undefined);
      tell('Saved. Existing selections must be refreshed.');
      await refresh();
    } catch (e) {
      tell((e as Error).message);
    } finally {
      lock(false);
    }
  }
  const members = proposalMembers.flatMap((id) => data?.agents.filter((a) => a.id === id) ?? []);
  async function applyProposal() {
    lock(true);
    tell('');
    try {
      await api('agent-teams', { kind: 'proposal-output', versions: members.map((a) => a.version) });
      tell('All four output limits saved. Refresh shared team selections and scheduled briefs.');
      await refresh();
    } catch (e) {
      tell((e as Error).message || 'Unable to save output limits.');
    } finally {
      lock(false);
    }
  }
  function change(patch: Partial<Draft>) {
    if (draft) edit({ ...draft, ...patch });
  }
  function assign(a: Agent) {
    show('Agents');
    tell('');
    edit({
      id: a.id,
      version: a.version,
      name: a.name,
      description: a.description,
      surfaces: a.surfaces,
      kind: 'agent',
      keywords: data?.rules['agent:' + a.id] ?? '',
      modelId: a.model_id,
      maxTokens: a.max_tokens,
      outputTokens: a.output_tokens ?? null,
      autoFallback: a.auto_fallback,
    });
  }
  return (
    <section className="min-w-0 space-y-4 rounded-xl border bg-white p-4 text-sm text-slate-800">
      <header>
        <h2 className="text-xl font-bold">Agent Registry</h2>
        <p className="mt-1 text-slate-600">
          Agents perform individual tasks. Teams run agents in order. Commands request a tool or output
          format.
        </p>
      </header>
      <nav className="flex flex-wrap gap-2">
        {sections.map((s) => (
          <button
            key={s}
            disabled={saving}
            aria-pressed={page === s}
            className={page === s ? 'rounded-lg bg-teal-800 px-3 py-2 font-medium text-white' : button}
            onClick={() => {
              show(s);
              edit(undefined);
              tell('');
              search('');
            }}
          >
            {s}
          </button>
        ))}
      </nav>
      {message && <p role="status">{message}</p>}
      {loading && <p role="status">Refreshing registry…</p>}
      {data && ['Overview', 'Teams', 'Model capabilities'].includes(page) && (
        <div className="space-y-1 rounded-xl border bg-slate-50 p-3">
          <p>
            Deployment switches · Teams {data.teamsEnabled ? 'on' : 'off'} · Champ analysis{' '}
            {data.champEnabled ? 'on' : 'off'}
          </p>
          <p>
            {data.models.filter((m) => m.tier === 'swarm_full').length} full ·{' '}
            {data.models.filter((m) => m.tier === 'swarm_limited').length} limited ·{' '}
            {data.models.filter((m) => m.tier === 'unclassified').length} unclassified
          </p>
          {!data.models.some((m) => m.tier === 'swarm_full') && (
            <p className="text-amber-900">
              Teams with a planner or reviewer need a Full model. Check Model capabilities.
            </p>
          )}
        </div>
      )}
      {page === 'Model capabilities' ? (
        data && (
          <ModelCapabilities
            models={data.models}
            canEdit={data.canClassify}
            save={classify}
            busy={saving || loading}
          />
        )
      ) : page === 'Commands' ? (
        <SlashCommandsTab />
      ) : page === 'Model & prompt editor' ? (
        <AgentRegistryTab />
      ) : page === 'Test lab' ? (
        <TestLab />
      ) : (
        data && (
          <>
            {page === 'Overview' && recent.length > 0 && (
              <details className="rounded-xl border p-3">
                <summary className="cursor-pointer font-semibold">
                  My last {recent.length} chats · {recent.filter((c) => c.runs > 0).length} with recorded
                  agent or team runs
                </summary>
                <p className="my-2">
                  Ordered by your most recent request in this organization. Older chats may predate tracking.
                  A linked answer contains a saved run receipt.
                </p>
                {recent.map((c, i) => (
                  <div className="border-t py-2" key={i}>
                    {i + 1}. {new Date(c.last_message).toLocaleString()} ·{' '}
                    {c.runs
                      ? c.names.join(', ') +
                        ' · ' +
                        c.completed +
                        '/' +
                        c.runs +
                        ' completed · ' +
                        c.delivered +
                        ' linked answers'
                      : c.legacy
                        ? 'Predates tracking'
                        : 'No recorded run'}
                  </div>
                ))}
              </details>
            )}
            {page === 'Overview' && (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {[
                  ['Enabled agents', data.agents.filter((a) => a.enabled).length],
                  ['Published teams', data.teams.filter((t) => t.published && !t.pilot).length],
                  ['Runs · 30 days', new Set(rows.map((r) => r.id)).size],
                  ['Recorded cost', '$' + rows.reduce((n, r) => n + (r.cost ?? 0), 0).toFixed(4)],
                ].map(([label, n]) => (
                  <div key={label} className="rounded-xl bg-slate-50 p-4">
                    {label}
                    <strong className="block text-xl">{n}</strong>
                  </div>
                ))}
              </div>
            )}
            {page === 'Agents' && (
              <p>
                Configure each agent’s model, instructions and workspaces. A specialist is an agent with a
                particular area of expertise. Changes apply to every team that uses this agent.
              </p>
            )}
            {page === 'Teams' && (
              <p>
                Select two to four agents in execution order. Each step receives the original request and
                earlier findings. Only published teams appear for eligible users.
              </p>
            )}
            {page === 'Teams' && (
              <button
                className={button}
                onClick={() =>
                  edit({
                    kind: 'team',
                    id: '',
                    name: '',
                    version: 0,
                    members: ['', ''],
                    maxRevisions: MAX_REVISIONS,
                    runTokens: DEFAULT_TEAM_TOKENS,
                    initialCalls: DEFAULT_INITIAL_CALLS,
                    revisionCalls: DEFAULT_REVISION_CALLS,
                    surfaces: ['chat'],
                    published: false,
                    keywords: '',
                  })
                }
              >
                Create team
              </button>
            )}
            {page === 'Teams' &&
              !draft &&
              members.length === 4 &&
              data.teams.some((t) => t.id === 'proposal' && t.members.join() === proposalMembers.join()) && (
                <details className="rounded-xl border p-3">
                  <summary className="cursor-pointer font-medium">Proposal Development output limits</summary>
                  <p className="my-2">
                    Set these four agents to 16,384 output tokens per call across all their workspaces. This
                    replaces custom limits and may increase cost and latency. Step budgets stay unchanged.
                  </p>
                  {members.map((a) => (
                    <div key={a.id} className="border-t py-2">
                      <b>{a.name}</b> — {(a.output_tokens ?? DEFAULT_OUTPUT).toLocaleString('en-US')} now.
                      Workspaces — {a.surfaces.join(', ') || 'None'}
                      <OutputPreview
                        data={data}
                        agent={a.id}
                        step={a.max_tokens}
                        value={PROPOSAL_OUTPUT}
                        model={a.model_id}
                      />
                    </div>
                  ))}
                  {members.some((a) => a.max_tokens < PROPOSAL_OUTPUT * 2) && (
                    <p>Each step needs a budget of at least 32,768 tokens to use this preset.</p>
                  )}
                  <button
                    className={button}
                    onClick={() => void applyProposal()}
                    disabled={
                      saving ||
                      loading ||
                      members.every((a) => a.output_tokens === PROPOSAL_OUTPUT) ||
                      members.some((a) => a.max_tokens < PROPOSAL_OUTPUT * 2)
                    }
                  >
                    Apply 16,384 to all four agents
                  </button>
                </details>
              )}
            {draft && (
              <fieldset disabled={saving} className="space-y-3 rounded-xl bg-slate-50 p-4">
                <legend className="font-semibold">
                  {draft.name || 'New team'} · version {draft.version}
                </legend>
                {draft.members ? (
                  <>
                    {!draft.version && (
                      <label>
                        Stable ID
                        <input
                          className={field}
                          value={draft.id}
                          onChange={(e) => change({ id: e.target.value })}
                        />
                      </label>
                    )}
                    <label>
                      Team name
                      <input
                        className={field}
                        value={draft.name}
                        onChange={(e) => change({ name: e.target.value })}
                      />
                    </label>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label>
                        Maximum revision rounds
                        <select
                          className={field}
                          value={draft.maxRevisions ?? MAX_REVISIONS}
                          onChange={(e) => change({ maxRevisions: Number(e.target.value) })}
                        >
                          <option value={0}>0 — forward only</option>
                          <option value={1}>1 revision</option>
                          <option value={2}>2 revisions</option>
                        </select>
                      </label>
                      <label>
                        Token budget per team run
                        <input
                          type="number"
                          className={field}
                          min={MIN_TEAM_TOKENS}
                          max={MAX_TEAM_TOKENS}
                          value={draft.runTokens || ''}
                          onChange={(e) => change({ runTokens: Number(e.target.value) })}
                        />
                      </label>
                    </div>
                    <div role="group" aria-label="Team budget presets" className="flex flex-wrap gap-2">
                      {budgetPresets.map((tokens) => (
                        <button
                          key={tokens}
                          type="button"
                          aria-pressed={draft.runTokens === tokens}
                          className={
                            button +
                            ' aria-pressed:border-teal-700 aria-pressed:bg-teal-50 aria-pressed:text-teal-900'
                          }
                          onClick={() => change({ runTokens: tokens })}
                        >
                          {tokens >= 1_000_000 ? tokens / 1_000_000 + 'M' : tokens / 1_000 + 'K'}
                        </button>
                      ))}
                    </div>
                    {validTeamBudget(draft.runTokens) ? (
                      <TeamBudgetPreview
                        agents={data.agents}
                        members={draft.members}
                        configured={draft.runTokens}
                      />
                    ) : (
                      <p role="alert" className="text-red-700">
                        Enter {TEAM_TOKEN_RANGE} whole tokens.
                      </p>
                    )}
                    <p className="text-xs text-slate-600">
                      All steps share {TEAM_TOKEN_RANGE} tokens for input, output and tool rounds. A revision
                      repeats the selected step and all later steps within the same budget. The final Chat
                      answer and direct Test lab comparison are billed separately.
                    </p>
                    {draft.surfaces.includes('champ') && (
                      <p className="text-xs text-amber-800">
                        A higher budget can increase spending on scheduled Champ runs. Refresh affected briefs
                        after saving.
                      </p>
                    )}
                    <fieldset className="space-y-2 rounded-lg border bg-white p-3">
                      <legend className="px-1 font-medium">Model calls per specialist</legend>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label>
                          Initial calls
                          <input
                            type="number"
                            min={1}
                            max={MAX_INITIAL_CALLS}
                            step={1}
                            className={field}
                            value={draft.initialCalls ?? ''}
                            onChange={(e) =>
                              change({
                                initialCalls: e.target.value === '' ? undefined : e.target.valueAsNumber,
                              })
                            }
                          />
                        </label>
                        <label>
                          Additional calls per revision
                          <input
                            type="number"
                            min={0}
                            max={MAX_REVISION_CALLS}
                            step={1}
                            className={field}
                            value={draft.revisionCalls ?? ''}
                            onChange={(e) =>
                              change({
                                revisionCalls: e.target.value === '' ? undefined : e.target.valueAsNumber,
                              })
                            }
                          />
                        </label>
                      </div>
                      {validInitialCalls(draft.initialCalls) && validRevisionCalls(draft.revisionCalls) ? (
                        <p aria-live="polite" className="font-medium text-teal-800">
                          {Array.from(
                            { length: (draft.maxRevisions ?? MAX_REVISIONS) + 1 },
                            (_, i) =>
                              (i === 0 ? 'Initial' : 'Revision ' + i) +
                              ' · ' +
                              memberCallLimit(draft.initialCalls!, draft.revisionCalls!, i),
                          ).join('  →  ')}
                        </p>
                      ) : (
                        <p role="alert" className="text-red-700">
                          Enter whole numbers from 1 to {MAX_INITIAL_CALLS} initially and 0 to{' '}
                          {MAX_REVISION_CALLS} per revision.
                        </p>
                      )}
                      <p className="text-xs text-slate-600">
                        Choose 1–{MAX_INITIAL_CALLS} initial calls and 0–{MAX_REVISION_CALLS} per revision.
                        Only a specialist repeating a step gains extra calls. Unused calls carry forward. The
                        last available call is reserved for an answer. Token budgets still apply.
                      </p>
                      {draft.initialCalls === 1 && (
                        <p className="text-xs text-amber-800">
                          One initial call leaves no room for tool use.
                        </p>
                      )}
                    </fieldset>
                    {draft.members.map((m, i) => (
                      <div key={i} className="flex items-center gap-2">
                        {i + 1}
                        <select
                          className={field}
                          aria-label={'Step ' + (i + 1)}
                          value={m}
                          onChange={(e) =>
                            change({ members: draft.members!.map((v, j) => (j === i ? e.target.value : v)) })
                          }
                        >
                          <option value="">Choose an agent</option>
                          {data.agents.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name} · {a.tier || 'Check model'}
                            </option>
                          ))}
                        </select>
                        <button
                          className={button}
                          disabled={draft.members!.length === 2}
                          onClick={() => change({ members: draft.members!.filter((_, j) => i !== j) })}
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                    <button
                      className={button}
                      disabled={draft.members.length === 4}
                      onClick={() => change({ members: [...draft.members!, ''] })}
                    >
                      Add step
                    </button>
                    <label className="block">
                      <input
                        type="checkbox"
                        checked={draft.published}
                        onChange={(e) => change({ published: e.target.checked })}
                      />{' '}
                      Published · requires Swarm permission and eligible models for every step
                    </label>
                  </>
                ) : (
                  <>
                    <label>
                      Agent instructions
                      <textarea
                        className={field}
                        value={draft.description}
                        onChange={(e) => change({ description: e.target.value })}
                      />
                    </label>
                    <label>
                      Token budget per step
                      <input
                        className={field}
                        type="number"
                        min={1000}
                        max={500000}
                        value={draft.maxTokens}
                        onChange={(e) => change({ maxTokens: Number(e.target.value) })}
                      />
                    </label>
                    <label>
                      Maximum output tokens per call
                      <input
                        className={field}
                        type="number"
                        min={1}
                        max={MAX_OUTPUT}
                        step={1}
                        placeholder="4,096 (default)"
                        value={draft.outputTokens ?? ''}
                        onChange={(e) =>
                          change({ outputTokens: e.target.value === '' ? null : Number(e.target.value) })
                        }
                      />
                    </label>
                    <p className="text-xs">
                      Leave blank for 4,096. Each call can use up to half the step budget. Input and earlier
                      calls reduce the remaining allowance. Auto and inherited models can have different
                      limits.
                    </p>
                    <OutputPreview
                      data={data}
                      agent={draft.id}
                      step={draft.maxTokens ?? 0}
                      value={draft.outputTokens ?? DEFAULT_OUTPUT}
                      model={draft.modelId}
                    />
                    <label>
                      Primary model
                      <select
                        className={field}
                        value={draft.modelId ?? ''}
                        onChange={(e) => change({ modelId: e.target.value || null })}
                      >
                        <option value="">Inherit project or default model</option>
                        {draft.modelId &&
                          !data.models.some((m) => m.legacy !== null && m.id === draft.modelId) && (
                            <option value={draft.modelId}>{draft.modelId} · Unavailable</option>
                          )}
                        {data.models
                          .filter((m) => m.legacy !== null)
                          .map((m) => (
                            <option value={m.id} key={m.id}>
                              {m.name || m.id} · {m.tier}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label className="block">
                      <input
                        type="checkbox"
                        checked={draft.autoFallback}
                        onChange={(e) => change({ autoFallback: e.target.checked })}
                      />{' '}
                      Auto fallback if the primary model is unavailable or fails before responding
                    </label>
                    <p>
                      Auto considers only available models that meet the step’s tool and role requirements.
                      Without fallback, an unavailable primary stops the step.
                    </p>
                  </>
                )}
                <div className="flex flex-wrap gap-4">
                  {surfaces.map((s) => (
                    <label key={s}>
                      <input
                        type="checkbox"
                        checked={draft.surfaces.includes(s)}
                        onChange={(e) =>
                          change({
                            surfaces: e.target.checked
                              ? [...draft.surfaces, s]
                              : draft.surfaces.filter((x) => x !== s),
                          })
                        }
                      />{' '}
                      {s}
                    </label>
                  ))}
                </div>
                <label>
                  Suggest for these phrases, separated by commas
                  <input
                    className={field}
                    value={draft.keywords}
                    onChange={(e) => change({ keywords: e.target.value })}
                  />
                </label>
                {draft.kind === 'team' &&
                  draft.id === 'proposal' &&
                  !draft.keywords
                    .toLowerCase()
                    .split(',')
                    .some((term) => ['proposal', 'consulting proposal'].includes(term.trim())) && (
                    <button
                      className={button}
                      onClick={() =>
                        change({
                          keywords: [draft.keywords, 'consulting proposal'].filter(Boolean).join(', '),
                        })
                      }
                    >
                      Add “consulting proposal” suggestion
                    </button>
                  )}
                <button
                  className="mr-2 rounded-lg bg-teal-800 px-4 py-2 text-white"
                  disabled={
                    draft.kind === 'team' &&
                    (!validTeamBudget(draft.runTokens) ||
                      !validInitialCalls(draft.initialCalls) ||
                      !validRevisionCalls(draft.revisionCalls))
                  }
                  onClick={() => void save()}
                >
                  Save version
                </button>
                <button className={button} onClick={() => edit(undefined)}>
                  Cancel
                </button>
              </fieldset>
            )}
            {page === 'Teams' ? (
              data.teams.map((t) => (
                <div key={t.id} className="flex items-center justify-between gap-2 border-t py-3">
                  <div>
                    <b>{t.name}</b> · v{t.version} · {t.published ? 'Published' : 'Draft'}{' '}
                    {t.pilot && '· Admin pilot'} · {t.surfaces.join(', ')}
                    <p className="text-xs text-slate-600">
                      Revision limit {t.max_revisions ?? MAX_REVISIONS} · Calls per specialist{' '}
                      {t.initial_calls ?? DEFAULT_INITIAL_CALLS} initially, +
                      {t.revision_calls ?? DEFAULT_REVISION_CALLS} per revision
                    </p>
                    <TeamBudgetPreview
                      compact
                      agents={data.agents}
                      members={t.members}
                      configured={t.max_run_tokens ?? DEFAULT_TEAM_TOKENS}
                    />
                    <p>{t.members.map((m) => data.agents.find((a) => a.id === m)?.name || m).join(' → ')}</p>
                  </div>
                  <button
                    className={button}
                    onClick={() => {
                      tell('');
                      edit({
                        ...t,
                        kind: 'team',
                        maxRevisions: t.max_revisions ?? MAX_REVISIONS,
                        runTokens: t.max_run_tokens ?? DEFAULT_TEAM_TOKENS,
                        initialCalls: t.initial_calls ?? DEFAULT_INITIAL_CALLS,
                        revisionCalls: t.revision_calls ?? DEFAULT_REVISION_CALLS,
                        keywords: data.rules['team:' + t.id] ?? '',
                      });
                    }}
                  >
                    Edit
                  </button>
                </div>
              ))
            ) : page === 'Usage' ? (
              loading ? null : (
                <RunTable rows={rows} />
              )
            ) : (
              <>
                <input
                  className={field}
                  placeholder="Search agents, roles, models or workspaces"
                  aria-label="Search registry"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                <div className="overflow-auto">
                  <table className="admin-records w-full text-left">
                    <thead>
                      <tr>
                        {[
                          'Agent',
                          'Primary model',
                          'Auto fallback',
                          'Workspaces',
                          'Completed steps',
                          'Last run',
                          '',
                        ].map((s) => (
                          <th key={s} className="p-2">
                            {s}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.agents
                        .filter((a) =>
                          [a.name, a.role_family, a.model_id, a.description, ...a.surfaces]
                            .join(' ')
                            .toLowerCase()
                            .includes(query.toLowerCase()),
                        )
                        .map((a) => {
                          const steps = rows.filter((r) => r.agent_id === a.id);
                          return (
                            <tr className="border-t" key={a.id}>
                              <td data-title="" className="p-2">
                                <strong>{a.name}</strong> {!a.enabled && '· Disabled'}
                                <p>{a.id}</p>
                              </td>
                              <td data-label="Primary model" className="p-2">
                                {a.model_id || a.model || 'Auto'}
                                <p>
                                  {a.modelSource} · {a.tier || 'Check tier'}
                                </p>
                              </td>
                              <td data-label="Auto fallback" className="p-2">{a.auto_fallback ? 'On' : 'Off'}</td>
                              <td data-label="Workspaces" className="p-2">{a.surfaces.join(', ') || 'None'}</td>
                              <td data-label="Completed steps">
                                {steps.filter((s) => s.step_status === 'completed').length} / {steps.length}
                              </td>
                              <td data-label="Last run">{steps.length ? new Date(steps[0].created_at).toLocaleString() : '—'}</td>
                              <td data-actions="">
                                <button className={button} onClick={() => assign(a)}>
                                  Configure
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            <p className="text-xs text-slate-500">
              Usage covers this organization’s last 1,000 registry steps over 30 days. Missing prices are
              excluded. Bots, ordinary tool calls and independent artifact reviews are separate.
            </p>
          </>
        )
      )}
    </section>
  );
}
