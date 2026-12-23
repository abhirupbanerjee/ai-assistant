'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { History, ListChecks, X } from 'lucide-react';
import type { Overview } from '@/lib/task-runs/inbox';
import BackgroundComparison from './BackgroundComparison';

const labels:Record<string,string>={
  incomplete:'Champ report with missing sources', completed:'Task finished', changed:'Source excerpts changed', champ_changed:'Champ coverage or findings changed', failed:'Run failed or expired',
  approval:'Review required', blocked:'Run paused by policy or limits', missed:'Missed start skipped',
  overlap:'Previous run still active', capacity:'Start skipped by queue or budget limit',
  schedule_blocked:'Schedule stopped by policy', cancelled:'Administrator cancelled the run',
  disabled:'Administrator disabled the schedule',
};
const button='rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-blue-800 disabled:opacity-50';
const card='space-y-2 rounded-xl border border-slate-200 bg-white p-4';
const show=(date:string)=>new Date(date).toLocaleString();
function zoned(date:string|null,zone:string) {
  return date ? new Date(date).toLocaleString(undefined,{timeZone:zone}) : '—';
}

export default function TaskCenter({ compact = false }: { compact?: boolean }) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [open,setOpen]=useState(false);
  const [badge,setBadge]=useState({available:false,unread:0,champ:false,dev:false});
  const [data,setData]=useState<Overview>();
  const [tab,setTab]=useState('Runs');
  const [selected,setSelected]=useState<{thread:string;id:string}>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [offline,setOffline]=useState(false);
  const epoch=useRef(0);
  const refresh=useCallback(async()=>{
    const version=++epoch.current;
    try {
      const response=await fetch('/api/task-runs?view='+(open?'overview':'badge'),{cache:'no-store'});
      if (!response.ok) throw Error();
      const result=await response.json();
      if (version!==epoch.current) return;
      if (open) setData(result);
      else setBadge(result);
      setOffline(false);
    } catch {
      if (version===epoch.current) { setOffline(true); setData(undefined); setSelected(undefined); }
    }
  },[open]);
  useEffect(()=>{
    void refresh();
    const poll=()=>{ if (!document.hidden) void refresh(); };
    const timer=setInterval(poll,open?5000:30000);
    window.addEventListener('tasks-updated',poll);
    document.addEventListener('visibilitychange',poll);
    return ()=>{
      epoch.current++;
      clearInterval(timer);
      window.removeEventListener('tasks-updated',poll);
      document.removeEventListener('visibilitychange',poll);
    };
  },[refresh]);

  async function act(body:object) {
    setError(''); setBusy(true);
    try {
      const res=await fetch('/api/task-runs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      if (!res.ok) throw Error((await res.json()).error || 'Action failed.');
    } catch (e) { setError(e instanceof Error?e.message:'Action failed.'); }
    finally { await refresh(); setBusy(false); }
  }

  const waiting=data?.runs.filter(r=>r.state==='waiting_for_user') ?? [];
  const runs=tab==='Approvals'?waiting:data?.runs ?? [];
  function showTab(name:string) {
    setOpen(true);
    setTab(name);
    dialog.current?.showModal();
  }
  const action="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm text-slate-700 hover:bg-white hover:text-blue-700"+(compact?" relative justify-center":"");
  return <div className="text-sm">
    <button type="button" className={action} title={compact ? 'Tasks & approvals' : undefined} onClick={()=>showTab(badge.unread?'Inbox':'Approvals')}>
      <ListChecks className="shrink-0" size={compact ? 20 : 17}/><span className={compact ? 'sr-only' : undefined}>Tasks &amp; approvals</span>
      {badge.unread>0 && <span aria-live="polite" className={compact ? 'absolute right-1 top-1 size-2 rounded-full bg-blue-700' : 'rounded-full bg-blue-700 px-2 text-xs text-white'}><span className={compact ? 'sr-only' : undefined}>{badge.unread}</span><span className="sr-only"> unread</span></span>}
    </button>
    <button type="button" className={action} title={compact ? 'Activity' : undefined} onClick={()=>showTab('Runs')}>
      <History size={compact ? 20 : 17}/><span className={compact ? 'sr-only' : undefined}>Activity</span>
    </button>
    <dialog ref={dialog} aria-label="My tasks" onClose={()=>{setOpen(false);setData(undefined);setSelected(undefined);setError('');}}
      className="m-auto max-h-[90dvh] w-[min(42rem,95vw)] rounded-2xl bg-slate-50 p-0 text-slate-800 shadow-xl backdrop:bg-slate-900/40">
      <div className="sticky top-0 z-10 space-y-3 border-b bg-white p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">{tab==='Runs'?'Activity':'Tasks & approvals'}</h2>
          <button type="button" aria-label="Close tasks" className="p-1" onClick={()=>dialog.current?.close()}><X size={20}/></button>
        </div>
        <nav aria-label="Task views" className="flex flex-wrap gap-1">
          {['Runs','Approvals','Schedules','Inbox'].map(name=><button key={name} type="button"
            className={'rounded-lg px-2 py-1 '+(name===tab?'bg-blue-700 text-white':'hover:bg-slate-100')}
            aria-pressed={tab===name} onClick={()=>{setTab(name);setSelected(undefined);setError('');}}>
            {name}{name==='Approvals' && waiting.length>0?' · '+waiting.length:''}
          </button>)}
        </nav>
        {error && <p role="alert" className="text-red-700">{error}</p>}
      </div>
      <div className="space-y-3 p-4">
        {offline && <p role="alert">Unable to load tasks. <button className={button} onClick={()=>void refresh()}>Retry</button></p>}
        {!offline && !data && <p role="status">Loading tasks…</p>}
        {selected && <><button className={button} onClick={()=>setSelected(undefined)}>Back to {tab.toLowerCase()}</button>
          <BackgroundComparison key={selected.id} runId={selected.id} threadId={selected.thread} allowStart onStarted={()=>{}}/>
        </>}
        {!selected && data && (tab==='Inbox'?<>
          <label className="block"><input type="checkbox" checked={data.muted} disabled={busy}
            onChange={e=>void act({action:'mute',muted:e.target.checked})}/> Mute routine completions</label>
          <p className="text-xs text-slate-600">Changes, problems and approval requests still appear here.</p>
          {!data.alerts.length && <p>No notifications yet.</p>}
          {data.alerts.map(a=><article key={a.id} className={card}>
            <p className="font-semibold">{!a.read_at && <span className="text-blue-700">New · </span>}{labels[a.kind]}</p>
            <p className="break-words">{a.owner} · {a.title} · {show(a.created_at)}</p>
            <div className="flex flex-wrap gap-2">
              <button className={button} onClick={()=>{
                if (!a.read_at) void act({action:'read',id:a.id});
                if (a.run_id) setSelected({thread:a.thread_id,id:a.run_id});
                else setTab('Schedules');
              }}>{a.run_id?'View run':'View schedules'}</button>
              {!a.read_at && <button className={button} disabled={busy} onClick={()=>void act({action:'read',id:a.id})}>Mark read</button>}
            </div>
          </article>)}
        </>:tab==='Schedules'?<>
          {data.canSchedule ? <p>In an eligible Cloud or Auto chat, open <strong>Background tasks</strong> to create a schedule.</p>
            : <p>New schedules are disabled. An administrator can enable Cloud background comparisons and scheduling.</p>}
          {!data.schedules.length && <p>No schedules yet.</p>}
          {data.schedules.map(s=><article className={card} key={s.id}>
            <p className="break-words font-semibold">{s.owner} · {s.title} · {s.state}</p>
            <p>{s.cadence} · {s.local_start.replace('T',' ')} · {s.zone} · {s.catch_up?'Catch up once':'Skip missed runs'}</p>
            <p>Next · {zoned(s.next_at,s.zone)}<br/>Last success · {zoned(s.last_success,s.zone)}</p>
            <details className="text-xs text-slate-600"><summary className="cursor-pointer">Schedule details</summary>
              <p>Up to {s.max_cents}¢ estimated per run · {s.id.slice(0,8)}</p>
            </details>
            {s.state==='active' && <button className={button} disabled={busy} onClick={()=>{
              if (window.confirm('Disable future runs? Existing runs will continue.'))
                void act({action:'disableSchedule',id:s.id,threadId:s.thread_id,generation:s.generation});
            }}>Disable schedule</button>}
          </article>)}
        </>:<>
          {!runs.length && <p>{tab==='Approvals'?'No approvals pending.':'No runs yet.'}</p>}
          {runs.map(r=><article key={r.id} className={card}>
            <p className="text-xs font-medium text-slate-600">{r.owner} · {show(r.created_at)}</p>
            <p className="break-words font-semibold">{r.title}</p>
            <p className="text-slate-700">{r.state==='waiting_for_user'?'Needs your approval':r.state.replaceAll('_',' ')} · {r.done}/{r.total} pages</p>
            {r.state==='running' && r.total>0 && <progress className="block w-full accent-blue-700" aria-label="Pages verified" value={r.done} max={r.total}/>}
            <details className="text-xs text-slate-600"><summary className="cursor-pointer">Run details</summary>
              <p>{r.cents}¢ estimated · Run {r.id.slice(0,8)}{r.schedule_id?' · Schedule '+r.schedule_id.slice(0,8):''}</p>
            </details>
            <button className={button} onClick={()=>setSelected({thread:r.thread_id,id:r.id})}>
              {r.state==='waiting_for_user'?'Review request':'Results and controls'}
            </button>
          </article>)}
        </>)}
      </div>
    </dialog>
  </div>;
}
