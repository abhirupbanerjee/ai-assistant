'use client';

import { useEffect, useState } from 'react';

type Saved={id:string;origin:string;until:string;saved:boolean};
type Feed={sites:string[];profiles:Saved[];hours?:number};
const button='rounded border border-slate-300 bg-white px-2 py-1 font-medium text-blue-800 disabled:opacity-50';

export async function profileRequest(body:object) {
  const res=await fetch('/api/browser-sessions/profiles',{method:'POST',cache:'no-store',
    headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const data=await res.json();
  if (!res.ok) throw Error(data.error || 'Cloud sign-in unavailable.');
  return data;
}

export default function CloudSignIns({threadId,canOpen,onOpen}:{
  threadId:string;canOpen:boolean;onOpen:(id:string)=>void;
}) {
  const [open,setOpen]=useState(false);
  const [feed,setFeed]=useState<Feed>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    if (!open) return;
    let active=true;
    const refresh=()=>profileRequest({action:'list',threadId}).then(data=>{
      if (active) setFeed(data);
    }).catch(()=>{if (active) {setFeed(undefined);setError('Could not load cloud sign-ins.');}});
    void refresh();
    window.addEventListener('cloud-sign-ins',refresh);
    return ()=>{active=false;window.removeEventListener('cloud-sign-ins',refresh);};
  },[threadId,open]);
  async function act(action:'start'|'open'|'clear',origin:string,id?:string) {
    const prompt=action==='clear'?'Remove the saved sign-in and close all linked sessions for '+origin+'?':
      action==='open'?'Use your saved sign-in for '+origin+' in a new private Cloud session in this chat?':
      'Open '+origin+' in a new private Cloud session? After signing in, choose Remember sign-in to save it for up to '+feed?.hours+' hours.';
    if (!window.confirm(prompt)) return;
    setBusy(true);setError('');
    try {
      const data=await profileRequest({action,threadId,origin,id,consent:true,hours:feed?.hours});
      if (action==='clear') window.dispatchEvent(new Event('cloud-sign-ins'));
      else {setOpen(false);setFeed(undefined);onOpen(data.sessionId);}
    } catch(e) {
      window.dispatchEvent(new Event('cloud-sign-ins'));
      setError(e instanceof Error?e.message:'Unable to update sign-in.');
    } finally {setBusy(false);}
  }
  return <>
    <button type="button" aria-expanded={open} className="underline" onClick={()=>{setError('');setFeed(undefined);setOpen(!open);}}>Cloud sign-ins</button>
    {open && <section aria-label="Cloud sign-ins" className="max-h-[48vh] w-full space-y-2 overflow-auto rounded-lg border bg-white p-3 text-left text-xs text-slate-800">
      <h3 className="font-semibold">Private cloud sign-in</h3>
      <p>Ordinary sessions start fresh. Open a site here to sign in privately. Only use Return control when you want to share the current page with the assistant.</p>
      {!canOpen && <p>To open a session, choose Cloud or Auto, enable web access and disconnect any shared tab.</p>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {!feed && !error && <p role="status">Loading sign-ins…</p>}
      {feed && !feed.sites.length && <p>No approved sites available for this chat.</p>}
      {feed?.profiles.map(p=><div key={p.id} className="flex flex-wrap items-center gap-2 border-t pt-2">
        <span className="break-all">{p.origin} · {p.saved?'Expires '+new Date(p.until).toLocaleString():'Not saved. Finish in Sessions or clear to restart.'}</span>
        {p.saved && feed.sites.includes(p.origin) && <button type="button" className={button} disabled={busy || !canOpen}
          onClick={()=>void act('open',p.origin,p.id)}>Open privately</button>}
        <button type="button" className={button} disabled={busy} onClick={()=>void act('clear',p.origin,p.id)}>Clear site</button>
      </div>)}
      {feed?.sites.filter(site=>!feed.profiles.some(p=>p.origin===site)).map(site=><div key={site} className="flex flex-wrap items-center gap-2 border-t pt-2">
        <span className="break-all">{site}</span>
        <button type="button" className={button} disabled={busy || !canOpen} onClick={()=>void act('start',site)}>Sign in privately</button>
      </div>)}
    </section>}
  </>;
}
