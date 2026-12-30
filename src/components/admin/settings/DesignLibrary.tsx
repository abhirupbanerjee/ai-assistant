'use client';
import { useState, useEffect, useCallback } from 'react';
import { researchCap, researchStartMicros } from '@/lib/design-library/limits';
import { needs, visuals, bridges, type Pattern } from '@/lib/design-library/story-guidance';
import { DesignDrafts } from './DesignDrafts';
import type { Candidate } from '@/lib/design-library/definitions';
import type { Design } from '@/lib/design-library/catalog';
import type { Settings, Version } from '@/lib/design-library/store';

const endpoint = '/api/admin/settings/design-library';
const asset = (key: string) => endpoint + '?asset=' + encodeURIComponent(key);
const families = { executive: 'Executive', consulting: 'Consulting', proposal: 'Government proposal' };
const button = 'rounded border px-3 py-2 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50';
const primary = 'rounded bg-blue-700 px-4 py-2 text-white disabled:opacity-50';
type Data = {
  global: boolean;
  canConsent: boolean;
  consent: boolean;
  config: Omit<Settings, 'answers'>;
  spend: { spent: number; pending: number; month: string };
  sampleKeys?: string[];
  layouts: (Design & { disabled: boolean })[];
  stories: {
    id: string;
    structure: Pattern;
    status: string;
    slot?: string;
    example?: { title: string; question: string; transition: string };
    evidence?: { sources: string[]; author: string; reviewer: string };
  }[];
  catalogue: Candidate[];
  models: { id: string; vision: boolean }[];
  versions: Version[];
  pilot: string[];
  usage: { layout: string; reason: string; total: number }[];
  jobs: {
    slot: string;
    state: string;
    detail: string;
    spent: string;
    pending: string;
    allowance: string | null;
  }[];
  history: { actor: string; action: string; at: string; detail: unknown }[];
};
type Rating = 'a' | 'b' | 'tie';
function label(id: string) {
  return id.replaceAll('-', ' ').replace(/^./, (c) => c.toUpperCase());
}
function money(n: number) {
  return '$' + (n / 1000000).toFixed(4);
}
export default function DesignLibrary() {
  const [data, set] = useState<Data>(),
    [message, status] = useState(''),
    [busy, wait] = useState(false);
  const [open, expand] = useState(false),
    [query, search] = useState(''),
    [filter, select] = useState('');
  const [index, show] = useState(0),
    [votes, rate] = useState<Record<string, Rating>>({}),
    [confirm, sign] = useState(false);
  const load = useCallback(async (action?: object) => {
    wait(true);
    try {
      const get = async (body?: object) => {
        const response = await fetch(endpoint, {
          method: body ? 'POST' : 'GET',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        });
        const result = await response.json();
        if (!response.ok) throw Error(result.error);
        return result;
      };
      if (action) await get(action);
      const updated = await get();
      set(updated);
      status(action ? 'Saved.' : '');
    } catch (e) {
      status(e instanceof Error ? e.message : 'Could not load library');
    } finally {
      wait(false);
    }
  }, []);
  const pending = data?.jobs?.some((j) => ['running', 'queued'].includes(j.state));
  useEffect(() => {
    if (open && !data) void load();
  }, [load, open, data]);
  useEffect(() => {
    if (!open || !pending) return;
    const id = setInterval(() => void load(), 10000);
    return () => clearInterval(id);
  }, [open, pending, load]);
  const c = data?.config;
  const author = c?.catalogue_weekly ? c.catalogue_author : c?.author;
  const reviewer = c?.catalogue_weekly ? c.catalogue_reviewer : c?.reviewer;
  const ready =
    data?.models?.some((m) => m.id === author) && data.models.some((m) => m.id === reviewer && m.vision);
  const id = data?.pilot?.[index];
  const slot = c?.pilot?.slot;
  const hasStoryDeck = !!(c?.pilot?.digests as Record<string, string> | undefined)?.storytelling;
  useEffect(() => {
    rate({});
    sign(false);
    show(0);
  }, [slot]);
  return (
    <details className="rounded-lg border p-4" onToggle={(e) => expand(e.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">Design Library</summary>
      <div role="status" className="mt-2 text-sm">
        {busy ? 'Updating…' : message}
      </div>
      {data && (
        <fieldset disabled={busy} className="space-y-5 text-sm">
          {data.canConsent && (
            <label className="block">
              <input
                type="checkbox"
                checked={data.consent}
                onChange={(e) => void load({ action: 'consent', enabled: e.target.checked })}
              />{' '}
              Share counts of recurring presentation and storytelling needs from this organisation.
              <span className="block text-xs">
                Only approved topic names are shared. Chat text, files and Private Projects stay excluded.
                Turning this off deletes the organisation’s counters.
              </span>
            </label>
          )}
          {data.global && c && (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <strong>{data.layouts.length} shared templates</strong>
                <span>{!c.approved_at ? 'Pilot pending' : c.paused ? 'Paused' : 'Auto enabled'}</span>
                <button className={button} type="button" onClick={() => void load()}>
                  Refresh
                </button>
                {!c.approved_at && (
                  <button
                    type="button"
                    className={primary}
                    disabled={pending}
                    onClick={() => void load({ action: 'pilot' })}
                  >
                    {pending ? 'Rendering…' : slot ? 'Rebuild pilot' : 'Render pilot and gallery'}
                  </button>
                )}
                {c.approved_at && (
                  <button
                    type="button"
                    className={button}
                    disabled={pending}
                    onClick={() => void load({ action: 'gallery' })}
                  >
                    Refresh gallery previews
                  </button>
                )}
              </div>
              {slot && !c.approved_at && id && (
                <section className="space-y-3 rounded border p-3">
                  <h3 className="font-semibold">Blind review {index + 1} of 12</h3>
                  <p>
                    Compare clarity, alignment, readability and completeness. Choose the stronger version, or
                    a tie.
                  </p>
                  <div className="grid gap-2 md:grid-cols-2">
                    {(['a', 'b'] as const).map((v) => (
                      <div key={v}>
                        <a href={asset(id + '-' + v)} target="_blank" rel="noreferrer">
                          <img
                            src={asset(id + '-' + v)}
                            className="w-full border"
                            alt={'Option ' + v.toUpperCase()}
                          />
                        </a>
                        <button
                          className={votes[id] === v ? primary : button}
                          type="button"
                          onClick={() => rate({ ...votes, [id]: v })}
                        >
                          Prefer {v.toUpperCase()}
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={!index}
                      className={button}
                      onClick={() => show(index - 1)}
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      className={votes[id] === 'tie' ? primary : button}
                      onClick={() => rate({ ...votes, [id]: 'tie' })}
                    >
                      Tie
                    </button>
                    <button
                      type="button"
                      disabled={index === 11}
                      className={button}
                      onClick={() => show(index + 1)}
                    >
                      Next
                    </button>
                    <span>{Object.keys(votes).length} rated</span>
                  </div>
                  <label className="block">
                    <input type="checkbox" checked={confirm} onChange={(e) => sign(e.target.checked)} /> I
                    reviewed the benchmark and approve Auto selection if the pilot passes.
                  </label>
                  <button
                    type="button"
                    className={primary}
                    disabled={!confirm || Object.keys(votes).length !== 12}
                    onClick={() => void load({ action: 'approve', slot, votes, confirmed: true })}
                  >
                    Submit pilot decision
                  </button>
                </section>
              )}
              <details>
                <summary className="cursor-pointer font-semibold">Gallery and downloadable examples</summary>
                <div className="my-3 flex flex-wrap gap-2">
                  {!!slot &&
                    Object.entries(families).map(([k, v]) => (
                      <a className={button} key={k} href={asset(k)}>
                        {v} PPTX
                      </a>
                    ))}
                </div>
                <div className="my-3 flex flex-wrap gap-2">
                  <input
                    className="rounded border bg-transparent p-2"
                    placeholder="Find a template"
                    aria-label="Find a template"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                  />
                  <select
                    className="rounded border bg-transparent p-2"
                    aria-label="Family tag"
                    value={filter}
                    onChange={(e) => select(e.target.value)}
                  >
                    <option value="">All family tags</option>
                    {Object.entries(families).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {data.layouts
                    .filter(
                      (d) =>
                        (!filter || d.tags.some((t) => t === filter)) &&
                        label(d.id).toLowerCase().includes(query.toLowerCase()),
                    )
                    .map((d) => {
                      const key = d.id + (d.version > 1 ? '-v' + d.version : '');
                      const url = asset(key);
                      return (
                        <div className="space-y-2 rounded border p-2" key={d.id}>
                          {!!slot && data.sampleKeys?.includes(key) && (
                            <a target="_blank" rel="noreferrer" href={url}>
                              <img loading="lazy" src={url} className="w-full" alt={label(d.id)} />
                            </a>
                          )}
                          <strong className="block">
                            {label(d.id)} · v{d.version}
                          </strong>
                          <p>
                            {d.kind} · {d.tags.map((t) => families[t]).join(', ')}
                          </p>
                          <div className="flex flex-wrap gap-1">
                            <button
                              type="button"
                              className={button}
                              onClick={() =>
                                void load({
                                  action: 'version',
                                  id: d.id,
                                  version: d.version,
                                  disable: !d.disabled,
                                })
                              }
                            >
                              {d.disabled ? 'Enable' : 'Disable'}
                            </button>
                            {Array.from(
                              new Set([
                                1,
                                ...data.versions
                                  .filter((v) => v.layout === d.id && v.status === 'retired')
                                  .map((v) => v.version),
                              ]),
                            )
                              .filter((v) => v !== d.version)
                              .map((v) => (
                                <button
                                  key={v}
                                  className={button}
                                  type="button"
                                  onClick={() =>
                                    void load({ action: 'version', id: d.id, version: v, disable: false })
                                  }
                                >
                                  Restore v{v}
                                </button>
                              ))}
                          </div>
                        </div>
                      );
                    })}
                </div>
              </details>
              <details>
                <summary className="cursor-pointer font-semibold">
                  Storytelling and visualization examples
                </summary>
                <p className="my-2">
                  Each example connects an audience question to visual evidence and the next decision. Authors
                  receive the structure only. All sample data is fictional.
                </p>
                {hasStoryDeck && (
                  <a className={button + ' inline-block'} href={asset('storytelling')}>
                    Download storytelling examples (PPTX)
                  </a>
                )}
                <div className="my-3 grid gap-3 md:grid-cols-2">
                  {(data.stories ?? []).map(({ id, structure: s, status, example, slot: run, evidence }) => (
                    <article key={id} className="space-y-2 rounded border p-3">
                      <strong>
                        {needs[s.topic].name} · {status}
                      </strong>
                      {example && <p>{example.question}</p>}
                      {(status === 'starter'
                        ? hasStoryDeck && data.sampleKeys?.includes(id)
                        : status !== 'quarantined') && (
                        <a target="_blank" rel="noreferrer" href={asset(id)}>
                          <img
                            className="w-full border"
                            loading="lazy"
                            alt={example?.title || needs[s.topic].name}
                            src={asset(id)}
                          />
                        </a>
                      )}
                      <p>
                        {visuals[s.visual]} {bridges[s.bridge]}
                      </p>
                      {example && <p className="italic">{example.transition}</p>}
                      {evidence && (
                        <details>
                          <summary className="cursor-pointer">
                            {run} · {evidence.author} · {evidence.reviewer}
                          </summary>
                          {evidence.sources.map((url, i) => (
                            <p key={i} className="break-all">
                              {url}
                            </p>
                          ))}
                        </details>
                      )}
                      {(status === 'published' || status === 'disabled') && (
                        <div className="flex flex-wrap items-center gap-2">
                          <a className={button} href={asset(id + '-deck')}>
                            Download PPTX
                          </a>
                          <button
                            type="button"
                            className={button}
                            onClick={() =>
                              void load({ action: 'story', id, disable: status === 'published' })
                            }
                          >
                            {status === 'published' ? 'Disable example' : 'Restore example'}
                          </button>
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              </details>
              <DesignDrafts
                entries={data.catalogue ?? []}
                send={load}
                busy={busy || !!pending}
                layouts={data.layouts}
                asset={asset}
                canAuthor={!!c.search_micros && data.models.some((m) => m.id === c.catalogue_author)}
                eligible={
                  !!c.approved_at &&
                  !c.paused &&
                  data.spend.spent + data.spend.pending <
                    Math.min(researchStartMicros, researchCap(c.budget)) &&
                  data.models.some((m) => m.id === c.catalogue_reviewer && m.vision)
                }
              />
              <form
                className="space-y-3 border-t pt-4"
                key={JSON.stringify(c)}
                onSubmit={(event) => {
                  event.preventDefault();
                  const f = new FormData(event.currentTarget);
                  void load({
                    action: 'settings',
                    stage: Number(f.get('stage')),
                    hour: Number(f.get('hour')),
                    weekly: f.has('weekly'),
                    catalogue_weekly: f.has('catalogue_weekly'),
                    catalogue_author: f.get('catalogue_author'),
                    catalogue_reviewer: f.get('catalogue_reviewer'),
                    story_weekly: f.has('story_weekly'),
                    paused: !c.approved_at || f.has('paused'),
                    budget: Math.round(100 * Number(f.get('budget'))),
                    search_micros: Math.round(1000000 * Number(f.get('search'))),
                    author: f.get('author'),
                    reviewer: f.get('reviewer'),
                  });
                }}
              >
                <h3 className="font-semibold">Automation and monthly cost</h3>
                {!c.search_micros && <p>Enter the actual Tavily credit price before paid work can start.</p>}
                <p>
                  {!c.weekly
                    ? 'Weekly research is off.'
                    : !c.approved_at
                      ? 'Weekly research awaits pilot approval.'
                      : data.spend.spent + data.spend.pending >= researchStartMicros
                        ? 'New research runs are paused until next month in Nassau.'
                        : c.paused || data.spend.spent + data.spend.pending >= researchCap(c.budget)
                          ? 'Weekly research is paused.'
                          : !c.search_micros || !ready || reviewer === author
                            ? 'Enter the search credit price and select two distinct models to schedule research.'
                            : 'Scheduled for Mondays at ' +
                              String(c.hour).padStart(2, '0') +
                              ':00 in Nassau, subject to recurring demand and budget.'}
                </p>
                <p>
                  {data.spend.month} · {money(data.spend.spent)} spent · {money(data.spend.pending)} reserved
                  · {money(researchCap(c.budget))} limit across all organisations
                </p>
                <p>
                  A run can use the remaining monthly balance. At $7.50 spent or reserved, no new research run
                  starts until the next Nassau calendar month. The hard cap is $10.
                </p>
                <div className="grid gap-3 sm:grid-cols-2 [&_input]:block [&_input]:w-full [&_input]:rounded [&_input]:border [&_input]:bg-transparent [&_input]:p-2 [&_select]:block [&_select]:w-full [&_select]:rounded [&_select]:border [&_select]:bg-transparent [&_select]:p-2">
                  <label>
                    Monthly limit (USD)
                    <input
                      name="budget"
                      type="number"
                      required
                      min="0"
                      max="10"
                      step=".01"
                      defaultValue={researchCap(c.budget) / 1_000_000}
                    />
                  </label>
                  <label>
                    Basic Tavily search (USD per credit)
                    <input
                      name="search"
                      type="number"
                      required
                      min="0"
                      max="1"
                      step=".000001"
                      defaultValue={c.search_micros / 1000000}
                    />
                  </label>
                  <label>
                    Monday start hour in Nassau (0–23)
                    <input name="hour" type="number" required min="0" max="23" defaultValue={c.hour} />
                  </label>
                  <label>
                    Enable through
                    <select name="stage" defaultValue={c.stage}>
                      {['Chat and delegated work', 'Agent Bots', 'CHAMP reports', 'Projects'].map((v, i) => (
                        <option value={i + 1} key={v}>
                          {i + 1}. {v}
                        </option>
                      ))}
                    </select>
                  </label>
                  {(['catalogue_author', 'catalogue_reviewer', 'author', 'reviewer'] as const).map((role) => (
                    <label key={role}>
                      {
                        {
                          catalogue_author: 'Template and storyboard author',
                          catalogue_reviewer: 'Independent vision reviewer',
                          author: 'Classic variation author',
                          reviewer: 'Classic variation reviewer',
                        }[role]
                      }
                      <select name={role} defaultValue={c[role]}>
                        {Array.from(
                          new Set([
                            c[role],
                            ...data.models
                              .filter((m) => role.endsWith('author') || m.vision)
                              .map((m) => m.id),
                          ]),
                        ).map((m) => (
                          <option value={m} key={m}>
                            {m
                              ? m +
                                (data.models.some((v) => v.id === m && (role.endsWith('author') || v.vision))
                                  ? ''
                                  : ' (unavailable)')
                              : 'Choose model'}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
                <label className="block">
                  <input type="checkbox" name="weekly" defaultChecked={c.weekly} /> Run weekly CHAMP research
                  after pilot approval
                </label>
                <label className="block">
                  <input type="checkbox" name="catalogue_weekly" defaultChecked={c.catalogue_weekly} /> Send
                  weekly template and storyboard drafts for approval
                </label>
                <label className="block">
                  <input type="checkbox" name="story_weekly" defaultChecked={c.story_weekly} /> Prioritise new
                  storytelling and visualization examples
                </label>
                <p>
                  CHAMP checks for repeated needs in at least three distinct eligible decks from one opted-in
                  organisation over 28 days. It sends only generic topics to research. Turn off weekly drafts
                  to use classic automatic variations. Manual requests use the template and storyboard models
                  even when scheduling is off.
                </p>
                <label className="block">
                  <input type="checkbox" name="paused" defaultChecked={c.paused} disabled={!c.approved_at} />{' '}
                  Pause new selections and paid work
                </label>
                <button type="submit" className={primary}>
                  Save library settings
                </button>
              </form>
              <div>
                <h3 className="font-semibold">Recent runs</h3>
                {data.jobs.map((j) => (
                  <p className="break-words" key={j.slot}>
                    {j.slot} · {j.state} {j.detail}{' '}
                    {j.spent &&
                      ' · ' + money(Number(j.spent)) + ' spent · ' + money(Number(j.pending)) + ' reserved'}
                    {j.allowance && ' · ' + money(Number(j.allowance)) + ' allowance'}
                  </p>
                ))}
                {!data.jobs.length && <p>No runs yet.</p>}
              </div>
              <details>
                <summary className="cursor-pointer">Usage, certifications and audit history</summary>
                <p>Only groups with at least three distinct eligible decks appear.</p>
                {data.usage.map((u, i) => (
                  <p key={i}>
                    {label(u.layout)} · {u.reason} · {u.total}
                  </p>
                ))}
                <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all text-xs">
                  {JSON.stringify(
                    { pilot: c.pilot, versions: data.versions, history: data.history },
                    null,
                    2,
                  )}
                </pre>
              </details>
            </>
          )}
        </fieldset>
      )}
    </details>
  );
}
