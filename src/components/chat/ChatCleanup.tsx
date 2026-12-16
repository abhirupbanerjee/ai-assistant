'use client';

import { useEffect, useState } from 'react';
import { History } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import Portal from '@/components/ui/Portal';
import type { Expiring, PersonalView } from '@/lib/retention-policy';

const endpoint='/api/threads/retention';
const button='min-h-10 rounded-lg border border-slate-300 px-3 py-2 font-medium disabled:opacity-50';
const date=(value:string)=>new Date(value).toLocaleString();

type Props = {
  current?:string|null;
  refresh?:()=>Promise<void>;
  onDeleted:()=>void;
  noticeOnly?:boolean;
};

export default function ChatCleanup({current,refresh,onDeleted,noticeOnly=false}:Props) {
  const [open,setOpen]=useState(false);
  const [unassigned,setUnassigned]=useState(false);
  const [page,setPage]=useState(0);
  const [version,reload]=useState(0);
  const [warning,setWarning]=useState({count:0,unassigned:false});
  const [confirm,setConfirm]=useState<Expiring>();
  const [view,setView]=useState<PersonalView>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);

  useEffect(()=>{
    if (!noticeOnly) return;
    let controller:AbortController|undefined;
    const update=()=>{
      if (document.hidden) return;
      controller?.abort();
      controller=new AbortController();
      const {signal}=controller;
      void fetch(endpoint+'?warnings=1',{signal,cache:'no-store'})
        .then(async response=>{
          if (!response.ok) return;
          const data=await response.json();
          if (!signal.aborted) setWarning(data);
        }).catch(()=>{ /* Keep Chat usable if notices are unavailable. */ });
    };
    update();
    const timer=setInterval(update,3600000);
    window.addEventListener('retention-change',update);
    document.addEventListener('visibilitychange',update);
    return ()=>{
      clearInterval(timer);
      controller?.abort();
      window.removeEventListener('retention-change',update);
      document.removeEventListener('visibilitychange',update);
    };
  },[noticeOnly]);

  useEffect(()=>{
    if (!open) return;
    const controller=new AbortController();
    setView(undefined);
    setConfirm(undefined);
    setError('');
    const query=new URLSearchParams({unassigned:unassigned?'1':'0',offset:String(page*50)});
    void fetch(endpoint+'?'+query,{signal:controller.signal,cache:'no-store'}).then(async response=>{
      if (!response.ok) throw Error();
      const data=await response.json();
      if (!controller.signal.aborted) setView(data);
    }).catch(()=>{if (!controller.signal.aborted) setError('Could not load retention settings.');});
    return ()=>controller.abort();
  },[open,unassigned,page,version]);

  function show(legacy:boolean) {
    setView(undefined);
    setPage(0);
    setUnassigned(legacy);
    setOpen(true);
  }

  async function act(chat:Expiring,pin:boolean) {
    if (!view || busy) return;
    setBusy(true);
    setError('');
    try {
      const response=pin ? await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'pin',id:chat.id,scope:view.scope})}) :
        await fetch('/api/threads/'+encodeURIComponent(chat.id),{method:'DELETE'});
      if (!response.ok) throw Error();
      window.dispatchEvent(new Event('retention-change'));
      if (!pin && current===chat.id) {setOpen(false); onDeleted(); return;}
      await refresh?.();
      if (page && view.chats.length===1) setPage(page-1);
      reload(n=>n+1);
    } catch {
      setError('Could not update the chat. Refresh and try again.');
    } finally {
      setBusy(false);
      setConfirm(undefined);
    }
  }

  return <>
    {noticeOnly ? (warning.count>0 && <button type="button" onClick={()=>show(warning.unassigned)}
      className="min-h-9 shrink-0 bg-amber-50 px-3 py-2 text-sm text-amber-950 hover:underline">
      {warning.count} {warning.count===1?'chat is':'chats are'} due for deletion soon. Review chats
    </button>) : <button type="button" onClick={()=>show(false)}
      className="flex min-h-10 items-center gap-2 text-sm font-medium text-slate-600 hover:text-blue-700">
      <History size={16}/>Storage &amp; retention
    </button>}
    {open && <Portal><Modal isOpen title="Storage & retention" onClose={()=>{if(!busy)setOpen(false);}}>
      <div className="space-y-4 text-sm text-slate-700" aria-busy={busy}>
        {error && <p role="alert" className="text-red-700">{error} <button className="underline" onClick={()=>reload(n=>n+1)}>Refresh</button></p>}
        {!view && !error && <p role="status">Loading retention settings…</p>}
        {view && !confirm && <>
          {view.canViewUnassigned && <div className="flex flex-wrap gap-2">
            <button className={button} disabled={busy || !unassigned} onClick={()=>show(false)}>Current workspace</button>
            <button className={button} disabled={busy || unassigned} onClick={()=>show(true)}>Unassigned chats</button>
          </div>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{view.name}</h3>
            {view.canManage && <a className="text-blue-700 underline" href={'/admin?tab=settings&section=chat-retention&retentionScope='+view.scope}>Manage retention</a>}
          </div>
          {!view.policy.enabled ? <p>Automatic chat deletion is off.</p> : <>
            <div className="rounded-lg bg-slate-50 p-3">
              <p>Uncategorized · {view.policy.uncategorizedDays} days</p>
              <p>Categorized · {view.policy.categorizedDays} days</p>
            </div>
            <p>Your administrator sets these inactivity limits. Shared chats and ongoing work are protected.
              {view.policy.protectPinned?' Pin a chat to keep it.':' Pinned chats also expire.'}</p>
            {view.policy.graceUntil && Date.parse(view.policy.graceUntil)>Date.now() &&
              <p>Grace period ends {date(view.policy.graceUntil)}.</p>}
            <h3 className="font-semibold">Upcoming automatic deletions</h3>
            {!view.chats.length && <p>No chats scheduled in this view.</p>}
            {view.chats.map(chat=><div key={chat.id} className="space-y-1 border-t pt-3">
              <p className="break-words font-medium">{chat.title}</p>
              <p>{chat.categorized?'Categorized':'Uncategorized'} · Eligible {date(chat.due)}</p>
              <div className="flex gap-2">
                {view.policy.protectPinned && <button disabled={busy} className={button} onClick={()=>void act(chat,true)}>Pin to keep</button>}
                <button disabled={busy} className={button+' text-red-700'} onClick={()=>setConfirm(chat)}>Delete now</button>
              </div>
            </div>)}
            <div className="flex gap-2">
              {page>0 && <button disabled={busy} className={button} onClick={()=>setPage(page-1)}>Previous</button>}
              {view.hasMore && <button disabled={busy} className={button} onClick={()=>setPage(page+1)}>Next</button>}
            </div>
          </>}
        </>}
        {confirm && <>
          <h3 className="break-words font-semibold text-red-800">Delete “{confirm.title}” now?</h3>
          <p>This permanently deletes the chat, messages and uploads. This cannot be undone.</p>
          <div className="flex flex-wrap gap-2">
            <button disabled={busy} className={button} onClick={()=>setConfirm(undefined)}>Cancel</button>
            <button disabled={busy} className={button+' bg-red-700 text-white'} onClick={()=>void act(confirm,false)}>Permanently delete</button>
          </div>
        </>}
      </div>
    </Modal></Portal>}
  </>;
}
