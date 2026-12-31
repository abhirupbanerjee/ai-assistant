'use client';

import { firstInstant } from '@/lib/task-runs/calendar';
import { useCallback, useEffect, useRef, useState } from 'react';

type Result = { step:number; at:string; evidence:{ status?:string; reason?:string; title:string; heading:string; excerpt:string } };
type Run = {
  id:string; generation:number; state:string; reason:string|null; done:number; total:number;
  launches:number; cents:number; created:string; deadline:string; urls:string[]; term:string; results:Result[];
};
type Feed = { online:boolean; schedulesEnabled?:boolean; rate?:number; runs:Run[] };
const closed = ['completed','cancelled','failed'];
const button = 'rounded border border-slate-300 px-2 py-1 font-medium text-blue-800 disabled:opacity-50';
const hints: Record<string,string> = {
  login:'Sign-in detected. No credentials are available here.',
  redirect:'The page redirected. The comparison did not follow it.',
  retry:'Temporary failure. A limited retry is pending.',
  expired:'The run or its approval expired.',
  policy:'Access or pricing changed. Check policy before resuming.',
  budget:'The daily limit was reached.',
  capacity:'Waiting for browser capacity.',
  attempt_limit:'No attempts remain for this page.',
  threat:'The threat list blocked this website.',
  feed:'The browser could not check the threat list. Try again later.',
  unavailable:'This page could not be read.',
};

export default function BackgroundComparison({threadId,allowStart,onStarted,runId}:{
  threadId:string; runId?:string; allowStart:boolean; onStarted:()=>void;
}) {
  const [open,setOpen] = useState(!!runId);
  const [cadence,setCadence]=useState('now');
  const [start,setStart]=useState('');
  const [zone,setZone]=useState(()=>Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const [catchUp,setCatchUp]=useState(false);
  const [message,setMessage]=useState('');
  const [feed,setFeed] = useState<Feed>();
  const [pages,setPages] = useState('');
  const [term,setTerm] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [offline,setOffline] = useState(false);
  const epoch = useRef(0);
  const requestId = useRef('');
  const refresh = useCallback(async () => {
    const version = ++epoch.current;
    try {
      const response = await fetch('/api/task-runs?threadId='+encodeURIComponent(threadId)+(runId?'&runId='+encodeURIComponent(runId):''),{cache:'no-store'});
      if (!response.ok) throw Error();
      const next = await response.json();
      if (version === epoch.current) { setFeed(next); setOffline(false); }
    } catch {
      if (version === epoch.current) { setOffline(true); setFeed(undefined); }
    }
  },[threadId,runId]);
  useEffect(() => {
    if (!open) return;
    void refresh();
    const timer = setInterval(()=>void refresh(),5000);
    return () => { clearInterval(timer); epoch.current++; };
  },[open,refresh]);

  const urls = pages.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const scheduled=cadence!=='now';
  let preview='';
  if (scheduled && start && zone) {
    try { preview=new Date(firstInstant(start,zone)).toISOString().slice(0,16).replace('T',' ')+' UTC'; }
    catch { preview=''; }
  }
  async function submit(action:string,run?:Run) {
    setError(''); setMessage(''); setBusy(true);
    try {
      if (!run && !requestId.current) requestId.current = crypto.randomUUID();
      const payload = run ? {id:run.id,generation:run.generation} : {requestId:requestId.current,urls,term,rate:feed?.rate,...(scheduled?{cadence,zone,catchUp,start}:{})};
      const res = await fetch('/api/task-runs',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({threadId,action,...payload})});
      if (!res.ok) throw Error((await res.json()).error || 'Unable to update run.');
      window.dispatchEvent(new Event('tasks-updated'));
      if (action==='schedule') {
        setMessage('Schedule saved. Open Tasks to manage future runs.');
        setCadence('now'); setStart(''); setCatchUp(false);
      }
      if (!run) { onStarted(); requestId.current=''; setPages(''); setTerm(''); }
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to update run.'); }
    finally { await refresh(); setBusy(false); }
  }
  return <>
    {!runId && <button type="button" className="underline" aria-expanded={open} onClick={()=>setOpen(!open)}>Background tasks</button>}
    {open && <section aria-label="Background tasks" className="max-h-[55vh] w-full space-y-3 overflow-auto rounded-lg border bg-white p-3 text-left text-slate-800">
      <h3 className="font-semibold">{runId?'Cloud task details':'Compare public pages in Cloud'}</h3>
      {message && <p role="status" className="text-green-800">{message}</p>}
      {runId && feed && !feed.runs.length && <p>This run is no longer available.</p>}
      {offline && <p role="alert">Could not refresh tasks. Check your access.</p>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {feed && !feed.online && <p role="status">Task worker offline. Queued runs keep their original deadline.</p>}
      {!runId && feed && (!allowStart || feed.rate === undefined) && <p>New comparisons and retries require Auto or Cloud, web access and administrator permission.</p>}
      {!runId && allowStart && feed?.rate !== undefined && <fieldset disabled={busy} className="space-y-2">
        <p>Read public HTML only. No sign-in, scripts or redirects. Closing chat leaves this run active for up to 30 minutes. Private results expire after 24 hours.</p>
        <label className="block">Public HTTPS pages, one per line (2–10)
          <textarea className="block w-full rounded border p-2" value={pages} rows={3}
            onChange={e=>{requestId.current='';setPages(e.target.value);}} /></label>
        <label className="block">Phrase to compare (optional)
          <input className="block w-full rounded border p-2" value={term} maxLength={80}
            onChange={e=>{requestId.current='';setTerm(e.target.value);}} /></label>
        {(feed.schedulesEnabled || scheduled) && <div className="space-y-2" onChange={()=>{requestId.current='';}}>
          <label className="block">Run
            <select className="ml-2 rounded border p-1" value={cadence} onChange={e=>setCadence(e.target.value)}>
              <option value="now">Now</option><option value="once">Once later</option>
              <option value="daily">Daily</option><option value="weekly">Weekly</option>
            </select>
          </label>
          {scheduled && <>
            <label className="block">First local start
              <input type="datetime-local" className="block w-full rounded border p-2" value={start} onChange={e=>setStart(e.target.value)}/>
            </label>
            <label className="block">Time zone
              <input className="block w-full rounded border p-2" value={zone} placeholder="America/Nassau" onChange={e=>setZone(e.target.value)}/>
            </label>
            <p>{preview ? 'First run · '+preview : 'Choose a valid date, time and IANA time zone.'}</p>
            {cadence!=='once' && <p>Runs until disabled. Missing local times are skipped. Repeated times run once.</p>}
            <label><input type="checkbox" checked={catchUp} onChange={e=>setCatchUp(e.target.checked)}/> Catch up once if more than five minutes late</label>
            {!feed.schedulesEnabled && <p role="alert">Scheduling is no longer enabled.</p>}
          </>}
        </div>}
        <p>Up to three attempts per page · Estimated maximum {feed.rate*urls.length*3}¢ per run</p>
        <button type="button" className={button} disabled={!feed.online || urls.length<2 || urls.length>10 || (scheduled && (!preview || !feed.schedulesEnabled))}
          onClick={()=>void submit(scheduled?'schedule':'compare')}>{scheduled?'Save schedule':'Start comparison'}</button>
      </fieldset>}
      {feed?.runs.map(run => <article key={run.id} className="space-y-2 border-t pt-2">
        <p><strong className="capitalize">{run.state.replaceAll('_',' ')}</strong> · {run.done}/{run.total} pages · {run.launches} attempts · {run.cents}¢ estimated · {new Date(run.created).toLocaleString()}</p>
        {run.term && <p>Phrase · {run.term}</p>}
        {run.reason && <p>{hints[run.reason]}</p>}
        {!closed.includes(run.state) && <fieldset className="flex flex-wrap gap-2" disabled={busy}>
          {run.state==='waiting_for_user' ? <>
            <p className="w-full break-all">Retry only the original public page within ten minutes, or cancel and start with a different address. {run.urls[run.done]}</p>
            <button type="button" className={button} disabled={!allowStart || !run.urls.length} onClick={()=>void submit('retry',run)}>Retry this page once</button>
          </> : run.state==='paused' ?
            <button type="button" className={button} disabled={!allowStart || !run.urls.length} onClick={()=>void submit('resume',run)}>Resume</button> :
            <button type="button" className={button} onClick={()=>void submit('pause',run)}>Pause</button>}
          <button type="button" className={button} onClick={()=>void submit('cancel',run)}>Cancel run</button>
        </fieldset>}
        {run.urls.map((url,i)=>{
          const result=run.results.find(r=>r.step===i);
          return <div key={url} className="break-words rounded bg-slate-50 p-2">
            <a href={url} className="break-all text-blue-800 underline" target="_blank" rel="noopener noreferrer">{url}</a>
            {result ? <>
              <p className="font-medium">{result.evidence.title || result.evidence.heading} · {new Date(result.at).toLocaleString()}</p>
              <p>{result.evidence.status==='missing' ? 'Missing coverage ('+result.evidence.reason+')' : result.evidence.excerpt || 'Phrase not found in the first 100,000 characters.'}</p>
            </> : i<run.done && <p>Result expired.</p>}
          </div>;
        })}
      </article>)}
    </section>}
  </>;
}
