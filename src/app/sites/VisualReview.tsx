'use client';

import { useEffect, useRef, useState } from 'react';
import type { SiteProject } from '@/lib/db/compat/site-projects';
import type { LayoutSnapshot } from '@/lib/site-hosting/layout-review';
import { reviewDocument } from '@/lib/site-hosting/review-frame';

const field = 'min-w-0 max-w-full rounded border border-gray-300 bg-white px-2 py-1.5';
const sizes = { Desktop: [1280, 900], Tablet: [768,1024], Mobile: [390, 844] } as const;
type Device = keyof typeof sizes;

async function request(project: Pick<SiteProject,'id'|'version'>, data: Record<string, unknown>, signal?: AbortSignal) {
  const res = await fetch('/api/user/sites', { method: 'POST', signal, cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: project.id, version: project.version, ...data }) });
  const result = await res.json();
  if (!res.ok) {
    if (res.status === 409) throw new Error('The project changed. Reload Websites to review the latest revision.');
    if (result.code === 'PAGE_NOT_FOUND') throw new Error('This page is absent from this revision.');
    throw new Error(result.error || 'Could not load this revision.');
  }
  return result;
}

export function Frame({ snapshot, device, onSelect, title }: { snapshot: LayoutSnapshot; device: Device; onSelect?: (region: string) => void; title?:string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const [width, height] = sizes[device];
  const [scale, setScale] = useState(1);
  const [overflow,measure] = useState<number>();
  const [doc] = useState(() => reviewDocument(crypto.randomUUID()));
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setScale(Math.min(1, entry.contentRect.width / width)));
    observer.observe(container.current!);
    function select(event: MessageEvent) {
      if (event.origin !== 'null' || event.source !== frame.current?.contentWindow) return;
      if (title && event.data?.channel === 'site-width' && Number.isSafeInteger(event.data.overflow) && event.data.overflow >= 0) {
        measure(event.data.overflow);
        return;
      }
      if (!onSelect || event.data?.channel !== 'site-region') return;
      const region = event.data.region;
      if (typeof region === 'string' && region.length <= 700 &&
          /^body(?: > [a-z][a-z0-9-]*:nth-of-type\([1-9][0-9]*\))*$/.test(region)) onSelect(region);
    }
    window.addEventListener('message', select);
    return () => { observer.disconnect(); window.removeEventListener('message', select); };
  }, [onSelect, width, title]);
  return <>{title && overflow!==undefined && <p className={'my-1 text-xs '+(overflow?'text-amber-800':'text-emerald-800')}>
    {width} px · {overflow?overflow+' px horizontal overflow':'No horizontal overflow detected'}
  </p>}<div ref={container} className="mx-auto overflow-hidden rounded border bg-white" style={{ maxWidth: width, height: scale * height }}>
    <iframe ref={frame} sandbox="allow-scripts" referrerPolicy="no-referrer" title={title ?? (onSelect ? 'Select a page region' : 'Comparison revision')}
      srcDoc={doc} style={{ width, height, border: 0, transform: 'scale(' + scale + ')', transformOrigin: 'top left' }}
      onLoad={() => frame.current?.contentWindow?.postMessage({ channel: 'site-layout', snapshot, interactive: !!onSelect, measure: !!title }, '*')} />
  </div></>;
}

export function Layout({ project, revision, path, device, onSelect, onPages }: {
  project: Pick<SiteProject,'id'|'version'>; revision: string; path: string; device: Device;
  onSelect?: (region: string) => void; onPages?: (pages: string[]) => void;
}) {
  const [snapshot, setSnapshot] = useState<LayoutSnapshot>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    request(project, { action: 'layout', revision, path }, controller.signal).then((result: LayoutSnapshot) => {
      if (!controller.signal.aborted) { setSnapshot(result); onPages?.(result.pages); }
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [project, revision, path, onPages]);
  if (error) return <p role="alert" className="p-3 text-red-700">{error}</p>;
  if (!snapshot) return <p role="status" className="p-3">Loading layout…</p>;
  return <Frame key={device} snapshot={snapshot} device={device} onSelect={onSelect} />;
}

export default function VisualReview({ project, initialPage, initialRevision }: {
  project: SiteProject; initialPage?: string; initialRevision?: string;
}) {
  const current = (project.stage === 'maintain' ? project.live_revision : project.draft_revision) ?? project.live_revision;
  const revisions = [...new Set([project.live_revision, project.draft_revision, ...Object.keys(JSON.parse(project.revision_inventory)).reverse()])]
    .filter((id): id is string => !!id && id !== current);
  const [open, setOpen] = useState(!!initialPage);
  const [device, setDevice] = useState<Device>('Desktop');
  const [pages, setPages] = useState<string[]>([]);
  const [path, setPath] = useState(initialPage || 'index.html');
  const [compare, setCompare] = useState(initialRevision && revisions.includes(initialRevision) ? initialRevision : '');
  const [reset, setReset] = useState(0);
  const [region, setRegion] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!current) return null;
  const label = (id: string) => (id === project.live_revision ? 'Live' : id === project.draft_revision ? 'Draft' : 'Revision') + ' · ' + id.slice(0, 8);
  async function edit() {
    setBusy(true); setError('');
    try {
      // Revalidate version and page membership immediately before leaving.
      await request(project, { action: 'source', revision: current, path, offset: 0 });
      const prompt = [
        'Use site_project to edit website ' + project.id + ' (version ' + project.version + '). Inspect first. Stop if the version has changed.',
        'Base revision ' + current + ', page ' + path + ', ' + device + ' ' + sizes[device].join('×') + '.',
        'Target ' + (region || 'the whole page') + '.',
        compare && 'Comparison revision ' + compare + ' is for reference only.',
        'Read the selected source. Follow the project stages and use baseRevision with only the changed files. Leave a new private preview for my review.',
        'Requested change — ' + note.trim(),
      ].filter(Boolean).join('\n');
      const key = crypto.randomUUID();
      sessionStorage.setItem('site-edit:' + key, prompt);
      window.location.assign('/chat?siteEdit=' + key);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not open chat.'); setBusy(false); }
  }
  return <section aria-label="Visual review" className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
    <button className="font-semibold text-blue-800" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? 'Hide visual review' : 'Review layout and edit in chat'}
    </button>
    {open && <>
      <p className="text-sm">Click a region in the current layout or describe a whole-page change. This static view excludes scripts and visitor data. Use the private preview for interactive testing.</p>
      {initialRevision && initialRevision !== current && <p role="status" className="text-sm text-amber-800">The linked revision differs from the current version. Changes will target {label(current)}.</p>}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label>Page <select className={field} value={path} onChange={e => { setPath(e.target.value); setRegion(''); }}>
          {[...new Set(['index.html', ...pages, path])].map(page => <option key={page}>{page}</option>)}
        </select></label>
        {(['Desktop', 'Tablet', 'Mobile'] as const).map(size => <button key={size} aria-pressed={device === size}
          className={device === size ? 'rounded bg-slate-900 px-3 py-2 text-white' : field}
          onClick={() => { setDevice(size); setRegion(''); }}>{size}</button>)}
        <label>Compare with <select className={field} value={compare} onChange={e => setCompare(e.target.value)}>
          <option value="">None</option>{revisions.map(id => <option key={id} value={id}>{label(id)}</option>)}
        </select></label>
      </div>
      <div className={'grid gap-3 ' + (compare ? 'lg:grid-cols-2' : '')}>
        <div className="min-w-0"><p className="mb-1 text-sm font-medium">{label(current)} · {sizes[device].join(' × ')}</p>
          <Layout key={path + ':' + reset} project={project} revision={current} path={path} device={device} onSelect={setRegion} onPages={setPages} />
        </div>
        {compare && <div className="min-w-0"><p className="mb-1 text-sm font-medium">{label(compare)} · reference</p>
          <Layout key={compare + path} project={project} revision={compare} path={path} device={device} />
        </div>}
      </div>
      <p aria-live="polite" className="break-words text-sm">{region || 'Entire page'} {region && <button className="text-blue-700 underline" onClick={() => { setRegion(''); setReset(value => value + 1); }}>Clear selection</button>}</p>
      <label className="block text-sm font-medium">What should change?
        <textarea className={field + ' mt-1 block w-full font-normal'} value={note} maxLength={2000} rows={3}
          onChange={e => setNote(e.target.value)} placeholder="Make this heading smaller on phones." />
      </label>
      <button disabled={busy || !note.trim() || !pages.includes(path)} onClick={edit}
        className="rounded bg-blue-700 px-3 py-2 text-white disabled:opacity-40">Edit in chat</button>
      <span className="ml-2 text-sm text-slate-600">Review the message before sending.</span>
      {error && <p role="alert" className="text-red-700">{error}</p>}
    </>}
  </section>;
}
