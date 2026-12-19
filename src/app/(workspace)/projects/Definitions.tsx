'use client';
import { useState } from 'react';
import type { Info } from './page';
import type { Term } from '@/lib/projects/definitions';

const field = 'rounded border border-slate-300 bg-white px-2 py-2 max-w-full';
const row = 'flex flex-wrap items-center gap-2';
const button = field + ' text-blue-800 hover:bg-blue-50 disabled:opacity-50';
const primary = 'rounded bg-blue-700 text-white px-3 py-2 disabled:opacity-50';
const surface: Record<string, string> = {
  chat: 'Chat', artifact: 'Document', output: 'Document', review: 'Dev', site: 'Site', monitor: 'CHAMP',
};
const binding = (r: Term) => ({ term: r.term, definitionVersion: r.version });
const ref = (r: Term) => ({ term: r.term, version: r.version });
export default function Definitions({
  info,
  send,
}: {
  info: Info;
  send: (action: string, data: Record<string, unknown>) => Promise<void>;
}) {
  const [filter, setFilter] = useState('');
  const [reason, setReason] = useState('');
  const [selected, select] = useState('');
  const data = info.integration;
  if (!data) return null;
  const files = info.files.filter((f) => !f.stale);
  const conflicts = data.rows.filter((r) => r.disputed);
  const filtered = data.rows.filter((r) =>
    (r.alias + ' ' + r.body.name + ' ' + r.kind + ' ' + r.state).toLowerCase().includes(filter.toLowerCase()),
  );
  const drafts = filtered.filter((r) => !r.stale && !r.disputed && r.state === 'draft');
  const approved = data.rows.filter((r) => !r.stale && !r.disputed && r.state === 'approved');
  const current = approved.find((r) => r.term === selected);
  function decide(choice: string, rows: Term[]) {
    const alias = choice === 'separate' ? window.prompt('New, unused alias for this definition') : undefined;
    if (alias === null) return;
    if (choice === 'approve' && !window.confirm('Approve ' + rows.length + ' reviewed definitions?')) return;
    void send(choice === 'approve' ? 'approveDefinitions' : 'resolveConflict', {
      choice,
      alias,
      reason,
      refs: rows.map(ref),
    });
  }
  return (
    <section className="space-y-4 rounded-xl border bg-white p-5 text-sm min-w-0">
      <h2 className="text-lg font-semibold">Definitions</h2>
      <form
        className={row}
        onSubmit={(e) => {
          e.preventDefault();
          void send('defaults', Object.fromEntries(new FormData(e.currentTarget)));
        }}
      >
        <label>
          Project model{' '}
          <select className={field} name="model" defaultValue={data.defaults?.model}>
            <option value="">Workspace default</option>
            {data.models.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label>
          Effort{' '}
          <select className={field} name="effort" defaultValue={data.defaults?.effort}>
            {['auto', 'quick', 'standard', 'deep', 'off'].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <button className={button}>Save defaults</button>
        <p>Explicit thread models and non-Auto effort take precedence.</p>
      </form>
      <p>
        Import a register or data catalogue for review. Only verified designs provide executable calculations.
        Imported formulas remain reference text.
      </p>
      <div className={row}>
        {files
          .filter((f) => /\.xlsx$/i.test(f.name))
          .map((f) => (
            <button className={button} key={f.id} onClick={() => send('proposeDefinitions', { file: f.id })}>
              Preview {f.name} v{f.revision}
            </button>
          ))}
        {info.design?.approved && !info.design.stale && (
          <button
            className={button}
            onClick={() => send('proposeDefinitions', { design: info.design!.revision })}
          >
            Import approved design v{info.design.revision}
          </button>
        )}
      </div>
      <div className={row}>
        <h3 className="font-semibold">Conflicts · {new Set(conflicts.map((r) => r.alias)).size}</h3>
        <button className={button} onClick={() => setFilter('conflict')}>
          Show incoming conflicts
        </button>
        <button className={button} onClick={() => setFilter('')}>
          All {data.rows.length} versions
        </button>
      </div>
      <input
        className={field + ' w-full'}
        placeholder="Filter by code, name, type or state"
        aria-label="Filter definitions"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <input
        className={field + ' w-full'}
        placeholder="Record your review decision and supporting evidence"
        aria-label="Decision reason"
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <div className="max-h-96 overflow-auto divide-y">
        {filtered.map((r) => (
          <details className="p-2 break-words" key={r.term + r.version}>
            <summary className="cursor-pointer">
              <strong>{r.alias}</strong> · {r.body.name} · {r.body.unit} · v{r.version} ·{' '}
              {r.stale ? 'Source changed' : r.state} {r.disputed && ' · Disputed'}
            </summary>
            <p>
              {r.filename || 'Unavailable'} v{r.source_revision} · {r.location} · {r.body.coverage}
            </p>
            <p className="break-all">{r.digest}</p>
            {Object.entries(r.body.columns).map(
              ([k, v]) =>
                v && (
                  <p key={k}>
                    <b>{k}</b> {v}
                  </p>
                ),
            )}
            {r.state === 'conflict' &&
              data.rows
                .filter((x) => x.term === r.term && x.version !== r.version)
                .map((x) => (
                  <p key={x.version} className="bg-amber-50 p-2">
                    Compare v{x.version} · {x.body.name} · {x.body.unit} · {x.body.rule} · {x.location}
                  </p>
                ))}
            {r.state !== 'approved' && (
              <fieldset disabled={!reason.trim()} className={row}>
                <button className={button} onClick={() => decide('existing', [r])}>
                  Dismiss proposal
                </button>
                {!r.stale && r.state === 'conflict' && (
                  <>
                    <button className={button} onClick={() => decide('separate', [r])}>
                      Keep under another code
                    </button>
                    <button className={button} onClick={() => decide('revise', [r])}>
                      Propose as revision
                    </button>
                  </>
                )}
                {drafts.includes(r) && (
                  <button className={primary} onClick={() => decide('approve', [r])}>
                    Approve definition
                  </button>
                )}
              </fieldset>
            )}
          </details>
        ))}
      </div>
      {!!drafts.length && (
        <button className={primary} disabled={!reason.trim()} onClick={() => decide('approve', drafts)}>
          Approve {drafts.length} filtered, undisputed drafts
        </button>
      )}
      <h3 className="font-semibold">Affected outputs</h3>
      <p>{data.affected.length ? data.affected.join(', ') : 'No pending definition changes.'}</p>
      {data.bindings.map((b, i) => (
        <p key={i} className="break-all">
          {surface[b.kind] || b.kind} · {b.details.name || b.target} · {b.alias} v{b.version} ·{' '}
          {b.affected
            ? 'Review needed'
            : b.kind === 'site'
              ? b.details.verified
                ? 'Verified'
                : 'Awaiting verification'
              : 'Bound'}
        </p>
      ))}
      <label className="block">
        Connect an approved definition{' '}
        <select className={field} value={selected} onChange={(e) => select(e.target.value)}>
          <option value="">Choose a definition</option>
          {approved.map((r) => (
            <option value={r.term} key={r.term}>
              {r.alias} · {r.body.name} · v{r.version} {r.body.executable ? '· Executable' : ''}
            </option>
          ))}
        </select>
      </label>
      {current && (
        <>
          <form
            className={row}
            onSubmit={(e) => {
              e.preventDefault();
              void send('bindArtifact', { ...binding(current), file: new FormData(e.currentTarget).get('file') });
            }}
          >
            <select className={field} aria-label="Project file" name="file">
              {files.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} v{f.revision}
                </option>
              ))}
            </select>
            <button disabled={!files.length} className={button}>
              Bind file revision
            </button>
          </form>
          {current.body.executable && <div className="w-full text-sm">
          <p>{current.alias} v{current.version} · {current.body.rule} · {current.body.unit} · {current.body.grain}</p>
          <p>{current.body.business?.rule} {current.body.business?.location}</p>
          <p>Dev must confirm the field IDs. Numerator {current.body.executable.fields?.[0]||'unmapped'} · Denominator {current.body.executable.fields?.[1]||'N/A'}</p>
          <p>Connecting a widget refreshes only that sector metric. Embedded charts, answers and exports keep their previous values.</p></div>}
          {current.kind === 'metric' &&
            info.reviews
              .filter((x) => x.linked)
              .map((x) => (
                <button
                  className={button}
                  key={x.id}
                  onClick={() =>
                    send('bindReview', { ...binding(current), review: x.id, reviewVersion: x.version })
                  }
                >
                  Bind Dev review · {x.title} v{x.version}
                </button>
              ))}
          {current.body.executable && (
            <>
              {info.prototypes &&
                info.sites
                  .filter((x) => x.linked && !x.required && x.private_preview)
                  .map((x) => (
                    <div key={x.id} className={row}>
                      <button
                        className={button}
                        onClick={() => {
                          if (
                            window.confirm(
                              'Add or replace the sector metric widget in a new private revision of ' +
                                x.name +
                                '? All visitors to a later published revision could see this name, unit and all sector periods.',
                            )
                          )
                            void send('connectSite', {
                              ...binding(current),
                              site: x.id,
                              draft: x.draft_revision,
                              siteVersion: x.version,
                            });
                        }}
                      >
                        Connect {x.name}
                      </button>
                      {data.bindings.some(
                        (b) => b.kind === 'site' && b.term === selected && b.target === x.id,
                      ) && (
                        <button
                          className={button}
                          onClick={() =>
                            send('verifyConnection', { ...binding(current), site: x.id, draft: x.draft_revision })
                          }
                        >
                          Verify widget
                        </button>
                      )}
                    </div>
                  ))}
              <h3 className="font-semibold">CHAMP responsibilities</h3>
              <p>
                Check the latest approved sector value on each run. Website checks remain separate. A source
                or definition change requires review.
              </p>
              {data.schedules.length === 0 && (
                <p>Use a project conversation in CHAMP to create and test a responsibility.</p>
              )}
              {data.schedules.map((s) => (
                <form
                  className={row}
                  key={s.id}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const input = new FormData(e.currentTarget);
                    void send('bindMonitor', {
                      ...binding(current),
                      schedule: s.id,
                      scheduleRevision: s.revision,
                      threshold: Number(input.get('threshold')),
                      operator: input.get('operator'),
                    });
                  }}
                >
                  <span>
                    {s.objective} · {s.state} · {s.last_success || 'Awaiting a successful check'}
                  </span>
                  <select className={field} name="operator" aria-label="Alert direction">
                    <option>below</option>
                    <option>above</option>
                  </select>
                  <input
                    name="threshold"
                    type="number"
                    step="any"
                    required
                    aria-label="Threshold"
                    className={field}
                  />
                  <button className={button} disabled={!s.last_success || s.state !== 'active'}>
                    Approve metric check
                  </button>
                </form>
              ))}
            </>
          )}
        </>
      )}
    </section>
  );
}
