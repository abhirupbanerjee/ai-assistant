'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Clipboard, Download, FileCode2, FolderGit2, GitPullRequest, Globe, LockKeyhole, RefreshCw, Search } from 'lucide-react';
import {WebsiteHandoff} from '@/app/champ/WebsiteHandoff';
import ProjectAudit from '@/app/dev/Audit';
import WebsiteBuilder from '@/app/dev/WebsiteBuilder';
import { Changes } from '@/app/dev/Changes';
import { DesktopPanel, SandboxCheck } from '@/app/dev/Environments';
import { changed, compare, planFor, testFile, type Catalog, type Detail, type Evidence,
  type Finding, type Project, type Repositories, type Target } from '@/lib/dev/review';

const panel='rounded-xl border border-slate-200 bg-white';
const button='inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium hover:bg-slate-100 disabled:opacity-50';
const primary='inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-700 px-4 py-2 font-semibold text-white hover:bg-indigo-800 disabled:opacity-50';
const field='block w-full rounded-lg border border-slate-300 bg-white p-2 text-sm text-slate-900';
const heading='text-xs font-semibold uppercase tracking-widest text-slate-500';
class RequestError extends Error {
  constructor(message:string,public status:number) { super(message); }
}
async function request<T>(body?:object) {
  const response=await fetch('/api/dev',{cache:'no-store',...(body?{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const json=await response.json();
  if (!response.ok) throw new RequestError(json.error || 'Review unavailable.',response.status);
  return json as T;
}
function Checks({project}:{project:Project}) {
  const {items,partial,unavailable}=project.checks;
  return <section className={panel+' space-y-3 p-4'}>
    <h3 className="font-semibold">Recorded checks</h3>
    <p className="break-all text-xs text-slate-500">Results for {project.head}. Dev has not run any tests.</p>
    {items.map((check,i)=><div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2" key={i}>
      <span className="min-w-0 break-words">{check.name}</span>
      <span className={'rounded-md px-2 py-1 text-xs font-medium '+(['success','passed'].includes(check.status)?'bg-emerald-50 text-emerald-800':
        ['failure','failed','timed_out'].includes(check.status)?'bg-rose-50 text-rose-800':'bg-slate-100')}>{check.status.replaceAll('_',' ')}</span>
    </div>)}
    {unavailable?<p>Check history unavailable. Verify provider permissions.</p>:!items.length?<p>No recorded checks for this revision.</p>:null}
    {partial && <p>Showing the first 50 checks.</p>}
  </section>;
}

function Source({detail}:{detail:Detail}) {
  const [focus,setFocus]=useState<Finding>();
  const [offset,setOffset]=useState(0);
  const rows=useMemo(()=>compare(detail.previous,detail.current),[detail]);
  const size=160;
  const position=(finding:Finding)=>rows.findIndex(row=>row[finding.side==='base'?'before':'after']===finding.line);
  const active=focus?position(focus):-1;
  const observations=(name:string,items:Finding[])=><section className="space-y-2">
    <h3 className={heading}>{name}</h3>
    {items.map((item,i)=><button key={i} className="block w-full rounded-md p-1 text-left hover:bg-indigo-50" onClick={()=>{
      const index=position(item);
      setOffset(Math.max(0,index-3));setFocus(item);
      requestAnimationFrame(()=>document.getElementById('dev-focus')?.scrollIntoView({block:'center'}));
    }}>
      <span className="mr-2 inline-block rounded bg-indigo-50 px-1.5 font-mono text-xs text-indigo-800">{item.side==='base'?'Base':'Current'} L{item.line}</span>
      {item.message}
    </button>)}
    {!items.length && <p>No review markers found. Other issues may still exist.</p>}
  </section>;
  return <article className={panel+' min-w-0 overflow-hidden'}>
    <div className="space-y-4 p-4">
      <h2 className="break-all font-mono font-semibold">{detail.path}</h2>
      <p className="text-xs text-slate-500">Local pattern analysis. Select a note to see its source line.</p>
      {observations('Code guide',detail.notes)}
      {observations('Review notes',detail.review)}
      {detail.redacted && <p className="rounded bg-amber-50 p-2 text-amber-900">Some lines are masked. The comparison may omit changes on those lines.</p>}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 border-t p-3 text-xs">
      <span>{detail.base?'Base → Current':'Current source'} · Rows {offset+1}–{Math.min(offset+size,rows.length)} of {rows.length}</span>
      <div className="flex gap-1"><button className={button} disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-size))}>Previous lines</button>
        <button className={button} disabled={offset+size>=rows.length} onClick={()=>setOffset(offset+size)}>Next lines</button></div>
    </div>
    <div className="max-h-[55vh] overflow-auto bg-slate-950 py-3 font-mono text-xs leading-6 text-slate-200" tabIndex={0} aria-label="File source">
      {rows.slice(offset,offset+size).map((row,i)=>{
        const added=detail.base && !row.before;
        const removed=!row.after;
        const selected=active===offset+i;
        return <div key={offset+i} id={selected?'dev-focus':undefined} className={'w-max min-w-full whitespace-pre pr-4 '+(selected?'bg-indigo-800':
          removed?'bg-red-950 text-red-100':added?'bg-emerald-950 text-emerald-100':'')}>
          <span className="inline-block select-none px-3 text-slate-400">{detail.base && String(row.before || '').padStart(5)+' '}
            {String(row.after || '').padStart(5)} {removed?'-':added?'+':' '}</span>{row.text}
        </div>;
      })}
    </div>
  </article>;
}

function canLeave(dirty:{current:boolean}) {
  return !dirty.current || window.confirm('Leave this draft? Download it first to keep your edits. Completed actions will remain.');
}

function ProjectReview({audits,websites,dirty,scope,target,project,open,reset,sandbox,changes,git}:{audits?:boolean;websites?:boolean;dirty:{current:boolean};changes?:boolean;git?:boolean;scope:string;target:Target;project:Project;sandbox?:string;
  open:(target:Target)=>void;reset:()=>void}) {
  const [tab,view]=useState('Files');
  const [filter,search]=useState('');
  const [onlyChanges,filterChanges]=useState(false);
  const [detail,display]=useState<Detail>();
  const [evidence,record]=useState<Evidence[]>([]);
  const [goal,setGoal]=useState('');
  const [latest,showLatest]=useState(project);
  const [plan,prepare]=useState('');
  const [busy,lock]=useState(false);
  const [error,warn]=useState('');
  const [copied,confirm]=useState(false);
  const [stale,block]=useState(false);
  const query={...target,context:scope,head:project.head,base:project.base,targetTip:project.targetTip};
  const visible=project.files.filter(f=>(!onlyChanges || changed(f)) && f.path.toLowerCase().includes(filter.toLowerCase()));
  const [limit,setLimit]=useState(150);
  const proposal=project.files.filter(changed);
  function failed(e:unknown) {
    if (e instanceof RequestError && [401,403,404,409,502,503].includes(e.status)) {
      block(true);display(undefined);record([]);prepare('');
    }
    warn(e instanceof Error?e.message:'Unable to complete review.');
  }
  async function read(path:string) {
    if (!canLeave(dirty)) return;
    lock(true);warn('');display(undefined);prepare('');confirm(false);
    try {
      const data=await request<Detail>({...query,action:'file',path});
      display(data);
      record(list=>[...list.filter(f=>f.path!==path),{path,notes:data.notes,review:data.review,redacted:data.redacted}]);
    } catch (e) {failed(e);} finally {lock(false);}
  }
  async function generate() {
    lock(true);warn('');prepare('');confirm(false);
    try {
      const verified=await request<Project>({...query,action:'review'});
      showLatest(verified);
      prepare(planFor(verified,evidence,goal));
    } catch (e) {failed(e);} finally {lock(false);}
  }
  async function copy() {
    try {await navigator.clipboard.writeText(plan);confirm(true);}
    catch {warn('Clipboard access unavailable. Select the text or download the plan.');}
  }
  function download() {
    const url=URL.createObjectURL(new Blob([plan],{type:'text/plain;charset=utf-8'}));
    const link=document.createElement('a');
    link.href=url;link.download='Dev-review-'+project.head.slice(0,12)+'.txt';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  if (stale) return <section className={panel+' space-y-4 p-6'}><p role="alert">{error}</p>
    <button className={button} onClick={reset}>Return to projects</button></section>;
  return <div className="space-y-5">
    <section className={panel+' space-y-4 p-5'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0"><p className={heading}>{'repo' in target?'GitHub connector':'Website Project'}</p>
          <h1 className="mt-1 break-words text-2xl font-semibold">{project.name}</h1>
          <p className="break-words text-slate-600">{project.title}</p></div>
        <button className={button} disabled={busy} onClick={()=>{if (!evidence.length || window.confirm('Reopen the latest version and clear the current review?')) open(target);}}><RefreshCw size={15}/> Reopen latest</button>
      </div>
      <div className="grid gap-3 rounded-lg bg-slate-50 p-3 text-xs sm:grid-cols-2">
        <div>Pinned revision<code className="mt-1 block break-all text-indigo-900">{project.head}</code></div>
        {project.targetTip && <div>Target branch tip<code className="mt-1 block break-all">{project.targetTip}</code></div>}
        <div>{project.base?<>Comparison base<code className="mt-1 block break-all">{project.base}</code></>:<>Single revision · no comparison selected</>}</div>
      </div>
      {'repo' in target && <label className="flex flex-wrap items-center gap-3"><GitPullRequest size={17}/> Review target
        <select className={field+' sm:max-w-md'} disabled={busy} value={target.pr || ''} onChange={e=>{if (canLeave(dirty)) open({...target,pr:Number(e.target.value)||undefined});}}>
          <option value="">Default branch</option>
          {project.pulls?.map(pr=><option key={pr.number} value={pr.number}>#{pr.number} {pr.title}</option>)}
        </select>{project.pulls===null && <span>Pull requests unavailable.</span>}</label>}
      <p className="text-xs text-slate-600">{project.files.length} files · {proposal.length} changed · {evidence.length} inspected · {project.hidden} hidden · {project.files.filter(f=>testFile(f.path)).length} possible test files</p>
    </section>
    <nav aria-label="Review views" className="flex flex-wrap gap-2">
      {['Files','Checks',...(audits?['Audit']:[]),'Change plan'].map(name=><button key={name} aria-pressed={tab===name} onClick={()=>{if (name===tab || canLeave(dirty)) view(name);}}
        className={name===tab?primary:button}>{name}</button>)}
    </nav>
    {error && <p className="text-rose-800" role="alert">{error}</p>}
    {tab==='Files' && <div className="grid items-start gap-4 lg:grid-cols-[19rem_minmax(0,1fr)]">
      <aside className={panel+' min-w-0 space-y-3 p-3'}>
        <label className="flex items-center gap-2"><Search size={17}/><input className={field} aria-label="Filter files" placeholder="Filter files"
          value={filter} onChange={e=>{search(e.target.value);setLimit(150);}}/></label>
        {project.base && <label className="block"><input type="checkbox" checked={onlyChanges} onChange={e=>filterChanges(e.target.checked)}/> Changed files only</label>}
        <div className="max-h-64 space-y-1 overflow-auto lg:max-h-[60vh]">
          {!visible.length && <p className="p-2 text-slate-500">No matching files.</p>}
          {visible.slice(0,limit).map(f=><button className={'block w-full break-all rounded-md p-2 text-left disabled:opacity-60 '+
            (f.path===detail?.path?'bg-indigo-50 text-indigo-900':'hover:bg-slate-50')} disabled={!f.readable || busy} key={f.path} onClick={()=>void read(f.path)}>
            <span className="block font-mono text-xs">{f.path}</span>
            <span className="text-xs text-slate-500">{f.change} · {f.size} bytes{!f.readable && ' · metadata only'}</span></button>)}
          {visible.length>limit && <button className={button} onClick={()=>setLimit(limit+150)}>More files</button>}
        </div>
      </aside>
      {detail?<div className="min-w-0 space-y-3">
        {sandbox && <SandboxCheck destination={sandbox} key={detail.path} query={query} detail={detail}/>}
        {changes && <Changes version={websites && "site" in target?project.version:undefined} dirty={dirty} key={project.head+detail.path} destination={sandbox} git={git} query={query} detail={detail} name={project.name} target={project.title}/>}
        <Source detail={detail}/>
      </div>:<section className={panel+' space-y-3 p-6'}>
        <FileCode2 size={28} className="text-indigo-700"/><h2 className="text-lg font-semibold">{busy?'Reading source…':'Choose a file to inspect'}</h2>
        <p>Read source, review line-by-line changes and collect evidence for a plan. Opening a new project or revision clears this review.</p>
        <p className="text-slate-600">Only supported text files up to 128 KiB can be opened. Review masking before sharing any content.</p>
      </section>}
    </div>}
    {audits && tab==='Audit' && <ProjectAudit key={JSON.stringify(query)} project={latest} query={query}/>}
    {tab==='Checks' && <Checks project={latest}/>}
    {tab==='Change plan' && <section className={panel+' space-y-4 p-5'}>
      <label className="block font-semibold">What should change?
        <textarea className={field+' mt-2 font-normal'} maxLength={1500} rows={3} value={goal} placeholder="Describe your intended outcome"
          onChange={e=>{setGoal(e.target.value);prepare('');confirm(false);}} disabled={busy}/></label>
      <p>The plan uses the objective, {evidence.length} inspected files and existing checks. The objective stays in this tab.</p>
      <button disabled={busy || !evidence.length || !goal.trim()} className={primary} onClick={()=>void generate()}>Prepare change plan</button>
      {!evidence.length && <p>Open a source file first to include line references.</p>}
      {plan && <>
        <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-4 text-sm">{plan}</pre>
        <div className="flex flex-wrap gap-2">
          <button className={button} onClick={()=>void copy()}>{copied?<Check size={15}/>:<Clipboard size={15}/>} {copied?'Copied':'Copy plan'}</button>
          <button className={button} onClick={download}><Download size={15}/> Download plan</button>
        </div>
      </>}
    </section>}
  </div>;
}

export default function DevPage() {
  const [handoff,link]=useState<string|null>(null);
  const [catalog,setCatalog]=useState<Catalog>();
  const [repos,showRepos]=useState<Repositories>();
  const [page,setPage]=useState(1);
  const [selected,select]=useState<{target:Target;project:Project}>();
  const [busy,lock]=useState(true);
  const [error,warn]=useState('');
  const dirty=useRef(false);
  const epoch=useRef(0);
  const reset=useCallback(async(fromWebsite=false)=>{
    const ticket=++epoch.current;
    select(undefined);setCatalog(undefined);showRepos(undefined);warn('');lock(true);
    try {
      const data=await request<Catalog>();
      if (epoch.current!==ticket) return;
      setCatalog(data);
      link(new URLSearchParams(location.search).get('handoff'));
      const site=fromWebsite && new URLSearchParams(location.search).get('site');
      if (site && data.sites.some(s=>s.id===site)) {
        const project=await request<Project>({action:'review',context:data.context,site});
        if (epoch.current===ticket) select({target:{site},project});
      }
    } catch (e) {if (epoch.current===ticket) warn(e instanceof Error?e.message:'Access unavailable.');}
    finally {if (epoch.current===ticket) lock(false);}
  },[]);
  useEffect(()=>{void reset(true); return ()=>{epoch.current++;};},[reset]);
  useEffect(()=>{
    const check=async()=>{
      if (document.hidden || !catalog) return;
      try {
        if ((await request<Catalog>()).context!==catalog.context) void reset();
      } catch {void reset();}
    };
    window.addEventListener('pageshow',check);
    document.addEventListener('visibilitychange',check);
    return ()=>{window.removeEventListener('pageshow',check);document.removeEventListener('visibilitychange',check);};
  },[reset,catalog]);
  async function load(target?:Target,next=1) {
    if (!catalog) return;
    const ticket=++epoch.current;
    lock(true);warn('');select(undefined);
    try {
      if (target) {
        const project=await request<Project>({...target,action:'review',context:catalog.context});
        if (epoch.current===ticket) select({target,project});
      } else {
        const result=await request<Repositories>({action:'catalog',context:catalog.context,page:next});
        if (epoch.current===ticket) {showRepos(result);setPage(next);}
      }
    } catch (e) {if (epoch.current===ticket) warn(e instanceof Error?e.message:'Unable to open source.');}
    finally {if (epoch.current===ticket) lock(false);}
  }
  return <main className="min-h-full bg-white px-4 py-7 text-sm text-slate-900 sm:px-8">
    <div className="mx-auto max-w-6xl space-y-6">
      <nav className="flex flex-wrap items-center justify-between gap-3 text-slate-600">
        {selected ? <button className="inline-flex items-center gap-2" onClick={()=>{if (canLeave(dirty)) void reset();}}>
          <ArrowLeft size={16}/>All projects</button> : <span>Dev</span>}
        {catalog && <span className="inline-flex items-center gap-2 rounded-full border border-violet-200 bg-violet-50 px-3 py-1 font-medium text-violet-900"><LockKeyhole size={14}/>{catalog.changes?"Supervised changes":"Read-only"}</span>}
      </nav>
      {!selected && <header><h1 className="text-4xl font-semibold tracking-tight">Projects</h1>
        <p className="mt-2 text-base text-slate-600">{catalog ? 'Open a website or repository to review its files, changes and checks.' :
          'Build websites, review code and check changes before release.'}</p></header>}
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-4 text-rose-900">{error} {!catalog && "Check your workspace and project access with an administrator."} <button className="underline" onClick={()=>void reset(true)}>Refresh</button></p>}
      {busy && <p role="status">Loading projects…</p>}
      {catalog && !busy && !selected && <>
        {handoff && <WebsiteHandoff key={catalog.context+handoff} run={handoff} dev/>}
        {catalog.desktop && <DesktopPanel context={catalog.context}/>}
        {catalog.sandbox && <p className="rounded-xl border border-indigo-200 bg-indigo-50 p-3 text-indigo-950">Cloud sandbox · Open a supported project file to review and approve an isolated syntax check.</p>}
        <div className="grid items-start gap-5 md:grid-cols-2">
          <section className={panel+' min-w-0 space-y-4 p-5'}>
            <h2 className="flex items-center gap-2 text-lg font-semibold"><Globe size={19}/> Website Projects</h2>
            {!catalog.sites.length && <p>No eligible builds. Check Website Projects and hosting access.</p>}
            {catalog.sites.map(s=><button key={s.id} onClick={()=>void load({site:s.id})} className={button+' w-full justify-between break-all text-left'}>
              {s.name}<span className="text-xs text-slate-500">{s.stage}</span></button>)}
            <a className="inline-block text-indigo-700 underline" href="/sites">Open Websites</a>
          </section>
          <section className={panel+' min-w-0 space-y-4 p-5'}>
            <h2 className="flex items-center gap-2 text-lg font-semibold"><FolderGit2 size={19}/> GitHub repositories</h2>
            {!catalog.github?<p>Connect GitHub in Settings and check that your category has access to the GitHub Connector.</p>:
              !repos?<button className={primary} onClick={()=>void load()}>List my repositories</button>:<>
                {!repos.repositories.length && <p>No repositories available on this page.</p>}
                {repos.repositories.map(r=><button key={r.id} onClick={()=>void load({repo:r.id,page})} className={button+' w-full justify-between break-all text-left'}>
                  {r.name}<span className="text-xs text-slate-500">{r.branch}</span></button>)}
                <div className="flex items-center gap-2"><button className={button} disabled={page<=1} onClick={()=>void load(undefined,page-1)}>Previous</button>
                  Page {page}<button className={button} disabled={!repos.more || page>=100} onClick={()=>void load(undefined,page+1)}>Next</button></div>
              </>}
          </section>
        </div>
        {catalog.websites && <WebsiteBuilder context={catalog.context} references={catalog.references}/>}
      </>}
      {selected && catalog && <ProjectReview audits={catalog.audits} websites={catalog.websites} dirty={dirty} changes={catalog.changes} git={catalog.git} sandbox={catalog.sandbox} scope={catalog.context} {...selected} open={target=>void load(target)} reset={()=>void reset()}/>}
    </div>
  </main>;
}
