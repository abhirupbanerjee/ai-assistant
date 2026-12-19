'use client';
import { useState } from 'react';
import type { Info } from './page';

const control = 'rounded border bg-white p-2 disabled:opacity-50';
type Preview = {
  ticket: string;
  diff?: { changes: { path: string; change: string; before?: string }[] };
  digest: string;
  filename: string;
  bytes: number;
  destination: Record<string, unknown>;
  manifest: { entries: { path: string; bytes: number; sha256: string }[] };
};
export default function Handover({ info }: { info: Info }) {
  const [kind, dest] = useState('zip'),
    [existing, update] = useState(false),
    [preview, show] = useState<Preview>(),
    [busy, lock] = useState(false),
    [message, tell] = useState('');
  const [retry, resume] = useState<string>();
  const [mode, choose] = useState('zip');
  const cloud = kind === 'drive' || kind === 'onedrive';
  const sites = info.sites.filter((s) => s.linked && s.draft_revision);
  const documents = info.files.filter((f) => !f.stale && /\.(docx|xlsx|pptx|pdf|md)$/i.test(f.name));
  async function submit(data: FormData) {
    if (busy) return;
    lock(true);
    tell('');
    const site = sites.find((s) => s.id === data.get('site'));
    const destination =
      kind === 'github'
        ? {
            kind,
            name: data.get('name'),
            repo: existing ? Number(data.get('repo')) : 0,
            head: existing ? data.get('head') : undefined,
          }
        : cloud
          ? { kind, folder: data.get('folder'), mode }
          : { kind };
    try {
      const response = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: info.p.id,
          version: info.p.version,
          destination,
          selection: {
            site: site?.id,
            revision: site?.draft_revision,
            design: data.has('design'),
            verified: data.has('verified'),
            files: data.getAll('files'),
          },
          action: preview ? 'packageDeliver' : 'packagePreview',
          retry,
          ticket: preview?.ticket,
          digest: preview?.digest,
          approved: !!preview,
        }),
      });
      if (!response.ok) throw Error((await response.json()).error || 'Delivery unavailable');
      if (!preview) {
        show(await response.json());
        return;
      }
      if (kind === 'zip') {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await response.blob());
        a.download = preview.filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        tell('Download prepared · ' + preview.filename);
      } else {
        const result = await response.json();
        resume(result.retry);
        tell(JSON.stringify(result, null, 2));
      }
      show(undefined);
    } catch (error) {
      show(undefined);
      tell(error instanceof Error ? error.message : 'Check the destination before retrying.');
    } finally {
      lock(false);
    }
  }
  return (
    <details className="rounded border bg-white p-4">
      <summary className="cursor-pointer font-semibold">Project handover · Source and documentation</summary>
      <form
        className="pt-3"
        onChange={() => {
          show(undefined);
          resume(undefined);
          tell('');
        }}
        onSubmit={(e) => {
          e.preventDefault();
          void submit(new FormData(e.currentTarget));
        }}
      >
        <fieldset disabled={busy} className="grid gap-3">
          <label>
            Destination{' '}
            <select
              className={control}
              value={kind}
              onChange={(e) => {
                dest(e.target.value);
                choose('zip');
              }}
            >
              <option value="zip">Download ZIP</option>
              <option value="github" disabled={!info.github}>
                GitHub · private repository
              </option>
              <option value="drive" disabled={!info.drive}>
                Google Drive
              </option>
              <option value="onedrive" disabled={!info.onedrive}>
                OneDrive
              </option>
            </select>
          </label>
          {kind === 'github' && (
            <>
              <input
                required
                className={control}
                aria-label="GitHub owner and repository"
                name="name"
                placeholder="owner/repository"
              />
              <label>
                <input type="checkbox" checked={existing} onChange={(e) => update(e.target.checked)} /> Use an
                authorised existing private repository and open a pull request
              </label>
              {existing ? (
                <>
                  <input
                    required
                    className={control}
                    name="repo"
                    type="number"
                    min="1"
                    placeholder="Numeric repository ID"
                  />
                  <input
                    required
                    className={control}
                    name="head"
                    pattern="[a-f0-9]{40}"
                    placeholder="Reviewed default branch commit SHA"
                  />
                </>
              ) : (
                <p>Creates a private repository for the connected account and commits the selected files.</p>
              )}
            </>
          )}
          {cloud && (
            <>
              <input
                required
                className={control}
                name="folder"
                aria-label="Destination folder"
                defaultValue={'Project-v' + info.p.version}
              />
              <select
                className={control}
                aria-label="Upload format"
                value={mode}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="zip">One ZIP</option>
                <option value="documents">Individual documents and manifest</option>
              </select>
            </>
          )}
          {mode === 'zip' && (
            <label>
              Static front end{' '}
              <select className={control} name="site">
                <option value="">No Site</option>
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} · draft {s.draft_revision}
                  </option>
                ))}
              </select>
            </label>
          )}
          {info.design && !info.design.stale && (
            <label>
              <input type="checkbox" name="design" /> Markdown documentation and test results from design v
              {info.design.revision}
            </label>
          )}
          {documents.length > 0 && (
            <details>
              <summary>Include original documents</summary>
              {documents.map((f) => (
                <label className="block" key={f.id}>
                  <input name="files" type="checkbox" value={f.id} /> {f.name} v{f.revision}
                </label>
              ))}
            </details>
          )}
          {info.integration && (
            <label>
              <input type="checkbox" name="verified" /> Require approved calculations and a verified managed
              Site if selected. Only presentations reviewed against the selected Site can be included as
              originals.
            </label>
          )}
          <p>
            Inspect the package before sharing. Static exports exclude hosted login and stored records.
            Embedded data remains in the source.
          </p>
          {preview && (
            <div className="break-all">
              <strong>
                {preview.filename} · {preview.bytes} bytes
              </strong>
              <p>{preview.digest}</p>
              {preview.manifest.entries.map((e) => (
                <p key={e.path}>
                  {preview.diff?.changes.find((c) => c.path === e.path)?.change} {e.path} · {e.bytes} bytes ·{' '}
                  {e.sha256.slice(0, 12)}
                </p>
              ))}
            </div>
          )}
          <button className={control} type="submit">
            {busy
              ? 'Working…'
              : !preview
                ? retry
                  ? 'Review remaining files'
                  : 'Review package'
                : kind === 'zip'
                  ? 'Download ZIP'
                  : kind === 'github'
                    ? existing
                      ? 'Confirm commit and pull request'
                      : 'Confirm private repository and commit'
                    : 'Confirm upload to ' + (kind === 'drive' ? 'Google Drive' : 'OneDrive')}
          </button>
          {message && (
            <pre role="status" className="whitespace-pre-wrap break-all">
              {message}
            </pre>
          )}
        </fieldset>
      </form>
    </details>
  );
}
