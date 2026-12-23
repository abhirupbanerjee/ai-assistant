'use client';

import { useEffect, useState } from 'react';
import { History } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import Portal from '@/components/ui/Portal';
import type { Expiring, PersonalView } from '@/lib/retention-policy';

const endpoint='/api/threads/retention';
const button='min-h-10 rounded-lg border border-slate-300 px-3 py-2 font-medium disabled:opacity-50 aria-pressed:bg-blue-50 aria-pressed:text-blue-800 aria-pressed:border-blue-500';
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
  const [automatic,setAutomatic]=useState(false);
  const [selected,setSelected]=useState<Expiring[]>([]);
  const [confirm,setConfirm]=useState<Expiring[]>();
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
    setSelected([]);
    setError('');
    const query=new URLSearchParams({unassigned:unassigned?'1':'0',offset:String(page*50),automatic:automatic?'1':'0'});
    void fetch(endpoint+'?'+query,{signal:controller.signal,cache:'no-store'}).then(async response=>{
      if (!response.ok) throw Error();
      const data=await response.json();
      if (!controller.signal.aborted) setView(data);
    }).catch(()=>{if (!controller.signal.aborted) setError('Could not load retention settings.');});
    return ()=>controller.abort();
  },[open,unassigned,page,version,automatic]);

  function show(legacy:boolean,scheduled=false) {
    if (open && automatic===scheduled && unassigned===legacy) return;
    setAutomatic(scheduled);
    setView(undefined);
    setPage(0);
    setUnassigned(legacy);
    setOpen(true);
  }

  async function act(chats:Expiring[],pin:boolean) {
    if (!view || busy || !chats.length) return;
    setBusy(true);
    setError('');
    try {
      const body=pin ? {action:'pin',id:chats[0].id,scope:view.scope} :
        {action:'delete-reviewed',ids:chats.map(chat=>chat.id),scope:view.scope};
      const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      if (response.status===409) {
        setError('A chat or its eligibility changed. Refresh and review the list again.');
        setSelected([]);
        return;
      }
      if (!response.ok) throw Error();
      window.dispatchEvent(new Event('retention-change'));
      if (!pin && chats.some(chat=>current===chat.id)) {setOpen(false); onDeleted(); return;}
      await refresh?.();
      if (page && view.chats.length===chats.length) setPage(page-1);
      reload(n=>n+1);
    } catch {
      setError('Could not update the chat. Refresh and try again.');
    } finally {
      setBusy(false);
      setConfirm(undefined);
    }
  }

  return <>
    {noticeOnly ? (warning.count>0 && <button type="button" onClick={()=>show(warning.unassigned,true)}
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
          <div className="flex flex-wrap gap-2">
            <button className={button} disabled={busy} aria-pressed={!automatic}
              onClick={()=>show(unassigned,false)}>Manual cleanup</button>
            <button className={button} disabled={busy} aria-pressed={automatic}
              onClick={()=>show(unassigned,true)}>Automatic deletion</button>
          </div>
          {automatic ? <>
            <h3 className="font-semibold">Categorized chats · {view.policy.categorizedDays} days</h3>
            {!view.policy.enabled ? <p>Automatic chat deletion is off.</p> : <>
              <p>Only categorized chats expire automatically. Shared chats and ongoing work are protected.
                {view.policy.protectPinned?' Pin a chat to keep it.':' Pinned categorized chats also expire.'}</p>
              {view.policy.graceUntil && Date.parse(view.policy.graceUntil)>Date.now() &&
                <p>Grace period ends {date(view.policy.graceUntil)}.</p>}
              {view.earlyCleanup && view.policy.graceUntil && Date.parse(view.policy.graceUntil)>Date.now() &&
                <p className="font-medium text-amber-800">A super admin can permanently delete overdue, unpinned categorized chats before grace ends. The dates below show scheduled cleanup eligibility.</p>}
              {!view.chats.length && <p>No chats scheduled in this view.</p>}
              {view.chats.map(chat=><div key={chat.id} className="space-y-1 border-t pt-3">
                <p className="break-words font-medium">{chat.title}</p>
                <p>Eligible {date(chat.due)}</p>
                {view.policy.protectPinned && <button disabled={busy} className={button}
                  onClick={()=>void act([chat],true)}>Pin to keep</button>}
              </div>)}
            </>}
          </> : <>
            <h3 className="font-semibold">Uncategorized chats inactive for over {view.policy.uncategorizedDays} days</h3>
            <p>These chats are never deleted automatically. Pinned chats, shared chats and ongoing work are excluded.</p>
            <p>Automatic deletion for categorized chats is {view.policy.enabled?'on':'off'}.</p>
            {!view.chats.length ? <p>No chats eligible for manual cleanup.</p> : <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex min-h-10 items-center gap-2">
                  <input type="checkbox" disabled={busy} checked={selected.length===view.chats.length}
                    onChange={e=>setSelected(e.target.checked?view.chats:[])}/>Select page
                </label>
                <button disabled={busy || !selected.length || !!error} className={button+' text-red-700'}
                  onClick={()=>setConfirm(selected)}>Review deletion ({selected.length})</button>
              </div>
              {view.chats.map(chat=><label key={chat.id} className="flex min-h-11 items-center gap-3 border-t pt-2">
                <input type="checkbox" disabled={busy} checked={selected.includes(chat)}
                  onChange={e=>setSelected(e.target.checked?[...selected,chat]:selected.filter(c=>c!==chat))}/>
                <span className="min-w-0 break-words">{chat.title || 'Untitled chat'}</span>
              </label>)}
            </>}
          </>}
          <div className="flex gap-2">
            {page>0 && <button disabled={busy} className={button} onClick={()=>setPage(page-1)}>Previous</button>}
            {view.hasMore && <button disabled={busy} className={button} onClick={()=>setPage(page+1)}>Next</button>}
          </div>
        </>}
        {confirm && <>
          <h3 className="break-words font-semibold text-red-800">Delete {confirm.length} uncategorized {confirm.length===1?'chat':'chats'}?</h3>
          <ul className="max-h-48 list-disc overflow-y-auto pl-5">{confirm.map(chat=>
            <li key={chat.id} className="break-words">{chat.title || 'Untitled chat'}</li>)}</ul>
          <p>This permanently deletes the selected chats, messages and uploads. This cannot be undone.</p>
          <div className="flex flex-wrap gap-2">
            <button disabled={busy} className={button} onClick={()=>setConfirm(undefined)}>Cancel</button>
            <button disabled={busy} className={button+' bg-red-700 text-white'} onClick={()=>void act(confirm,false)}>Permanently delete</button>
          </div>
        </>}
      </div>
    </Modal></Portal>}
  </>;
}
