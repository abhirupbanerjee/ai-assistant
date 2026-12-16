'use client';

import {useEffect,useState} from 'react';
import {compare,type Detail,type Pin,type Target} from '@/lib/dev/review';
import {CompareWebsite,SavedWebsite,type Saved} from '../sites/BuildReview';
import {proposedFix} from '@/lib/dev/website-design';
import {syntaxLanguage} from '@/lib/dev/languages';

const button='rounded-lg border bg-white px-3 py-2 font-medium hover:bg-slate-100 disabled:opacity-50';
const primary='rounded-lg bg-indigo-700 px-4 py-2 font-semibold text-white disabled:opacity-50';
const labels:Record<string,string>={
  website:'Save private revision',apply:'Apply to private draft',branch:'Create GitHub branch',commit:'Create detached commit',
  push:'Push commit to branch',pull:'Open pull request',merge:'Merge pull request',deploy:'Request staging deployment',
  syntax:'Check draft syntax',build:'Build Python bytecode',test:'Run Python unit tests',
};
type Receipt={saved?:Saved;id?:string;next?:string;branch?:string;commit?:string;pull?:number;merged?:string;deployment?:number};
async function digest(text:string) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
}

export function Changes({query,detail,name,target,destination,git,dirty,version}:{
  version?:number;
  dirty:{current:boolean};query:Target & Pin & {context:string};detail:Detail;name:string;target:string;destination?:string;git?:boolean;
}) {
  const original=detail.current ?? '';
  const [draft,edit]=useState(original);
  const [editing,open]=useState(false);
  const [receipt,save]=useState<Receipt>();
  const [decision,ask]=useState('');
  const [busy,lock]=useState(false);
  const [message,report]=useState('');
  const [error,warn]=useState('');
  useEffect(()=>{
    if (!editing || receipt?.saved || draft===original) return;
    dirty.current=true;
    const guard=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=true;};
    window.addEventListener('beforeunload',guard);
    return ()=>{dirty.current=false;window.removeEventListener('beforeunload',guard);};
  },[dirty,editing,draft,original,receipt?.saved]);
  if (detail.redacted || detail.current===null || ('pr' in query && query.pr)) return null;
  if (receipt?.saved) return <SavedWebsite saved={receipt.saved} path={detail.path}/>;
  if (!editing) return <button className={button} onClick={()=>open(true)}>Edit a private draft</button>;
  const next=receipt?receipt.next:'apply';
  const language=syntaxLanguage(detail.path);
  const cloud=['syntax','test','build'].includes(decision);
  const bytes=new TextEncoder().encode(draft).length;
  const long=original.split('\n').length+draft.split('\n').length>4000;
  const valid=!long && bytes>0 && bytes<=131072 && draft!==original;
  const fix=version!==undefined?proposedFix(detail.path,draft):undefined;
  const remote=git && 'repo' in query;
  const description:Record<string,string>={
    website:'Create a new private revision from this file and the other pinned files. Earlier approval and verification will no longer apply. The live website stays unchanged.',
    apply:'Send the replacement to the app to verify the draft against the pinned file. The draft stays in this tab. No project files change.',
    branch:'Create the displayed branch at the pinned revision on GitHub.',
    commit:'Send the replacement to GitHub and create a commit object without moving the branch.',
    push:'Advance only the displayed branch without force. Repository workflows may run.',
    pull:'Open a pull request against '+target+'. Collaborators may be notified.',
    merge:'Merge into '+target+'. This changes the default branch and can trigger deployments.',
    deploy:'Request a GitHub deployment of the merged revision to staging. External automation may run.',
  };
  function download() {
    const url=URL.createObjectURL(new Blob([draft],{type:'text/plain;charset=utf-8'}));
    const a=document.createElement('a');
    a.download=detail.path.split('/').pop()!;a.href=url;a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  async function approve() {
    lock(true);warn('');report('');
    try {
      const body={...query,path:detail.path,draft,approved:true};
      const response=await fetch('/api/dev/'+(cloud?'environments':'changes'),{method:'POST',cache:'no-store',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(cloud?
          {...body,action:'cloud',operation:decision}:
          {...body,version,original:await digest(original),name,target,step:decision,id:receipt?.id})});
      const data=await response.json();
      if (!response.ok) throw Error(data.error || 'Refresh the review before trying again.');
      if (cloud) report(labels[decision]+' · '+(data.status==='passed'?'Passed':data.status==='issues'?'Failed':'Unavailable'));
      else {
        save(data);
        report(decision==='apply'?'Draft ready to download. '+(!data.next?'Remote actions unavailable for this file.':''):
          labels[decision]+' · Confirmed by GitHub');
      }
    } catch (e) {warn(e instanceof Error?e.message:'Action unconfirmed. Check your project before retrying.');}
    finally {ask('');lock(false);}
  }
  const change=(text:string)=>{
    edit(original.includes('\r\n') && !original.replaceAll('\r\n','').includes('\n')?text.replaceAll('\n','\r\n'):text);
    save(undefined);ask('');report('');warn('');
  };
  // Escape control characters and distinguish CRLF from LF in the decision view.
  const visible=(s:string)=>s.split('\n').map(line=>JSON.stringify(line).slice(1,-1)).join('\n').replace(/[\u202a-\u202e\u2066-\u2069]/g,
    c=>'\\u'+c.charCodeAt(0).toString(16));
  return <section className="space-y-3 rounded-xl border bg-white p-4">
    <h2 className="break-all font-semibold">Private draft · {detail.path}</h2>
    <p className="text-xs text-slate-600">One file in this tab. Leaving this view clears the draft and pending decisions. Download before leaving.</p>
    <textarea data-unsaved-dev-draft={draft!==original && !receipt?.saved || undefined} aria-label="Draft contents" className="w-full rounded-lg border p-3 font-mono text-xs" rows={10}
      spellCheck={false} value={draft} disabled={busy || !!decision || !!receipt?.branch && receipt.next!=='branch'} onChange={e=>change(e.target.value)}/>
    <p className="text-xs">{bytes.toLocaleString()} / 131,072 bytes · {remote?'GitHub actions require separate approval.':version!==undefined?'Save a private revision after reviewing the draft.':'Download only. No publishing.'}</p>
    {!decision && fix && <button className={button} onClick={()=>change(fix.replaceAll('\r\n','\n'))}>Propose mobile layout fixes</button>}
    {valid && version!==undefined && 'site' in query && <CompareWebsite site={query.site} version={version} head={query.head} path={detail.path} draft={draft}/>}
    {long && <p role="alert">The original and draft together exceed the 4,000-line diff limit.</p>}
    {valid && <pre aria-label="Proposed diff" className="max-h-72 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-white">
      {compare(visible(original),visible(draft)).map((row,i)=>
        <span key={i} className={'block '+(!row.after?'text-red-300':!row.before?'text-emerald-300':'text-slate-400')}>
          {!row.after?'- ':!row.before?'+ ':'  '}{row.text}</span>)}
    </pre>}
    {receipt?.branch && <div className="space-y-1 break-all rounded-lg bg-slate-50 p-3 font-mono text-xs">
      <p>{name} · {receipt.branch} → {target}</p>
      {receipt.commit && <p>Commit {receipt.commit}</p>}
      {receipt.pull && <a className="text-indigo-700 underline" href={'https://github.com/'+name+'/pull/'+receipt.pull} target="_blank" rel="noreferrer">Pull request #{receipt.pull}</a>}
      {receipt.merged && <p>Merged {receipt.merged}</p>}
      {receipt.deployment && <p>Staging request #{receipt.deployment} · Check deployment status on GitHub</p>}
    </div>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert" className="text-rose-800">{error}</p>}
    {decision?<div className="space-y-3 break-all rounded-lg bg-amber-50 p-3">
      <p>{name} · {detail.path} · {query.head}</p>
      <p>{cloud?'Send the revised file to '+destination+'? '+(decision==='test'?'The isolated process executes the module and its unittest cases.':'Only the selected check will run.'):description[decision]}</p>
      <button className={primary} disabled={busy} onClick={()=>void approve()}>{busy?'Waiting…':'Approve · '+labels[decision]}</button>
      <button className={button+' ml-2'} disabled={busy} onClick={()=>ask('')}>Cancel decision</button>
    </div>:<div className="flex flex-wrap gap-2">
      {next && <button className={primary} disabled={!valid} onClick={()=>ask(next)}>Review · {labels[next]}</button>}
      {receipt && <button className={button} onClick={download}>Download revised file</button>}
      {language && destination && (language==='py'?['syntax','build','test']:['syntax']).map(op=>
        <button className={button} key={op} disabled={!valid} onClick={()=>ask(op)}>{labels[op]}</button>)}
      <button className={button} onClick={()=>{
        if (draft!==original && !window.confirm('Discard this tab’s draft and remaining decisions? Completed actions will remain.')) return;
        edit(original);save(undefined);report('');warn('');open(false);
      }}>Close draft</button>
    </div>}
  </section>;
}
