'use client';

import {useCallback,useEffect,useRef,useState} from 'react';
import type {HandoffResult} from '@/lib/dev/handoff';
import {Frame} from '../sites/VisualReview';

const button='rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium hover:bg-slate-100 disabled:opacity-50';
const primary='inline-block rounded-lg bg-indigo-700 px-4 py-2 font-semibold text-white hover:bg-indigo-800 disabled:opacity-50';
const field='mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2';
const labels:Record<string,string>={
  review:'Review proposed task',assigned:'Ready for Dev',inspected:'Navigation checked',draft:'Private revision saved',
  readable:'Post-release check complete',unverified:'Post-release check incomplete',
  published:'Published in Websites',verifying:'Champ verification',declined:'Declined',cancelled:'Cancelled',stale:'Revision changed',
};

export function WebsiteHandoff({run,dev=false,linked=false}:{run:string;dev?:boolean;linked?:boolean}) {
  const [data,show]=useState<HandoffResult>();
  const [busy,lock]=useState(false);
  const [error,warn]=useState('');
  const [step,choose]=useState(0);
  const [issue,pick]=useState(0);
  const [destination,select]=useState('');
  const epoch=useRef(0);
  const request=useCallback(async(action:string,extra:object={})=>{
    const id=++epoch.current;
    lock(true);warn('');
    try {
      const response=await fetch('/api/champ/handoff',{method:'POST',cache:'no-store',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({run,action,...extra})});
      const result:HandoffResult & {error?:string}=await response.json();
      if (epoch.current!==id) return;
      if (!response.ok) throw Error(result.error || 'Handoff unavailable.');
      show(result);
      if (action!=='preview') {choose(0);pick(0);select('');}
      if (action!=='status') window.dispatchEvent(new Event('tasks-updated'));
    } catch (e) {
      if (epoch.current===id) {show(undefined);warn(e instanceof Error?e.message:'Refresh the handoff.');}
    } finally {if (epoch.current===id) lock(false);}
  },[run]);
  useEffect(()=>{
    if (linked || dev) void request('status');
    return ()=>{epoch.current++;};
  },[linked,dev,request]);
  const verification=data?.verification;
  const waiting=verification && !['completed','cancelled','failed'].includes(verification.state);
  useEffect(()=>{
    if (!waiting || busy) return;
    const timer=setTimeout(()=>void request('status'),5000);
    return ()=>clearTimeout(timer);
  },[waiting,busy,request,data]);
  const target=data?.target ?? data?.choices?.[step];
  const analysis=data?.inspection;
  const proposal=data?.proposal;
  const open=data && !['review','stale','cancelled','declined'].includes(data.state) && (!verification || waiting);
  const links=analysis?.issues ?? [];
  const stop=(action:string)=>{
    if (window.confirm('End this handoff? Saved revisions remain in Websites. The responsibility continues on schedule.'))
      void request(action);
  };
  return <fieldset disabled={busy} className="min-w-0 space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/60 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Champ → Dev · Website maintenance</h2>
      <button className={button} onClick={()=>void request('status')}>{data || linked || dev?'Refresh handoff':'Review Dev handoff'}</button>
    </div>
    {dev && <a className="block text-indigo-800 underline" href={'/champ?report='+encodeURIComponent(run)}>Return to Champ report</a>}
    {busy && <p role="status">Checking the handoff…</p>}
    {error && <p role="alert" className="text-rose-800">{error}</p>}
    {data && <>
      <p className="font-medium">{labels[data.state]}</p>
      {data.choices && data.choices.length===0 && <p>No approved source matches an owned live Website Project ready for maintenance.</p>}
      {data.choices && data.choices.length>1 && <label>Approved source
        <select className={field} value={step} onChange={e=>choose(Number(e.target.value))}>
          {data.choices.map((c,i)=><option key={c.pin} value={i}>{c.name} · {c.path}</option>)}
        </select></label>}
      {target && <div className="space-y-1 break-words rounded-lg bg-white p-3">
        <h3 className="font-semibold">{target.name} · {data.objective}</h3>
        <p>{data.expected}</p>
        <p className="break-all text-xs">Report source {target.step+1} · {target.url}</p>
        <p className="break-all text-xs">Revision {target.revision} · {data.remaining}¢ remaining</p>
        {data.draft && <p className="break-all text-xs">Saved revision {data.draft} · Websites smoke check · {data.smoke}</p>}
      </div>}
      {data.state==='review' && target && !dev && <>
        <p>Dev will receive this source reference and objective. This decision allows inspection only. Saving a fix and checking a release require separate approval.</p>
        <button className={primary} onClick={()=>void request('assign',{approved:true,pin:target.pin})}>Approve Dev handoff</button>
      </>}
      {['assigned','inspected'].includes(data.state) && (dev?
        <button className={button} onClick={()=>void request('inspect')}>Inspect navigation</button>:
        <a className={primary} href={'/dev?handoff='+encodeURIComponent(run)}>Investigate in Dev</a>)}
      {data.findings!=null && <p>{data.findings} unresolved local link{data.findings===1?'':'s'} in the inspected page.</p>}
      {analysis && <>
        <p>{analysis.checked} literal links checked · {analysis.skipped} skipped. Dynamic and external destinations remain untested.</p>
        {analysis.limited && <p>Reached 50 findings. Open the project for manual review.</p>}
        {links.length>0 && !analysis.limited && !proposal && data.canRepair && <>
          <label className="block">Missing destination
            <select className={field} value={issue} onChange={e=>pick(Number(e.target.value))}>{links.map((l,i)=>
              <option key={i} value={i}>Line {l.line} · {l.href}</option>)}</select>
          </label>
          <label className="block">Replace with an existing page or section
            <select className={field} value={destination} onChange={e=>select(e.target.value)}>
              <option value="">Choose a destination</option>
              {analysis.destinations.map(d=><option key={d}>{d}</option>)}
            </select>
          </label>
          <button className={primary} disabled={!destination} onClick={()=>void request('preview',{issue,destination})}>Preview link repair</button>
        </>}
        {!data.canRepair && <p>Saving changes requires Dev website permissions.</p>}
      </>}
      {proposal && <>
        <p className="break-all font-mono">{links[issue]?.href} → {destination}</p>
        <p>Static link check passed · {proposal.remaining} remaining. Only the selected HTML is shown. Scripts and external assets are disabled.</p>
        <div className="max-w-lg"><Frame snapshot={proposal.snapshot} device="Mobile" title="Proposed navigation repair"/></div>
        <button className={primary} onClick={()=>void request('save',{issue,destination,approved:true,ticket:proposal.ticket})}>Save private repair</button>
      </>}
      {target && data.state==='draft' && <>
        <p>{data.smoke==='failed'?'Verification failed. Resolve the issue in Websites before release.':'Run verification in Websites. Approval and deployment are separate owner decisions.'}</p>
        <a className={primary} href={'/sites?edit='+encodeURIComponent(target.slug)+'&revision='+encodeURIComponent(data.draft!)+'&page='+encodeURIComponent(target.path)}>Review in Websites</a>
      </>}
      {target && data.state==='published' && <>
        <p>Champ can read the approved public page once for {data.rate}¢. This checks readability and looks for missing in-page targets in static HTML.</p>
        <button className={primary} disabled={data.remaining!<data.rate!} onClick={()=>void request('verify',{pin:target.pin,approved:true})}>Approve Champ verification</button>
        {data.remaining!<data.rate! && <p>Insufficient remaining budget.</p>}
      </>}
      {verification && <p role="status">{waiting?'Checking the published page…':verification.status==='ok'?'Published page readable':
        'Page readability unverified · '+verification.state} · {verification.cents}¢ {verification.at && ' · '+new Date(verification.at).toLocaleString()}</p>}
      {verification?.fragments!=null && <p>{verification.fragments} unresolved in-page link(s) in the public HTML sample.</p>}
      {!!data.events?.length && <details open><summary className="cursor-pointer font-medium">Shared activity</summary>
        <ol className="mt-2 space-y-1 border-l border-indigo-300 pl-3 text-xs">{data.events.map((e,i)=>
          <li key={i}>{new Date(e.at).toLocaleString()} · {e.event.replace(/^handoff_/,'').replaceAll('_',' ')}</li>)}</ol>
      </details>}
    </>}
    <div className="flex flex-wrap gap-3">
      {data?.state==='draft' && <button className={button} onClick={()=>stop('decline')}>Decline proposal</button>}
      {(open || (error && (linked || dev))) && <button className={button} onClick={()=>stop('cancel')}>Cancel handoff</button>}
    </div>
  </fieldset>;
}
