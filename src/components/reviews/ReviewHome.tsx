'use client';

import {useEffect,useState} from 'react';
import {Blocks,FileCode2,ShieldCheck} from 'lucide-react';
import {kinds,labels,type Draft,type Kind,type Opened,type Summary} from '@/lib/dev/reviews/model';
import type {Catalog} from '@/lib/dev/review';
import {button,call,Field,field,ReviewError,grid,link,panel,primary,row,type Mutation} from './shared';
import Views from './Views';
import Design from './Design';
import Code from './Code';
import Cyber from './Cyber';
import Findings from './Findings';
import Decisions from './Decisions';

const starts=[
  {icon:Blocks,name:'Design or review a system',detail:'Map components, decisions and data contracts.'},
  {icon:FileCode2,name:'Review source code',detail:'Inspect a pull request, repository or Site revision.'},
  {icon:ShieldCheck,name:'Run a cyber review',detail:'Assess controls, evidence and residual risks.'}
];
type Item=Summary&{actor:number};
type Page={catalog:Catalog;onFocus:(active:boolean)=>void};

function changes(a:Draft,b:Draft){
  const parts:string[]=[];
  for(const k of Object.keys(a) as (keyof Draft)[]){
    if(JSON.stringify(a[k])===JSON.stringify(b[k]))continue;
    if(k!=='design'){parts.push(k);continue;}
    for(const key of Object.keys(a.design) as (keyof Draft['design'])[]){
      const old=a.design[key],next=b.design[key];
      if(JSON.stringify(old)===JSON.stringify(next))continue;
      if(!Array.isArray(old)||!Array.isArray(next)){parts.push(key);continue;}
      for(const v of next){
        const prior=old.find(x=>x.id===v.id);
        if(JSON.stringify(prior)!==JSON.stringify(v))parts.push(key+' · '+('name' in v?v.name:'source' in v?v.source:v.boundary)+(prior?' changed':' added'));
      }
      for(const v of old)if(!next.some(x=>x.id===v.id))parts.push(key+' · '+v.id+' removed');
    }
  }
  return parts;
}
// Merge independent edits recursively. Collections are indivisible to avoid
// silently overwriting reordered rows or recreating deleted references.
function mergeDraft(base:Draft,local:Draft,latest:Draft){
  const conflicts:string[]=[];
  function merge(a:unknown,b:unknown,c:unknown,path:string):unknown{
    if(JSON.stringify(a)===JSON.stringify(b))return c;
    if(JSON.stringify(a)===JSON.stringify(c)||JSON.stringify(b)===JSON.stringify(c))return b;
    if(a && b && c && typeof a==='object' && typeof b==='object' && typeof c==='object' && !Array.isArray(a)){
      return Object.fromEntries(Object.keys(a).map(k=>[k,merge(Reflect.get(a,k),Reflect.get(b,k),Reflect.get(c,k),path?path+'.'+k:k)]));
    }
    conflicts.push(path);
    return b;
  }
  return {draft:merge(base,local,latest,'') as Draft,conflicts};
}

function Workspace({catalog,v,refresh,act,edit,change}:{catalog:Catalog;v:Opened;refresh:(version?:number)=>void;act:Mutation;edit?:Draft;change:(d?:Draft)=>void}){
  const c=v.body;
  const d=edit||c.draft,dirty=!!edit;
  const [tab,select]=useState<string>(v.history?'Scope':v.body.draft.tracks[0]==='code'?'Source code':'Scope');
  const [previous,compare]=useState<Opened>();
  const [error,warn]=useState('');
  const owner=v.actor===v.owner,editing=owner && !v.history && c.state==='Draft';
  const props={catalog,v,editing,act};
  function update(patch:Partial<Draft>){
    const value={...d,...patch};change(value);
  }
  const diff=previous?changes(previous.body.draft,c.draft):[];
  // Keep in-progress notes across tab switches and unrelated actions in
  // this submission. Reset only the form whose action was recorded.
  const formKey=(actions:string[])=>[v.id,c.revision,c.state,v.events.find(e=>e.actor===v.actor && actions.includes(e.action))?.version].join('/');
  const work=['Scope',...d.tracks.map(k=>labels[k]),'Findings','Decisions','History'];
  return <section className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
    <div className={row}>
      <a className="text-indigo-700 underline" href="/dev">← Review queue</a>
      <span>v{c.revision} · {c.state} · Record {v.version}</span>
      <button className={button} disabled={dirty} onClick={()=>refresh()}>Refresh latest</button>
    </div>
    <header><h1 className="text-3xl font-semibold tracking-tight">{d.title}</h1>
      {v.history?<p className="font-semibold text-indigo-800">Historical snapshot · read-only</p>:
        <div className="mt-2 flex flex-wrap gap-2">{d.tracks.map(k=><span key={k} className="rounded-md bg-slate-100 px-2 py-1">{labels[k]} · {c.decisions[k]?.outcome||'Pending'}</span>)}</div>}
    </header>
    {!v.live && <p role="alert" className="rounded-lg bg-amber-50 p-3">
      {v.closed?'This pull request has closed. Saved evidence is historical.':'Source or recorded checks have changed.'} Replace the pin in a new draft.
    </p>}
    {!v.history && !v.membersActive && <p role="alert">Update inactive assignments before proceeding.</p>}
    <div className={row}>{work.map(k=><button key={k} className={k===tab?primary:button} aria-pressed={tab===k} onClick={()=>select(k)}>{k}</button>)}</div>
    {editing && <div className={row+' sticky top-0 z-[5] border-b bg-white py-2 lg:hidden'}>
      <button className={primary} disabled={!dirty||!d.title.trim()} onClick={()=>void act('save',{draft:d})}>Save changes</button>
      {dirty?'Unsaved changes':'Draft saved'}</div>}
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="min-w-0 space-y-4">
        {tab==='Scope' && <fieldset className={panel} disabled={!editing}>
          <Field name="Project name" value={d.title} set={title=>update({title})}/>
          <Field name="Scope and acceptance criteria" large value={d.scope} set={scope=>update({scope})} placeholder="What question should this review answer?"/>
          {v.chatAvailable!==undefined && <p>{v.chatAvailable?'Selected statement confirmed from Chat.':'Original Chat reference unavailable.'}</p>}
          <Field name="Exclusions and limitations" large value={d.exclusions} set={exclusions=>update({exclusions})}/>
          <Field name="Review due" type="date" value={d.due} set={due=>update({due})}/>
          <p className="font-semibold">Required reviews for this submission</p>
          <div className={row}>{kinds.map(k=><label key={k}>
            <input type="checkbox" checked={d.tracks.includes(k)} disabled={d.tracks.includes(k)&&(d.tracks.length===1||!!c.source&&k==='code'||c.findings.some(f=>f.track===k))}
              onChange={e=>update({tracks:e.target.checked?[...d.tracks,k]:d.tracks.filter(t=>t!==k)})}/> {labels[k]}</label>)}</div>
          <p className="text-slate-600">Use references and summaries. Keep secrets, client records and raw source out of review fields. Project members can access previous versions.</p>
        </fieldset>}
        {tab===labels.design && <Views design={d.design}/>}
        {tab===labels.design && <Design editing={editing} value={d.design} set={design=>update({design})}/>}
        {tab===labels.cyber && <Cyber {...props} value={d.cyber} set={cyber=>update({cyber})}/>}
        {tab===labels.code && <>
          <Code {...props} editing={editing&&!dirty}/>
          <fieldset disabled={!editing} className={panel}>
            <Field large name="Expected behavior and design references" value={d.code.expectation} set={expectation=>update({code:{...d.code,expectation}})}/>
            <Field large name="Test evidence on this revision" value={d.code.tests} set={tests=>update({code:{...d.code,tests}})}/>
            <Field large name="Coverage and exclusions" value={d.code.limitations} set={limitations=>update({code:{...d.code,limitations}})}/>
            <label><input type="checkbox" checked={d.code.requireChecks} onChange={e=>update({code:{...d.code,requireChecks:e.target.checked}})}/> Require passing recorded checks</label>
          </fieldset>
        </>}
        <div hidden={dirty||tab!=='Findings'}><Findings key={formKey(['finding','comment'])} {...props}/></div>
        <div hidden={dirty||tab!=='Decisions'}><Decisions key={formKey(['approve','request','self','assign','attach'])} {...props}/></div>
        {['Findings','Decisions','History'].includes(tab) && dirty?<p className={panel}>Save your draft to continue.</p>:<>
          {tab==='History' && <section className={panel}><h3 className="text-lg font-semibold">Revision history</h3>
            {previous && <div className="space-y-2 rounded-lg bg-indigo-50 p-3">
              <strong>Compared with submission v{previous.body.revision}</strong>
              <p>{diff.join(' · ')||'No draft fields changed.'}</p>
              {previous.body.source?.pin.head!==c.source?.pin.head && <p>Source revision changed.</p>}
              {diff.length>0 && <p>Recheck linked tests, controls and the metric before approving the new submission.</p>}
            </div>}
            {error && <p role="alert">{error}</p>}
            {v.events.map(e=><div key={e.version} className="space-y-2 border-t pt-2">
              <p>{e.at} · #{e.actor} · {e.action} · v{e.revision} · {e.reason}</p>
              <div className={row}>
                <button className={button} onClick={()=>refresh(e.version)}>View record {e.version}</button>
                <button className={button} onClick={()=>void call<Opened>(catalog,'open',{id:v.id,history:e.version}).then(compare).catch(e=>warn(e.message))}>Compare</button>
              </div></div>)}
            {!v.history && owner && <button className="text-rose-700 underline" onClick={()=>{if(confirm('Permanently delete this project and all review history?'))void act('purge');}}>Delete review project</button>}
          </section>}
        </>}
      </div>
      <aside className={panel+' lg:sticky lg:top-4'}>
        {editing && <button className={primary+' w-full'} disabled={!dirty||!d.title.trim()} onClick={()=>void act('save',{draft:d})}>Save draft</button>}
        {dirty && <p role="status">Unsaved changes</p>}
        {!v.history && <><strong className={v.ready?'block text-emerald-800':'block text-slate-800'}>{v.ready?'Ready for reviewed scope':'Readiness pending'}</strong>
          {v.blocked.slice(0,5).map((item,i)=><p key={i} className="text-slate-600">{item}</p>)}
          <button className={button} onClick={()=>select('Decisions')}>Review decisions</button>
          {catalog.chatTransfer && !dirty && <a className="block text-indigo-700 underline" href={'/chat?devReview='+v.id+'&record='+v.version}>Discuss in Chat</a>}
          {Object.values(c.exceptions).map((note,i)=><p key={i} className="text-amber-900">Risk exception until {note.expires}</p>)}
          {c.prototype && <a className="block text-indigo-700 underline" href={'/dev?site='+c.prototype.site}>Inspect prototype · {c.prototype.outdated?'outdated':c.prototype.head.slice(0,10)}</a>}
          {owner && catalog.prototypes && c.state==='Submitted' && c.decisions.design?.outcome==='Approved' &&
            <a className="block text-indigo-700 underline" href={'/sites?devReview='+v.id+'&record='+v.version+'#prototypes'}>Build a prototype in Sites</a>}
        </>}
      </aside>
    </div>
  </section>;
}

export default function ReviewHome({catalog,onFocus}:Page){
  const [items,list]=useState<Item[]>([]),[filter,choose]=useState('Recent work'),[offset,page]=useState(0);
  const [opened,show]=useState<Opened>(),[busy,lock]=useState(false),[error,warn]=useState('');
  const [edit,change]=useState<Draft>();
  const [latest,offer]=useState<Opened>();
  const merge=opened && edit && latest && mergeDraft(opened.body.draft,edit,latest.body.draft);
  function resolve(value?:Draft){
    show(latest);change(value);offer(undefined);warn('');render(n=>n+1);
  }
  const [epoch,render]=useState(0);
  const dirty=!!edit;
  useEffect(()=>{onFocus(!!opened);},[onFocus,opened]);
  useEffect(()=>{
    if(!dirty)return;
    const leave=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true;};
    window.addEventListener('beforeunload',leave);return ()=>window.removeEventListener('beforeunload',leave);
  },[dirty]);
  useEffect(()=>{
    let active=true;
    const id=new URLSearchParams(location.search).get('review');
    const load=async()=>{
      try{
        if(id){
          const v=await call<Opened>(catalog,'open',{id});if(active)show(v);
        }else{
          const data=await call<Item[]>(catalog,'list',{offset});if(active)list(data);
        }
      }catch(e){if(active)warn(e instanceof Error?e.message:'Unable to open review.');}
    };
    void load();return ()=>{active=false;};
  },[catalog,offset]);
  async function act(action:string,data:object={}){
    if(busy||dirty&&action!=='save')return;
    lock(true);warn('');
    try{
      const id=opened?.id||crypto.randomUUID();
      if(action!=='open')await call(catalog,action,{id,version:opened?.version,request:crypto.randomUUID(),...data});
      if(action==='purge'){location.assign('/dev');return;}
      if(action==='create')window.history.replaceState(null,'',link(id));
      const v=await call<Opened>(catalog,'open',{id,...(action==='open'?data:{})});
      show(v);change(undefined);
      if(action==='open'||action==='create')render(n=>n+1);
    }catch(e){
      if(action==='save' && opened && edit && e instanceof ReviewError && e.status===409){
        try{
          const next=await call<Opened>(catalog,'open',{id:opened.id});
          if(next.version!==opened.version){offer(next);window.scrollTo(0,0);return;}
        }catch{warn('Could not load the latest record. Your draft is still here. Retry Save draft.');return;}
      }
      warn(e instanceof Error?e.message:'Review unavailable.');
    }
    finally{lock(false);}
  }
  const records=items.filter(i=>filter==='Recent work'||(filter==='Needs my review'?i.reviewer===i.actor&&i.state==='Submitted'&&i.pending>0:
    filter==='Changes requested'?i.state===filter:!!i.expiry&&Date.parse(i.expiry)<=Date.now()+30*86400000));
  return <fieldset className="min-w-0 space-y-5 border-b pb-7" disabled={busy} aria-busy={busy}>
    {error && <p role="alert" className="sticky top-1 z-10 rounded-lg bg-rose-50 p-3 text-rose-950">{error} <a href="/dev" className="underline">Review queue</a></p>}
    {latest && merge && edit?<section className={panel}>
      <h2 role="alert" className="text-xl font-semibold">Review changed · Record {latest.version}</h2>
      <p>Compare the copies below. Merging keeps your changes and independent updates from the latest draft. You can edit the result before saving.</p>
      {merge.conflicts.length>0 && <p className="text-amber-800">Both copies changed these fields. A merge will use your values for {merge.conflicts.join(', ')}.</p>}
      <div className={grid}>
        <label>Your unsaved copy<textarea readOnly className={field} rows={10} value={JSON.stringify(edit,null,2)}/></label>
        <label>Latest saved copy<textarea readOnly className={field} rows={10} value={JSON.stringify(latest.body.draft,null,2)}/></label>
      </div>
      <div className={row}>
        {latest.body.state==='Draft' && latest.actor===latest.owner?
          <button className={primary} onClick={()=>resolve(merge.draft)}>Merge my changes</button>:
          <p>This record is no longer editable. Copy your work before continuing.</p>}
        <button className={button} onClick={()=>{if(confirm('Discard your unsaved changes and open the latest record?'))resolve();}}>Discard my changes</button>
      </div>
    </section>:opened?<Workspace key={epoch} catalog={catalog} v={opened} edit={edit} change={change} refresh={history=>void act('open',{history})} act={act}/>:<>
      <h1 className="text-3xl font-semibold tracking-tight">What would you like to work on?</h1>
      <div className="grid gap-3 md:grid-cols-3">{starts.map(({icon:Icon,name,detail},i)=>
        <button className={panel+' text-left transition hover:border-indigo-400 hover:bg-indigo-50'} key={name} onClick={()=>void act('create',{track:kinds[i] as Kind})}>
          <Icon size={22} className="text-indigo-700"/><strong className="block text-lg">{name}</strong><span className="block text-slate-600">{detail}</span>
        </button>)}</div>
      <div className={row}>{['Recent work','Needs my review','Changes requested','Evidence expiring'].map(name=>
        <button key={name} className={filter===name?primary:button} onClick={()=>choose(name)}>{name}</button>)}</div>
      {records.map(i=><a href={link(i.id)} key={i.id} className={grid+' border-t py-2 hover:text-indigo-700'}>
        <span><strong>{i.title}</strong> · v{i.revision} · {i.state}</span>
        <span>{i.tracks.map(k=>labels[k]).join(' · ')} · #{i.owner} {i.due && '· Due '+i.due}</span>
      </a>)}
      {!records.length && <p className="text-slate-600">No matching reviews on this page.</p>}
      <div className={row}>{!!offset && <button className={button} onClick={()=>page(offset-50)}>Previous reviews</button>}
        {items.length===50 && <button className={button} onClick={()=>page(offset+50)}>More reviews</button>}</div>
      <h2 className="text-xl font-semibold">Project tools</h2>
    </>}
  </fieldset>;
}
