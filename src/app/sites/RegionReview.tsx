'use client';

import { useState, type PointerEvent } from 'react';
import type { ReviewReport } from '@/lib/site-hosting/review';

type Point = { x: number; y: number };
type Screenshot = { src: string; width: number; height: number };
const button = 'rounded border border-blue-700 px-3 py-2 text-blue-800 disabled:opacity-40';
const limits = 16384;

export default function RegionReview({ id, version, revision, busy, act }: {
  id: string; version: number; revision: string; busy: boolean;
  act: (action: string, extra: Record<string, unknown>) => Promise<void>;
}) {
  const [pages, setPages] = useState<string[]>([]);
  const [page, setPage] = useState('index.html');
  const [report, setReport] = useState<ReviewReport>();
  const [shot, setShot] = useState<Screenshot>();
  const [anchor, setAnchor] = useState<Point>();
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number }>();
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState('');
  const [comment, setComment] = useState('');

  function choose(image?: Screenshot) {
    setAnchor(undefined); setBox(undefined); setShot(image); setError('');
  }
  async function run(work: () => Promise<void>) {
    setWaiting(true); setError('');
    try { await work(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Review failed'); }
    finally { setWaiting(false); }
  }
  async function load(action: 'reviewPages' | 'responsive') {
    const res = await fetch('/api/user/sites', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, id, version, revision, page }) });
    const data = await res.json();
    if (!res.ok) {
      const errors: Record<string,string> = {
        LAYOUT_REVIEW_DISABLED: 'Cloud layout reviews are disabled. You can still mark a local screenshot.',
        REVIEW_UNAVAILABLE: 'The preview worker is unavailable or could not render this page. Try again or choose a local screenshot.',
        BROWSER_QUOTA_REACHED: 'The daily browser limit has been reached. You can still mark a local screenshot.',
      };
      throw new Error(errors[data.code] || (res.status === 409 ? 'The draft or policy changed. Reload before continuing.' : 'Review unavailable.'));
    }
    if (action === 'reviewPages') setPages(data.pages);
    else { setReport(data.report); choose(); }
  }
  async function capture() {
    if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('Tab capture is unavailable. Choose a local screenshot.');
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    try {
      if (stream.getVideoTracks()[0]?.getSettings().displaySurface !== 'browser') throw new Error('Choose a browser tab to capture.');
      const video = document.createElement('video');
      video.muted = true; video.srcObject = stream;
      await video.play();
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      if (!canvas.width || !canvas.height || Math.max(canvas.width, canvas.height) > limits) throw new Error('Unsupported capture size.');
      canvas.getContext('2d')!.drawImage(video, 0, 0);
      choose({ src: canvas.toDataURL('image/jpeg'), width: canvas.width, height: canvas.height });
    } finally { stream.getTracks().forEach(track => track.stop()); }
  }
  function point(e: PointerEvent<HTMLDivElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const pixel = (fraction: number, size: number) => Math.round(Math.max(0, Math.min(1, fraction)) * size);
    return { x: pixel((e.clientX-r.left)/r.width, shot!.width), y: pixel((e.clientY-r.top)/r.height, shot!.height) };
  }
  function drag(e: PointerEvent<HTMLDivElement>) {
    if (!anchor || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const { x, y } = point(e);
    setBox({ x: Math.min(anchor.x,x), y: Math.min(anchor.y,y), w: Math.abs(x-anchor.x), h: Math.abs(y-anchor.y) });
  }
  return <details className="rounded border bg-white p-3 text-sm" onToggle={e => {
    if (e.currentTarget.open && !pages.length && !waiting) void run(() => load('reviewPages'));
  }}>
    <summary className="cursor-pointer font-semibold">Annotate a screenshot or compare cloud viewports</summary>
    <fieldset className="mt-3 space-y-3" disabled={busy || waiting}>
      <label>Preview page <select className="rounded border p-1" value={page} onChange={e => {
        choose(); setReport(undefined); setPage(e.target.value); setComment('');
      }}>{(pages.length ? pages : [page]).map(file => <option key={file}>{file}</option>)}</select></label>
      <p>Open the chosen page in the private preview. Capture its tab or select a screenshot from your device. Desktop images stay in this tab. Only the selection and comment are saved.</p>
      <div className="flex flex-wrap items-center gap-2">
        <button className={button} onClick={() => void run(capture)}>Capture tab</button>
        <input type="file" aria-label="Local screenshot" accept="image/png,image/jpeg,image/webp" onChange={e => {
          const file = e.target.files?.[0]; e.target.value = '';
          if (file) void run(async () => {
            if (file.size > 10000000 || !['image/png','image/jpeg','image/webp'].includes(file.type)) throw new Error('Choose a PNG, JPEG or WebP up to 10 MB.');
            const reader = new FileReader();
            const src = await new Promise<string>((resolve,reject) => {
              reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file);
            });
            const img = new Image(); img.src = src; await img.decode();
            if (Math.max(img.naturalWidth,img.naturalHeight) > limits) throw new Error('Screenshot too large.');
            choose({ src, width: img.naturalWidth, height: img.naturalHeight });
          });
        }} />
        <button className={button} onClick={() => void run(() => load('responsive'))}>Compare cloud viewports</button>
      </div>
      {waiting && <p role="status">Preparing review…</p>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {report && <>
        <p>Advisory only. Select a screenshot to annotate. Counts cover missing local page links.{report.resourceErrors && ' Some resources failed or were blocked.'}</p>
        <div className="grid gap-2 sm:grid-cols-3">{report.views.map(({ width, height, overflow, brokenLinks, truncated, jpeg }) =>
          <button key={width} className="rounded border p-2 hover:border-blue-700" onClick={() => choose({ src: 'data:image/jpeg;base64,'+jpeg, width, height })}>
            <img className="h-32 w-full object-contain" src={'data:image/jpeg;base64,'+jpeg} alt={width+' px preview'} />
            {width} × {height} · {overflow ? 'Horizontal overflow' : 'Fits width'} · {brokenLinks} missing links{truncated && ' (first 100)'}
          </button>)}</div>
      </>}
      {shot && <>
        <p>Drag over the area to change or select the whole image.</p>
        <div className="relative touch-none select-none cursor-crosshair" style={{ maxWidth: shot.width }} onPointerDown={e => {
          if (!e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId); setAnchor(point(e)); setBox(undefined);
        }} onPointerMove={drag} onPointerUp={e => { drag(e); setAnchor(undefined); }} onPointerCancel={() => setAnchor(undefined)}>
          <img style={{ display: 'block', width: '100%' }} alt="Selected page for annotation" draggable={false} src={shot.src} />
          {box && <span className="absolute border-2 border-blue-700 bg-blue-500/20 ring-1 ring-white" style={{
            left: box.x/shot.width*100+'%', top: box.y/shot.height*100+'%', width: box.w/shot.width*100+'%', height: box.h/shot.height*100+'%',
          }} />}
        </div>
        <button className={button} onClick={() => setBox({ x:0, y:0, w:shot.width, h:shot.height })}>Select whole image</button>
        <button className="ml-3 underline" onClick={() => choose()}>Clear image</button>
        <label className="block">Requested change<textarea className="block w-full rounded border p-2" rows={3} maxLength={3000}
          value={comment} onChange={e => setComment(e.target.value)} /></label>
        <p>This copies the current preview into a new draft and clears approval. You can review the request in chat before sending it.</p>
        <button className={button} disabled={!box?.w || !box.h || !comment.trim()} onClick={() => void act('annotate', {
          revision, page, content: comment, region: { ...box, width: shot.width, height: shot.height },
        })}>Create draft with feedback</button>
      </>}
    </fieldset>
  </details>;
}
