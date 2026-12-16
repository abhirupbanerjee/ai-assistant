'use client';

import {useState} from 'react';
import {Frame} from './VisualReview';
import type {LayoutSnapshot} from '@/lib/site-hosting/layout-review';
const button='rounded-lg border bg-white px-3 py-2 font-medium hover:bg-slate-100 disabled:opacity-50';
const primary='rounded-lg bg-indigo-700 px-4 py-2 font-semibold text-white hover:bg-indigo-800 disabled:opacity-50';
export type Saved={site:string;slug:string;revision:string;version:number};
export type Device='Desktop'|'Tablet'|'Mobile';

export function SavedWebsite({saved,path='index.html'}:{saved:Saved;path?:string}) {
  const [error,warn]=useState('');
  function refine() {
    try {
      const key=crypto.randomUUID();
      const message=[
        'Use site_project to inspect my website '+saved.site+' at version '+saved.version+'. Stop if the version or draft changed.',
        'Start from private revision '+saved.revision+'. Read the source and use baseRevision with only the changed files.',
        'Preserve other pages and data access. Use original code and permitted assets. Leave a private preview for review.',
        'My requested changes for '+path+' — ',
      ].join('\n');
      sessionStorage.setItem('site-edit:'+key,message);
      location.assign('/chat?siteEdit='+key);
    } catch {warn('Could not prepare the chat draft. Open Websites to continue.');}
  }
  const params=new URLSearchParams({edit:saved.slug,page:path.endsWith('.html')?path:'index.html',revision:saved.revision});
  return <div className="space-y-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4">
    <p role="status" className="break-all font-semibold">Private preview saved · {saved.revision}</p>
    <p>The live website is unchanged. Verify the revision in Websites before approving and deploying it separately.</p>
    <div className="flex flex-wrap gap-2">
      <a href={'/sites?'+params} className={primary}>Review in Websites</a>
      <a href={'/dev?site='+encodeURIComponent(saved.site)} className={button}>Inspect new revision</a>
      <button className={button} onClick={refine}>Draft a change request in Chat</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function Devices({device,set}:{device:Device;set:(value:Device)=>void}) {
  return <div className="flex flex-wrap gap-2">{(['Desktop','Tablet','Mobile'] as const).map(d=>
    <button type="button" key={d} aria-pressed={device===d} onClick={()=>set(d)} className={d===device?primary:button}>{d}</button>)}</div>;
}

export function CompareWebsite({site,version,head,path,draft}:{site:string;version:number;head:string;path:string;draft:string}) {
  const [snapshot,show]=useState<LayoutSnapshot>();
  const [device,set]=useState<Device>('Mobile');
  const [error,warn]=useState('');
  const [busy,lock]=useState(false);
  const [proposal,stage]=useState('');
  if (!/\.(html|css)$/.test(path)) return null;
  async function compare() {
    lock(true);warn('');
    try {
      const response=await fetch('/api/user/sites',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:site,version,action:'layout',revision:head,path:path.endsWith('.html')?path:'index.html'})});
      const result=await response.json();
      if (!response.ok || result.revision!==head) throw Error();
      show(result);stage(draft);
    } catch {warn('Layout unavailable. Reopen the current website revision.');}
    finally {lock(false);}
  }
  const after=snapshot && (path.endsWith('.html')?{...snapshot,html:proposal}:{...snapshot,styles:{...snapshot.styles,[path]:proposal}});
  return <section className="space-y-2">
    <button className={button} disabled={busy} onClick={()=>snapshot && proposal===draft?show(undefined):void compare()}>
      {snapshot && proposal===draft?'Hide layouts':'Compare layouts'}</button>
    {error && <p role="alert">{error}</p>}
    {snapshot && after && proposal===draft && <>
      <Devices device={device} set={set}/>
      <p>Static comparison of {snapshot.path}. Scripts and visitor data are excluded.</p>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="min-w-0">Pinned<Frame key={device} device={device} snapshot={snapshot} title="Pinned page"/></div>
        <div className="min-w-0">Proposed<Frame key={device} device={device} snapshot={after} title="Proposed page"/></div>
      </div>
    </>}
  </section>;
}
