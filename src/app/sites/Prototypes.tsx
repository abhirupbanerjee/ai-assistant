'use client';
import { interactivePreview, previewSandbox } from '@/lib/site-hosting/interactive-preview';
import {useEffect,useState} from 'react';
import WebsiteBuilder from '../dev/WebsiteBuilder';
import {SavedWebsite,type Saved} from './BuildReview';
import {api,button,call,link,panel,primary,row,type Transfer} from '@/components/reviews/shared';
import {dashboard} from '@/lib/dev/reviews/prototype';
import type {Catalog} from '@/lib/dev/review';

export default function Prototypes(){
  const [catalog,set]=useState<Catalog>(),[brief,load]=useState<Transfer&{id:string}>();
  const [open,toggle]=useState(false),[busy,lock]=useState(false),[error,warn]=useState('');
  const [saved,finish]=useState<Saved>(),[linked,confirmLink]=useState(false);
  useEffect(()=>{
    let active=true;
    async function start(){
      const c=await api<Catalog>('/api/dev');
      if(!active||!c.prototypes)return;
      set(c);
      const params=new URLSearchParams(location.search);
      const id=params.get('devReview'),version=Number(params.get('record'));
      if(id){
        const b=await call<Transfer>(c,'brief',{id,version});
        if(active)load({...b,id});
      }
      if(location.hash==='#prototypes')requestAnimationFrame(()=>document.getElementById('prototypes')?.scrollIntoView());
    }
    void start().catch(()=>{if(active)warn('Check access and reopen the approved design.');});
    return ()=>{active=false;};
  },[]);
  if(!catalog)return null;
  async function save(){
    if(!catalog||busy)return;
    lock(true);warn('');
    try{
      const {context}=catalog;
      const fresh=await api<Catalog>('/api/dev');
      if(!fresh.prototypes||fresh.context!==context)throw Error('Refresh Sites to check access.');
      if(brief)await call(catalog,'brief',{id:brief.id,version:brief.version});
      const {saved}=await api<{saved:Saved}>('/api/dev/websites',{action:'create',approved:true,context,
        name:'Provider performance',brief:'Synthetic reconciliation scenario. No client data.',html:dashboard});
      finish(saved);
    }catch(e){warn(e instanceof Error?e.message:'Unable to save.');}
    finally{lock(false);}
  }
  async function attach(){
    if(!brief||!saved||!catalog)return;
    lock(true);warn('');
    try{
      await call(catalog,'prototype',{id:brief.id,version:brief.version,request:crypto.randomUUID(),target:{site:saved.site},
        pin:{head:saved.revision,version:saved.version,base:null}});
      confirmLink(true);
    }catch{warn('The Site is saved. Check the design and Site revisions before linking.');}
    finally{lock(false);}
  }
  return <div id="prototypes" className="space-y-4 text-sm">
    <section className={panel}>
      <div className={row}><h2 className="mr-auto text-lg font-semibold">Dashboard prototype</h2>
        <button className={button} aria-expanded={open} onClick={()=>toggle(!open)}>{open?'Close example':brief?'Use design as a reference':'Try synthetic data'}</button></div>
      {brief && <div className="space-y-2 rounded-lg bg-slate-50 p-3 [overflow-wrap:anywhere]">
        <strong>{brief.title} · Design v{brief.revision}</strong><p>{brief.scope}</p><p>{brief.metric} · {brief.quality}</p>
        <a className="underline" href={link(brief.id)}>Return to Dev</a></div>}
      {open && <>
        <p>Compare providers, switch roles and resolve the disputed case as Steward. This fixed example resets on reload. Design notes stay outside the generated site.</p>
        <iframe className="h-[610px] w-full rounded-xl border" sandbox={previewSandbox} title="Synthetic dashboard" srcDoc={interactivePreview(dashboard)}/>
        {saved?<><SavedWebsite saved={saved}/>
          {brief && <button className={button} disabled={busy||linked} onClick={()=>void attach()}>{linked?'Linked to Dev':'Link this revision to the design'}</button>}</>:
          <button className={primary} disabled={busy} onClick={()=>void save()}>Save private prototype</button>}
      </>}
      {error && <p role="alert">{error}</p>}
    </section>
    <WebsiteBuilder context={catalog.context} references={catalog.references}/>
  </div>;
}
