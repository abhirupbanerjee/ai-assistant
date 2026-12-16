'use client';
import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import type {Catalog} from '@/lib/dev/review';
import {api,button,call,field,link,primary,row,type Transfer} from './shared';
const Access=createContext<Catalog|undefined>(undefined);
export function ReviewAccess({children}:{children:ReactNode}){
  const [access,set]=useState<Catalog>();
  useEffect(()=>{
    let active=true;
    void api<Catalog>('/api/dev').then(c=>{if(active && c.chatTransfer)set(c);}).catch(()=>{});
    return ()=>{active=false;};
  },[]);
  return <Access.Provider value={access}>{children}</Access.Provider>;
}
export function SendToDev({id,text}:{id:string;text:string}){
  const access=useContext(Access);
  const dialog=useRef<HTMLDialogElement>(null);
  const [selection,set]=useState(''),[error,warn]=useState(''),[busy,lock]=useState(false);
  if(!access)return null;
  async function send(){
    if(!access||busy)return;
    lock(true);warn('');
    try{
      const project=crypto.randomUUID();
      await call(access,'chat',{id:project,request:crypto.randomUUID(),ref:id,reason:selection,track:'design'});
      location.assign(link(project));
    }catch(e){warn(e instanceof Error?e.message:'Check access to the original message.');}
    finally{lock(false);}
  }
  return <>
    <button className="text-xs underline" onClick={()=>{set(text.slice(0,4000));dialog.current?.showModal();}}>Send to Dev</button>
    <dialog className="m-auto max-w-lg rounded-2xl p-6 text-left text-sm text-slate-900 backdrop:bg-slate-950/40" ref={dialog}>
      <h2 className="text-lg font-semibold">New technical design in Dev</h2>
      <p className="my-3">Keep one exact excerpt you are authorized to retain. It becomes a separate private project record and can outlive this chat. No attachments will be copied.</p>
      <textarea className={field} aria-label="Selected message excerpt" value={selection} maxLength={4000} rows={6} onChange={e=>set(e.target.value)}/>
      {error && <p role="alert">{error}</p>}
      <div className={row+' mt-4'}><button className={button} onClick={()=>dialog.current?.close()}>Cancel</button>
        <button className={primary} disabled={busy||!selection.trim()||!text.includes(selection.trim())} onClick={()=>void send()}>Confirm excerpt</button></div>
    </dialog>
  </>;
}
export function ReviewSummary({id,version,close}:{id:string;version:number;close:()=>void}){
  const [summary,set]=useState<Transfer>(),[message,warn]=useState('Loading review…');
  useEffect(()=>{
    let active=true;
    const refresh=async()=>{
      if(document.hidden){set(undefined);return;}
      try{
        const c=await api<Catalog>('/api/dev');
        const data=await call<Transfer>(c,'summary',{id,version});
        if(active)set(data);
      }catch{if(active){set(undefined);warn('This review has changed or access is unavailable.');}}
    };
    void refresh();
    document.addEventListener('visibilitychange',refresh);
    return ()=>{active=false;document.removeEventListener('visibilitychange',refresh);};
  },[id,version]);
  return <section className="h-full space-y-4 overflow-auto bg-white p-6 text-slate-900 [overflow-wrap:anywhere]">
    <div className="flex justify-between"><strong>Dev review</strong><button className={button} onClick={close}>Close</button></div>
    {summary?<><h2 className="text-xl font-semibold">{summary.title} · v{summary.revision}</h2>
      <p>{summary.tracks.join(' · ')} · {summary.ready?'Ready for reviewed scope':'Pending'}</p>
      <p className="whitespace-pre-wrap">{summary.scope}</p>
      <p className="text-sm text-slate-600">This summary is visible only in the panel. Choose what to include in your message.</p></>:<p>{message}</p>}
    <a className={button} href={link(id)}>Open in Dev</a>
  </section>;
}
