'use client';

import { useEffect, useRef, useState } from 'react';
import Modal from '@/components/ui/Modal';
import type { AdminView, CleanupMode, CleanupPreview, CleanupStatus } from '@/lib/retention-policy';

const endpoint='/api/admin/settings/chat-retention/cleanup';
const control='rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium disabled:opacity-50';
const danger='rounded-lg bg-red-700 px-3 py-2 font-medium text-white disabled:opacity-50';
const statusError='Could not read cleanup progress. Checking again…';
const date=(value:string)=>new Date(value).toLocaleString(undefined,{timeZoneName:'short'});

async function request<T>(suffix:string,signal:AbortSignal,body?:object):Promise<T> {
  const response=await fetch(endpoint+suffix,{signal,cache:'no-store',...(body && {
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  })});
  const data=await response.json();
  if (!response.ok) throw Error(data.error || 'Could not verify cleanup status.');
  return data;
}

type Props = {view:AdminView; onFinish:()=>void};

export default function RetentionCleanupDialog({view,onFinish}:Props) {
  const {scope,policy}=view;
  const [review,setReview]=useState<CleanupPreview>();
  const [run,setRun]=useState<CleanupStatus|null>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [refresh,setRefresh]=useState(0);
  const [reason,setReason]=useState('');
  const [phrase,setPhrase]=useState('');
  const [ackEarly,setEarly]=useState(false);
  const [ackPins,setPins]=useState(false);
  const operation=useRef<AbortController|null>(null);
  const finish=useRef(onFinish);
  const confirming=useRef<string|null>(null);
  const active=run?.state==='queued'||run?.state==='running';
  const pending=active || !!run?.pendingFiles;
  const watching=pending?run?.id:undefined;
  useEffect(()=>{finish.current=onFinish;},[onFinish]);
  useEffect(()=>()=>operation.current?.abort(),[]);

  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result=await request<{run:CleanupStatus|null}>('?scope='+scope+(watching?'&id='+watching:''),controller.signal);
        if (controller.signal.aborted) return;
        const recovered=confirming.current!==null && result.run?.id===confirming.current;
        if (recovered) confirming.current=null;
        setError(current=>recovered || current===statusError?'':current);
        if (recovered && result.run && ['stopped','completed'].includes(result.run.state)) finish.current();
        setRun(result.run);
        if (watching && result.run) {
          if (active && ['stopped','completed'].includes(result.run.state)) finish.current();
          if (['running','queued'].includes(result.run.state) || result.run.pendingFiles)
            timer=setTimeout(poll,result.run.fileErrors?15000:2000);
        }
      } catch {
        if (!controller.signal.aborted) {
          setError(statusError);
          timer=setTimeout(poll,5000);
        }
      }
    }
    void poll();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[scope,watching,active,refresh]);

  useEffect(()=>{
    if (!review) return;
    const timer=setTimeout(()=>{
      setReview(undefined);
      setError('Review expired. Preview the cleanup again.');
    },Math.max(0,Date.parse(review.expires)-Date.now()));
    return ()=>clearTimeout(timer);
  },[review]);

  async function submit(mode:CleanupMode,confirm=false) {
    if (busy || active || (confirm && !review)) return;
    const controller=new AbortController();
    operation.current=controller;
    setBusy(true);
    setError('');
    try {
      if (confirm && review) {
        confirming.current=review.id;
        const result=await request<CleanupStatus>('',controller.signal,{
          action:'confirm',scope,id:review.id,reason,phrase,ackEarly,ackPins,
        });
        if (controller.signal.aborted) return;
        confirming.current=null;
        setReview(undefined);
        setRun(result);
        if (result.state==='completed' || result.state==='stopped') finish.current();
      } else {
        const result=await request<CleanupPreview>('',controller.signal,{action:'preview',scope,mode});
        if (controller.signal.aborted) return;
        setReason('');setPhrase('');setEarly(false);setPins(false);
        setReview(result);
      }
    } catch (e) {
      if (controller.signal.aborted) return;
      setReview(undefined);
      setError(e instanceof Error?e.message:'Cleanup request failed.');
      // A lost confirmation response is ambiguous. Recover without resubmitting.
      setRun(undefined);
      setRefresh(n=>n+1);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const ready=review && review.eligible>0 && reason.trim() && phrase===review.phrase &&
    (review.mode!=='early'||ackEarly) && (!review.pinned||ackPins);
  return <section className="flex flex-col gap-3 border-t pt-4" aria-label="One-time cleanup">
    <h3 className="font-semibold">One-time cleanup</h3>
    <p>Review inactive categorized chats across this workspace. This action keeps the saved retention schedule unchanged.</p>
    {run && <div className="space-y-1 rounded-lg bg-slate-50 p-3" role="status">
      <p className="font-semibold">{run.mode==='early'?'Early cleanup':'Cleanup'} · {run.state}</p>
      <p className="break-all text-xs">Run {run.id}</p>
      <p>{run.total} reviewed · {run.deleted} deleted · {run.skipped} skipped · {run.remaining} remaining · {run.failed} failed</p>
      {run.pendingFiles>0 && <p>Storage cleanup pending for {run.pendingFiles} chats · {run.fileErrors} retrying</p>}
      {run.state==='stopped' && <p>{run.message} Completed deletions are permanent. Preview again to review the rest.</p>}
    </div>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {!policy.enabled && <p>Enable and save automatic deletion before reviewing a cleanup.</p>}
    {active && <p>A cleanup is already in progress.</p>}
    <button type="button" className={control+' self-start border-red-300 text-red-800'}
      disabled={!policy.enabled || busy || active || run===undefined} onClick={()=>void submit('normal')}>
      Delete eligible chats now
    </button>
    {review && <Modal key={review.id} isOpen title={review.mode==='early'?'Delete before grace ends':'Review eligible chats'}
      onClose={()=>{if (!busy) setReview(undefined);}} maxWidth="max-w-xl"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" data-modal-initial-focus disabled={busy} className={control} onClick={()=>setReview(undefined)}>Cancel</button>
          {review.allowEarly && review.blocked>0 && <button type="button" disabled={busy} className={control+' text-red-800'}
            onClick={()=>void submit('early')}>Delete before grace ends</button>}
          <button type="button" disabled={busy || !ready} className={danger}
            onClick={()=>void submit(review.mode,true)}>Permanently delete</button>
        </div>
      }>
      <div className="space-y-4 break-words text-sm">
        <p><strong>{review.workspace} (ID {review.scope})</strong> · All workspace members · {review.days} days of inactivity</p>
        <p>Activity cutoff {date(review.cutoff)}. {review.protectPinned || review.mode==='early'?'Pinned chats are protected for this run.':'Pinned chats can be included.'}</p>
        {review.graceUntil && <p>Grace deadline {date(review.graceUntil)}</p>}
        <dl className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-3">
          {([
            ['Past the limit',review.pastLimit],['Waiting for grace',review.blocked],['Eligible now',review.eligible],
            ['Affected owners',review.owners],['Protected (all ages)',review.protected],['Manual review only',review.uncategorized],
          ] as const).map(([label,count])=><div key={label}><dt>{label}</dt><dd className="text-lg font-semibold">{count}</dd></div>)}
        </dl>
        <p>Additional exclusions · {review.projects} private project chats · {review.excludedPins} pinned chats</p>
        <p>Review expires {date(review.expires)}.</p>
        {review.blocked>0 && <p>Wait until grace ends to use standard cleanup.</p>}
        {review.eligible>0 && <>
          <p className="font-medium text-red-800">Permanently delete up to {review.eligible} {review.eligible===1?'chat':'chats'}, including their messages and uploads. This cannot be undone.</p>
          {review.mode==='early' && <label className="block"><input type="checkbox" checked={ackEarly}
            onChange={e=>setEarly(e.target.checked)}/> I understand members will lose their remaining warning time for these chats.</label>}
          {review.pinned>0 && <label className="block"><input type="checkbox" checked={ackPins}
            onChange={e=>setPins(e.target.checked)}/> Include {review.pinned} pinned {review.pinned===1?'chat':'chats'} in this deletion.</label>}
          <label className="block">Reason for deletion (visible in the audit log)
            <input className={control+' mt-1 w-full'} value={reason} maxLength={240} onChange={e=>setReason(e.target.value)}/>
          </label>
          <label className="block">Type <strong className="break-all">{review.phrase}</strong> to confirm
            <input className={control+' mt-1 w-full'} autoComplete="off" value={phrase} onChange={e=>setPhrase(e.target.value)}/>
          </label>
        </>}
      </div>
    </Modal>}
  </section>;
}
