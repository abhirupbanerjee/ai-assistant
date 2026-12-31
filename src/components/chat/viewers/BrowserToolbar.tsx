'use client';

import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, RotateCw, Plus, Maximize, Minimize, X } from 'lucide-react';
import type { ViewerControl, ViewerDetails } from '@/types/browser';

interface Props {
  viewer: ViewerDetails;
  url: string | null;
  suspended: boolean;
  disabled: boolean;
  zoom: number;
  setZoom: (scale:number) => void;
  run: (control:ViewerControl) => Promise<void>;
  fullscreen: () => void;
  expanded: boolean;
}

export default function BrowserToolbar({viewer,url,suspended,disabled,zoom,setZoom,run,fullscreen,expanded}:Props) {
  const [address,setAddress] = useState('');
  const [file,setFile] = useState<File>();
  const [error,setError] = useState('');
  const review = viewer.review;
  useEffect(()=>{setAddress(url ?? '');},[url,viewer.activeTab]);
  useEffect(()=>{setFile(undefined); setError('');},[review?.id]);
  const button = 'rounded px-2 py-1 hover:bg-slate-700 disabled:opacity-40';
  const navigate = (type:'newTab'|'navigate') => {
    const value = address.trim();
    if (value) void run({type,url:/^https?:\/\//i.test(value) ? value : 'https://'+value});
  };
  if (review?.type === 'dialog') return <section role="alertdialog" aria-label="Website confirmation"
    className="space-y-2 border-b border-amber-500 bg-slate-900 p-4 text-sm">
    <strong>Website confirmation in {review.origin}</strong>
    <p className="max-h-36 overflow-auto whitespace-pre-wrap break-all">{review.label}</p>
    <p>Accepting may complete a transaction. Only accept if you intended this action.</p>
    <button type="button" className={button} onClick={()=>void run({type:'dismissDialog',id:review.id})}>Dismiss</button>
    <button type="button" className={button+' text-amber-200'} onClick={()=>void run({type:'acceptDialog',id:review.id})}>Accept on website</button>
  </section>;
  return <div className="border-b border-slate-700 bg-slate-900 p-2 text-xs">
    <fieldset disabled={disabled} className="min-w-0 space-y-2">
      <div className="flex gap-1 overflow-x-auto">
        {viewer.tabs.map((tab,i)=><div key={tab.id} className={'flex items-center rounded '+(tab.id===viewer.activeTab?'bg-slate-600':'bg-slate-800')}>
          <button type="button" className={button+' max-w-40 truncate'} title={tab.origin}
            aria-pressed={tab.id===viewer.activeTab} disabled={tab.id===viewer.activeTab}
            onClick={()=>void run({type:'switchTab',tabId:tab.id})}>{i+1} · {tab.origin.replace(/^https?:\/\//,'')}</button>
          {viewer.tabs.length>1 && <button type="button" className={button} aria-label={'Close tab '+(i+1)}
            onClick={()=>void run({type:'closeTab',tabId:tab.id})}><X size={13}/></button>}
        </div>)}
      </div>
      <form className="flex items-center gap-1" onSubmit={event=>{event.preventDefault();navigate('navigate');}}>
        {([['back',ArrowLeft],['forward',ArrowRight],['reload',RotateCw]] as const).map(([type,Icon])=>
          <button type="button" key={type} className={button} aria-label={type} title={type}
            onClick={()=>void run({type})}><Icon size={15}/></button>)}
        <input value={address} onChange={e=>setAddress(e.target.value)} aria-label="Cloud browser address"
          placeholder="Enter a public HTTPS website" autoComplete="off" spellCheck={false}
          className="min-w-0 flex-1 rounded bg-slate-800 px-2 py-1.5 text-slate-100"/>
        <button className={button}>Go</button>
        <button type="button" className={button} title="Open address in new tab" aria-label="Open address in new tab"
          onClick={()=>navigate('newTab')}><Plus size={16}/></button>
      </form>
      <div className="flex items-center gap-1">
        {!suspended && <button type="button" className={button+' text-amber-200'}
          onClick={()=>void run({type:viewer.paused?'unpause':'pause'})}>{viewer.paused?'Resume automation':'Pause automation'}</button>}
        <select className="ml-auto rounded bg-slate-800 px-2 py-1" aria-label="Page zoom" value={zoom} onChange={e=>setZoom(Number(e.target.value))}>
          {[1,1.25,1.5,2,3].map(z=><option key={z} value={z}>{z===1?'Fit':z*100+'%'}</option>)}
        </select>
        <button type="button" aria-label="Toggle full screen" className={button} onClick={fullscreen}>
          {expanded?<Minimize size={15}/>:<Maximize size={15}/>}</button>
      </div>
      {viewer.notice && !review && <p role="status" className="text-slate-300">{viewer.notice}</p>}
      {review && <section key={review.id} className="space-y-2 rounded border border-amber-500/50 bg-amber-950/40 p-3" aria-label="Review proposed action">
        <strong className="break-all text-amber-200">{review.type==='step'?'Review one step':review.type==='upload'?'Upload to':'Download from'} · {review.origin}</strong>
        <p className="max-h-28 overflow-y-auto whitespace-pre-wrap break-all">{review.label}</p>
        {review.type==='step' && <p>Forms may save changes immediately. Decline private or final actions and take over instead.</p>}
        {review.type==='upload' && <input type="file" accept=".txt,text/plain" aria-label="Choose a text file up to 128 KiB" className="max-w-full"
          onChange={e=>{setFile(e.target.files?.[0]); setError('');}}/>}
        {error && <p role="alert">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded bg-amber-200 px-3 py-1.5 font-semibold text-slate-950 disabled:opacity-50"
            disabled={review.type==='upload' && !file} onClick={async ()=>{
              if (review.type==='upload') {
                try {
                  if (!file || file.size>131072 || !/^[\w -]{1,80}\.txt$/i.test(file.name)) throw Error();
                  const text = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
                  await run({type:'upload',id:review.id,name:file.name,text});
                } catch { setError('Choose a UTF-8 .txt file up to 128 KiB.'); }
              } else await run({type:review.type==='step'?'approve':'download',id:review.id});
            }}>{review.type==='step'?'Allow once':review.type==='upload'?'Send file':'Save text file'}</button>
          <button type="button" className={button} onClick={()=>void run({type:'reject',id:review.id})}>Decline</button>
        </div>
      </section>}
    </fieldset>
  </div>;
}
