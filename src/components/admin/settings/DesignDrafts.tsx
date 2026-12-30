'use client';
import { useState } from 'react';
import type { Design } from '@/lib/design-library/catalog';
import { exchangePacket, transfer, validateTransfer } from '@/lib/design-library/exchange';
import { questions, type Candidate } from '@/lib/design-library/definitions';
import { bridges } from '@/lib/design-library/story-guidance';

const button = 'rounded border px-3 py-2 disabled:opacity-50';
export function DesignDrafts({
  eligible,
  canAuthor,
  busy,
  entries,
  send,
  layouts,
  asset,
}: {
  eligible: boolean;
  canAuthor: boolean;
  busy: boolean;
  entries: Candidate[];
  send: (command: object) => Promise<void>;
  layouts: (Design & { disabled: boolean })[];
  asset: (key: string) => string;
}) {
  const [target, setTarget] = useState('solution-overview');
  const [external, setExternal] = useState(false);
  const [json, setJson] = useState('');
  const [error, setError] = useState('');
  const current = entries.find((e) => e.id === target && e.status === 'published');
  const available = layouts.filter((d) => !d.disabled);
  const base = available.find((d) => d.id === (current?.definition.baseId ?? target));
  const allowed = eligible && !!base && (external || canAuthor);
  const download = () => {
    if (!base) return;
    const packet = exchangePacket(base, available, current);
    const href = URL.createObjectURL(
      new Blob([JSON.stringify(packet, null, 2)], { type: 'application/json' }),
    );
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = target + '-design.json';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  };
  return (
    <section className="space-y-3 border-t pt-4">
      <h3 className="font-semibold">Template and storyboard studio</h3>
      <p>
        Request a reusable design or revise a published version. CHAMP checks the rendered slides before
        sending a draft here for your approval.
      </p>
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const f = new FormData(event.currentTarget);
          let proposal;
          setError('');
          if (external) {
            try {
              const input = JSON.parse(json);
              const result = transfer.safeParse(input.template ?? input);
              if (!result.success)
                return setError(
                  'Invalid design. Check ' +
                    result.error.issues
                      .slice(0, 3)
                      .map((i) => i.path.join('.') || 'JSON fields')
                      .join(', '),
                );
              proposal = result.data;
              validateTransfer(proposal, base!.id, current?.id, available, current);
            } catch {
              return setError('Check the JSON, source version, supported recipes and required templates.');
            }
          }
          void send({
            action: 'manual',
            confirmed: f.has('confirmed'),
            request: {
              mode: 'manual',
              proposal,
              baseId: current?.definition.baseId ?? target,
              revise: current?.id,
              brief: f.get('brief'),
              storyboardOnly: f.has('storyboardOnly'),
            },
          });
        }}
      >
        <label>
          Starting template
          <select
            className="block w-full"
            value={target}
            onChange={(e) => {
              setTarget(e.target.value);
              setJson('');
              setError('');
            }}
          >
            <optgroup label="New design">
              {available.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.id}
                </option>
              ))}
            </optgroup>
            <optgroup label="Revise a published design">
              {entries
                .filter((e) => e.status === 'published')
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.definition.baseId} · {e.id} v{e.version}
                  </option>
                ))}
            </optgroup>
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <button
            className={button}
            type="button"
            disabled={!base || available.length < 2}
            onClick={download}
          >
            Export for ChatGPT or Claude
          </button>
          <label>
            <input
              type="checkbox"
              checked={external}
              onChange={(e) => {
                setExternal(e.target.checked);
                setError('');
              }}
            />{' '}
            Import a revised definition
          </label>
        </div>
        {external && (
          <div className="space-y-2">
            <p>
              Attach the exported JSON to your conversation and ask for the revised template object. Paste the
              result here or select its JSON file. CHAMP skips search and authoring and charges only for
              independent review.
            </p>
            <input
              aria-label="Upload revised design"
              type="file"
              accept=".json,application/json"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                setJson('');
                if (!file) return;
                if (file.size > 64000) return setError('Choose a JSON file under 64 KB.');
                try {
                  setJson(await file.text());
                  setError('');
                } catch {
                  setError('Unable to read JSON file.');
                }
              }}
            />
            <textarea
              aria-label="Revised template JSON"
              className="block w-full rounded border p-2 font-mono"
              required
              rows={5}
              value={json}
              maxLength={64000}
              onChange={(e) => {
                setJson(e.target.value);
                setError('');
              }}
            />
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        <label>
          Design brief
          <textarea
            required
            minLength={8}
            maxLength={1200}
            rows={3}
            name="brief"
            className="block w-full rounded border p-2"
            placeholder="Trace one fictional request from intake through processing, timeout recovery and deployment."
          />
        </label>
        <label>
          <input name="storyboardOnly" type="checkbox" /> Keep the visual style and change only the storyboard
        </label>
        <label>
          <input name="confirmed" type="checkbox" required /> This brief is generic and may be sent to both
          configured providers. It contains no private or client information.
        </label>
        <div>
          <button type="submit" className={button} disabled={busy || !allowed}>
            Run CHAMP now
          </button>
        </div>
        {!allowed && (
          <p>
            Check pilot approval, pause, enabled model prices and vision support, search price and monthly
            balance below.
          </p>
        )}
      </form>
      <p>
        {entries.filter((e) => e.status === 'pending').length} awaiting review ·{' '}
        {entries.filter((e) => e.status === 'published').length} published
      </p>
      {entries.map(({ id, version, definition: d, status, cost, evidence: e }) => {
        const key = id + '-v' + version;
        const image = (suffix: string, label: string) => (
          <a href={asset(key + suffix)} target="_blank" rel="noreferrer">
            <img loading="lazy" className="w-full rounded border" alt={label} src={asset(key + suffix)} />
            {label}
          </a>
        );
        const actions =
          status === 'pending'
            ? ['publish', 'reject']
            : status === 'published'
              ? ['disable']
              : status === 'disabled' || status === 'retired'
                ? ['restore']
                : [];
        return (
          <details key={key} className="rounded border p-3">
            <summary className="cursor-pointer">
              {d.baseId} · {id} v{version} · {status}
            </summary>
            <div className="mt-3 space-y-3">
              <p>
                {e.author} → {e.reviewer} · {(Number(cost) / 1000000).toFixed(4)} USD including reservations ·
                Compared with {e.reference}
              </p>
              <p>
                {Object.values(d.draft.style).join(' · ')}
                {d.draft.regions &&
                  ' · ' + d.draft.regions.names + ' ' + d.draft.regions.primaryPercent + '%'}{' '}
                · Carry {d.draft.carry} across slides
              </p>
              {e.grades.length > 0 && (
                <>
                  <p>{e.grades.filter((g) => g.better).length} of 3 wins · no regressions</p>
                  <div className="grid gap-2 md:grid-cols-2">
                    {image('-before', 'Reference')}
                    {image('-after', 'Candidate')}
                  </div>
                </>
              )}
              <ol className="grid gap-3 md:grid-cols-2">
                {d.draft.steps.map((s, i) => (
                  <li key={s.template}>
                    {image('-' + i, i + 1 + '. ' + questions[s.question])}
                    <p>
                      {s.template} · require {s.evidence} · {s.missing} if missing
                    </p>
                    <p>{bridges[s.transition]}</p>
                  </li>
                ))}
              </ol>
              <p>
                {e.sources.length ? 'Sources ' : 'Imported definition · no public search'}
                {e.sources.map((url, i) => (
                  <a key={i} href={url} target="_blank" rel="noreferrer" className="mr-3 underline">
                    Source {i + 1}
                  </a>
                ))}
              </p>
              <div className="flex flex-wrap gap-2">
                <a className={button} href={asset(key + '-deck')}>
                  Download editable PowerPoint
                </a>
                {actions.map((decision) => (
                  <button
                    type="button"
                    key={decision}
                    disabled={busy}
                    className={button}
                    onClick={() => void send({ action: 'catalogue', id, version, decision })}
                  >
                    {decision === 'publish'
                      ? 'Approve and publish'
                      : decision[0].toUpperCase() + decision.slice(1)}
                  </button>
                ))}
              </div>
            </div>
          </details>
        );
      })}
    </section>
  );
}
