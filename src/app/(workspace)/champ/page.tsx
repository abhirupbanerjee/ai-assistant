'use client';
import {SpecialistSelect} from '@/components/chat/SpecialistPanel';

import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { outputLabels, mermaidReport } from '@/lib/task-runs/champ-visuals';
import { GitFork, ImageIcon, CalendarClock, FileText, Headphones, Plus, RefreshCw } from 'lucide-react';
import type { MyDay, Report } from '@/lib/task-runs/champ';
import type { Definition } from '@/lib/task-runs/definition';
import BackgroundComparison from '@/components/chat/BackgroundComparison';
import { firstInstant, slots } from '@/lib/task-runs/calendar';
import {WebsiteHandoff} from '@/app/champ/WebsiteHandoff';
import { Opportunities, Tenders, UrlPreview, type UrlTest } from '@/app/champ/UrlPreview';
import { bonfirePortal, tciPortal, pastedPages, textCoverage, unwrapMarkdown } from '@/lib/task-runs/champ-urls';
import { draft } from '@/app/champ/draft';

const panel='rounded-2xl border border-slate-200 bg-white p-5';
const field='mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2 font-normal text-slate-900';
const button='rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50';
const primary='inline-flex items-center gap-2 rounded-lg bg-teal-800 px-4 py-2 font-semibold text-white hover:bg-teal-900 disabled:opacity-50';
const date=(value:string,zone?:string)=>new Date(value).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short',timeZone:zone});
const outputs:Record<string,string>=outputLabels;
const MermaidDiagram=dynamic(()=>import('@/components/markdown/MermaidDiagram'),{ssr:false});
type Item=MyDay['responsibilities'][number];
type Activity=MyDay['activity'][number];
type Form=ReturnType<typeof draft> & {specialist?:import('@/lib/agent-registry/catalogue').Selection;render?:boolean;context:string;forget:boolean;threadId:string;ask:boolean;quietStart:string;quietEnd:string;flex:number;binding:string;
  ceiling:string;requestId:string;id?:string;generation?:number};
type Preview={plan:Definition;next:string|null};
async function request<T>(body?:object,query=''):Promise<T> {
  const res=await fetch('/api/champ'+query,{cache:'no-store',...(body?{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  }:{})});
  const result=await res.json();
  if (!res.ok) throw Error(result.error || 'Champ unavailable.');
  return result;
}

function Editor({day,initial,onClose,onSaved}:{day:MyDay;initial:Form;onClose:()=>void;onSaved:()=>void}) {
  const [form,set]=useState(initial);
  const [sourceRequest,rememberRequest]=useState<{text:string;thread:string}>();
  const [preview,review]=useState<Preview>();
  const [busy,lock]=useState(false);
  const [error,warn]=useState('');
  const [tests,setTests]=useState<Record<string,UrlTest>>({});
  const [testErrors,setTestErrors]=useState<Record<string,string>>({});
  const [testing,setTesting]=useState('');
  const change=(patch:Partial<Form>)=>{setTests({});setTestErrors({});set({...form,...patch}); review(undefined); warn('');};
  const {urls,errors,notes,fragment}=pastedPages(form.urls);
  const invalid=!!errors.length || !urls.length;
  const hasPortal=urls.some(bonfirePortal);
  const hasTci=urls.includes(tciPortal);
  const canRender=urls.some(url=>!bonfirePortal(url) && url!==tciPortal);
  const research=form.mode==='research';
  const recurring=['weekly','daily','weekdays'].includes(form.cadence);
  const limit=research && canRender && form.depth ? form.pages : urls.length;
  const cost=limit*day.rate*3;
  const render=research && canRender && !!form.render;
  async function testUrl(url:string) {
    lock(true);setTesting(url);warn('');
    setTestErrors(current=>({...current,[url]:''}));
    setTests(current=>Object.fromEntries(Object.entries(current).filter(([key])=>key!==url)));
    try {
      const result=await request<UrlTest>({action:'testUrl',url,threadId:form.threadId,context:day.context,
        rate:day.rate,term:form.term,mode:form.mode,render});
      setTests(current=>({...current,[url]:result}));
    } catch(e) { setTestErrors(current=>({...current,[url]:e instanceof Error?e.message:'URL test unavailable.'})); }
    finally {lock(false);setTesting('');}
  }
  async function submit(action:'save'|'preview'|'draft') {
    lock(true); warn('');
    try {
      if (action==='draft') {
        const {content}=await request<{content:string}>({action,threadId:form.threadId});
        rememberRequest({text:content,thread:form.threadId});
        change({...draft(content,Intl.DateTimeFormat().resolvedOptions().timeZone),render:false});
      } else {
        const source=day.bindings.find(b=>b.id===form.binding);
        const body={...form,depth:canRender?form.depth:0,render,action,rate:preview?.plan.rate ?? day.rate,urls,ceiling:form.ceiling===''?cost:Number(form.ceiling),
          bindingRevision:preview?.plan.champ?.bindingRevision ?? source?.revision,connectionGeneration:preview?.plan.champ?.connectionGeneration ?? source?.generation};
        if (action==='preview') review(await request<Preview>(body));
        else { await request(body); onSaved(); }
      }
    } catch (e) { warn(e instanceof Error?e.message:'Check the brief.'); }
    finally { lock(false); }
  }
  return <section className={panel}>
    <div className="mb-4 flex items-center justify-between"><h2 className="text-xl font-semibold">{form.id?'Edit responsibility':'New responsibility'}</h2>
      <button className={button} disabled={busy} onClick={onClose}>Close</button></div>
    <fieldset disabled={busy} className="grid gap-4 font-medium sm:grid-cols-2">
      <label>Conversation<select className={field} disabled={!!form.id} value={form.threadId} onChange={e=>change({threadId:e.target.value,specialist:undefined})}>
        {!day.threads.some(t=>t.id===form.threadId) && <option value={form.threadId}>Original conversation</option>}
        {day.threads.map(t=><option key={t.id} value={t.id}>{t.title}</option>)}</select></label>
      <button className={button+' self-end'} onClick={()=>void submit('draft')}>Use last chat request</button>
      {sourceRequest?.thread===form.threadId && sourceRequest && <details className="sm:col-span-2">
        <summary>Original chat request {sourceRequest.text.length>300 && '· Objective limited to 300 characters. Check the full rule before saving.'}</summary>
        <p className="whitespace-pre-wrap break-words">{sourceRequest.text}</p>
        <a href={'/chat?thread='+encodeURIComponent(form.threadId)}>Open conversation</a>
      </details>}
      <label className="sm:col-span-2">Objective<textarea className={field} value={form.objective} maxLength={300}
        placeholder="Review new public announcements and prepare a daily brief" onChange={e=>change({objective:e.target.value})}/></label>
      <button type="button" className={button} disabled={!form.objective.trim()} onClick={()=>{
        const proposed=draft(form.objective,form.zone);
        change({...proposed,urls:proposed.urls||form.urls,pages:proposed.urls?proposed.pages:form.pages,render:false});
      }}>Suggest settings from objective</button>
      <button type="button" className={button} disabled={invalid} onClick={async()=>{for(const url of urls)await testUrl(url)}}>Test all listed pages</button>
      <div className="sm:col-span-2">
        <label>Public HTTPS pages<textarea rows={3} maxLength={12500} className={field} value={form.urls}
          aria-invalid={!!errors.length} aria-describedby="champ-url-hint"
          placeholder="Paste one or more links" onChange={e=>change({urls:e.target.value})}/></label>
        <p id="champ-url-hint" className="text-sm font-normal text-slate-600">Paste links or Markdown. Supports tab, page, category and lang. Each test uses one browser start ({day.rate}¢) and creates no schedule.</p>
        {notes.length>0 && <p className="text-sm text-teal-800">{notes.join(' ')}</p>}
        {errors.length>0 && <div role="alert" className="text-sm text-rose-800">{errors.slice(0,10).map(error=><p key={error}>{error}</p>)}</div>}
        {fragment && <button type="button" className={button} onClick={()=>change({urls:unwrapMarkdown(form.urls).replace(/#[^\s"'<>]*/g,'')})}>Remove fragments and check base pages</button>}
        {research && hasTci && <p className="mt-2 text-sm text-teal-800">CHAMP compares TCI notices by tender reference, including closing dates and links. Leave the phrase blank for all listed tenders.</p>}
        {research && hasPortal && <p className="mt-2 text-sm text-teal-800">Bonfire uses the public Open Opportunities feed. The phrase filters titles and reference numbers.</p>}
        {research && canRender && <label className="mt-2 block text-sm"><input type="checkbox" checked={render}
          onChange={e=>change({render:e.target.checked,depth:0})}/> Render JavaScript in an isolated browser · listed pages only</label>}
        {urls.slice(0,10).map(url=><div className="mt-2 break-all rounded-lg border p-3" key={url}>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="min-w-0 flex-1">{url}</span>
            <button className={button} type="button" onClick={()=>void testUrl(url)}>{testing===url?'Testing…':'Test URL'}</button>
          </div>
          {testErrors[url] && <p role="alert" className="mt-2 text-sm text-rose-800">{testErrors[url]}</p>}
          {tests[url] && <UrlPreview test={tests[url]}/>}
        </div>)}
      </div>
      <label>Check<select className={field} value={form.mode} onChange={e=>change({mode:e.target.value})}>
        <option value="research">Search public page text</option><option value="health">Website health · readable HTML</option></select></label>
      <label>Private output<select className={field} value={form.output} onChange={e=>change({output:e.target.value})}>
        {Object.entries(outputs).map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>
      {research && <>
        <label>Exact phrase (optional)<input className={field} value={form.term} maxLength={80} onChange={e=>change({term:e.target.value})}/></label>
        <label>Follow links<select disabled={render || !canRender} className={field} value={canRender?form.depth:0} onChange={e=>change({depth:Number(e.target.value)})}>
          <option value={0}>Listed pages only</option><option value={1}>Same site · one level</option><option value={2}>Same site · two levels</option></select></label>
        {canRender && <p className="text-sm font-normal text-slate-600 sm:col-span-2">On general pages, leave the phrase blank to compare all visible text. Enter a phrase to compare every matching line. The preview shows up to 400 characters.</p>}
        {canRender && form.depth>0 && <label>Total page limit<input type="number" min={urls.length} max={10} className={field} value={form.pages} onChange={e=>change({pages:Number(e.target.value)})}/></label>}
      </>}
      <label>Frequency<select className={field} value={form.cadence} onChange={e=>change({cadence:e.target.value})}>
        <option value="once">Once</option><option value="weekdays">Weekdays</option><option value="daily">Daily</option>
        <option value="weekly">Weekly</option><option value="event">After a connector sync</option></select></label>
      {form.cadence==='event'?<label>Approved sync<select className={field} value={form.binding} onChange={e=>change({binding:e.target.value})}>
        <option value="">Choose a connected source</option>
        {day.bindings.map(b=><option key={b.id} value={b.id}>{b.provider} · {b.id}</option>)}</select></label>:
        <label>First check<input type="datetime-local" className={field} value={form.start} onChange={e=>change({start:e.target.value})}/></label>}
      <label>Time zone<input className={field} value={form.zone} onChange={e=>change({zone:e.target.value})}/></label>
      {recurring && <label>Allowed delay after a complete check (minutes)<input type="number" min={0} max={120} className={field} value={form.flex}
        onChange={e=>change({flex:Number(e.target.value)})}/></label>}
      <label>Quiet from<input className={field} type="time" value={form.quietStart} onChange={e=>change({quietStart:e.target.value})}/></label>
      <label>Quiet until<input className={field} type="time" value={form.quietEnd} onChange={e=>change({quietEnd:e.target.value})}/></label>
      <SpecialistSelect surface="champ" thread={form.threadId} selected={form.specialist} text={form.objective} onChange={specialist=>change({specialist})}/>
      <label>Page check ceiling per run (cents)<input type="number" min={0} className={field} placeholder={String(cost)} value={form.ceiling}
        onChange={e=>change({ceiling:e.target.value})}/></label>
      <label className="self-center"><input type="checkbox" checked={form.ask} onChange={e=>change({ask:e.target.checked})}/> Ask before retrying a login or redirect</label>
      <p className="sm:col-span-2 text-slate-600">Use Test URL before scheduling. Public sites are allowed by default unless blocked by CHAMP policy. A successful read confirms reachability only. Metric data comes from the approved project snapshot.</p>
      <p className="font-normal text-slate-600 sm:col-span-2">The objective labels the brief. Only these settings control the checks. Champ reads public content without signing in or following redirects. Check the preview for the content you expect. Unreadable pages are marked missing. Quiet hours delay report alerts only.</p>
      {form.id && <label className="sm:col-span-2"><input type="checkbox" checked={form.forget} onChange={e=>change({forget:e.target.checked})}/> Forget prior guidance and delete all past reports and activity for this responsibility</label>}
      {preview && <div className="space-y-2 rounded-xl bg-teal-50 p-4 sm:col-span-2">
        <h3 className="font-bold">Review before saving</h3>
        <p>{preview.next?date(preview.next,form.zone)+' · '+form.zone:'Next successful sync for the selected binding'} · {form.cadence} · {outputs[form.output]}</p>
        <p>{limit} pages maximum · up to {preview.plan.maxCents}¢ including retries · private for 24 hours</p>
        <p>{research?(render?'Isolated JavaScript rendering':'Public page research'):'Static HTML health check'}{research && hasPortal?' · Bonfire public feed':''}{research && hasTci?' · TCI tender list':''}</p>
        {preview.plan.term && <p>Exact phrase · {preview.plan.term}</p>}
        {preview.plan.urls.map(url=><div key={url} className="break-all font-normal">{url}</div>)}
        {form.id && <p className="text-amber-900">Replacing this brief cancels current work and activates the new schedule. {form.forget?'Previous reports and guidance will be deleted.':'Previous runs keep their original settings until expiry.'}</p>}
      </div>}
      {error && <p role="alert" className="text-red-800 sm:col-span-2">{error}</p>}
      <div><button className={primary} disabled={!form.objective.trim() || invalid} onClick={()=>void submit(preview?'save':'preview')}>
        {preview?(form.id?'Replace and activate':'Save responsibility'):'Preview brief'}</button></div>
    </fieldset>
  </section>;
}

function Delivery({report}:{report:Report}) {
  const [handoff,setHandoff]=useState('');
  const url='/api/champ?report='+report.id+'&format=';
  const output=report.brief.output;
  function offer(kind:string) {
    setHandoff('Dev website '+kind+' request\nPrepare a proposal for owner review. Do not publish or change any files.\n'+
      'Reference pages\n'+report.sources.filter(s=>s.evidence.depth===0).map(s=>s.evidence.url).join('\n')+
      '\nRequested changes\n');
  }
  return <article className={panel+' space-y-4'}>
    <h2 className="text-lg font-bold">{report.brief.objective}</h2>
    <p>{report.change} · {report.coverage} coverage · expires {date(report.expires)}</p>
    {report.analysis&&<section className="rounded-lg bg-teal-50 p-3"><h3 className="font-semibold">Change analysis · {report.analysis.state}</h3>
      <p className="whitespace-pre-wrap break-words">{report.analysis.result||'Reopen the report to check the result.'}</p></section>}
    {report.sources.map(({evidence:{metric:m}},i)=>m&&<div key={i} className="rounded-lg border bg-slate-50 p-3">
      <strong>Approved project metric · {m.alias} v{m.version}</strong>
      <p>Sector · {m.period} · {m.value} {m.unit}</p>
      <p>{m.breach?'Threshold breached':'Within threshold'} · Alert when {m.operator} {m.threshold} {m.unit}</p>
    </div>)}
    <div className="flex flex-wrap gap-2">
      <a className={primary} href={url+'pdf'}>Two-page PDF</a>
      {['xlsx','slides'].includes(output) && <a className={button} href={url+output}>{outputs[output]}</a>}
      {output==='mermaid' && <a className={button} href={url+output}>Download Mermaid source (.mmd)</a>}
      {output==='infographic' && <a className={button} href={url+output}>Download infographic (.png)</a>}
      {report.audioState==='ready' && <a className={button} href={url+'podcast'}>Download podcast</a>}
      {report.audioState==='failed' && <p>Audio unavailable. The written brief is ready.</p>}
      {report.audioState==='pending' && <p>Preparing audio…</p>}
    </div>
    {output==='mermaid' && <MermaidDiagram code={mermaidReport(report)} title="Sources by change" preserveDirection/>}
    {output==='infographic' && <img src={url+output} className="w-full rounded-lg border" alt="Source changes and coverage. Findings are listed below."/>}
    {report.audioState==='ready' && <audio className="w-full" aria-label="Podcast" controls preload="none" src={url+'podcast'}/>}
    {report.sources.map(({at,evidence:e},i)=><div key={e.url} className="space-y-1 border-t pt-3">
      <a className="break-all font-semibold text-teal-800 underline" href={e.url} rel="noreferrer" target="_blank">[{i+1}] {e.url}</a>
      <p className="text-xs text-slate-500">{date(at)} · {e.comparison} · {e.depth?'Linked page · depth '+e.depth:'Approved page'}</p>
      {!!e.missingFragments && <p className="font-medium text-amber-900">{e.missingFragments} unresolved in-page link(s) in static HTML. Check navigation in Dev.</p>}
      <h3 className="font-semibold">{e.title || e.heading}</h3>
      {e.textComparison && <p className="text-sm text-slate-600">{textCoverage(e.textComparison)}{e.excerpt?' · Preview below':''}</p>}
      {e.tenders?<><p>{e.excerpt}</p><Tenders items={e.tenders}/></>:e.opportunities?<><p>{e.heading}</p><Opportunities items={e.opportunities}/></>:
        <p>{e.status==='missing'?'Missing coverage ('+e.reason+')':e.excerpt || 'No matching phrase.'}</p>}
    </div>)}
    <div className="flex flex-wrap gap-2"><button className={button} onClick={()=>offer('creation')}>Draft Dev website request</button>
      <button className={button} onClick={()=>offer('maintenance')}>Draft maintenance request</button></div>
    {handoff && <div className="space-y-2"><label>Dev request · review and copy<textarea className={field} rows={7} value={handoff} onChange={e=>setHandoff(e.target.value)}/></label>
      <button className={button} onClick={()=>void navigator.clipboard.writeText(handoff)}>Copy draft</button></div>}
  </article>;
}

function canInspect(a:Activity) {
  return a.state!=='completed' || !!a.coverage;
}

export default function ChampPage() {
  const [day,update]=useState<MyDay>();
  const [editor,edit]=useState<Form>();
  const [selected,select]=useState<Activity>();
  const [report,show]=useState<Report>();
  const [error,warn]=useState('');
  const initialReport=useRef(true);
  const epoch=useRef(0);
  const refresh=useCallback(async()=>{
    const version=++epoch.current;
    try {
      const data=await request<MyDay>();
      if (version!==epoch.current) return;
      update(data);
      if (initialReport.current) {
        initialReport.current=false;
        const id=new URLSearchParams(location.search).get('report');
        if (id && data.enabled) select(data.activity.find(a=>a.id===id && canInspect(a)));
      }
      edit(current=>current?.context===data.context?current:undefined);
      if (selected) {
        const activity=data.activity.find(r=>r.id===selected.id);
        if (!data.enabled || !activity || !canInspect(activity)) { show(undefined);select(undefined); }
        else if (activity.coverage) {
          const result=await request<Report>(undefined,'?report='+activity.id);
          if (version===epoch.current) show(result);
        } else show(undefined);
      }
    } catch (e) {
      if (version!==epoch.current) return;
      show(undefined); warn(e instanceof Error?e.message:'Unable to load My Day.');
      if (!selected) { update(undefined);edit(undefined); }
    }
  },[selected]);
  useEffect(()=>{
    void refresh();
    const poll=()=>{if (!document.hidden) void refresh();};
    const timer=setInterval(poll,15000);
    window.addEventListener('tasks-updated',poll);
    document.addEventListener('visibilitychange',poll);
    return ()=>{
      epoch.current++;clearInterval(timer);
      window.removeEventListener('tasks-updated',poll);
      document.removeEventListener('visibilitychange',poll);
    };
  },[refresh]);

  function open(r?:Item) {
    if (!day) return;
    const thread=new URLSearchParams(location.search).get('thread');
    const zone=r?.zone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const plan=r?.definition;
    let start=r?.local_start;
    if (r && start && firstInstant(start,zone)<=Date.now()) {
      const next=slots(start,zone,r.cadence==='event'||r.cadence==='once'?'daily':r.cadence,Date.now()).next;
      if (next) {
        const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,month:'2-digit',day:'2-digit',year:'numeric'}).formatToParts(next);
        const p=Object.fromEntries(parts.map(part=>[part.type,part.value]));
        start=p.year+'-'+p.month+'-'+p.day+start.slice(10);
      }
    }
    const follow=new URLSearchParams(location.search).get('reviewFollowUp')==='1';
    const initial={...draft(follow?'Weekly health check of a public website':'',zone),context:day.context,threadId:day.threads.find(t=>t.id===thread)?.id || day.threads[0]?.id || '',
      forget:false,ask:false,quietStart:'',quietEnd:'',flex:0,binding:'',ceiling:'',requestId:crypto.randomUUID()};
    edit(r && plan?.champ ? {...initial,...plan.champ,threadId:r.thread_id,id:r.id,generation:r.generation,
      term:plan.term,urls:plan.urls.join('\n'),cadence:r.cadence,ceiling:String(plan.maxCents),
      start:start || initial.start} : initial);
    select(undefined);show(undefined);warn('');
    window.scrollTo(0,0);
  }
  async function manage(r:Item,action:string) {
    if (!window.confirm(action==='delete'?'Delete the responsibility, guidance, activity and reports?':'Suspend this responsibility and cancel current work?')) return;
    try {
      await request({action,context:day?.context,id:r.id,generation:r.generation,threadId:r.thread_id});
      edit(undefined); show(undefined); select(undefined); warn(''); await refresh();
    } catch (e) { warn(e instanceof Error?e.message:'Refresh My Day.'); }
  }
  const approvals=day?.activity.filter(r=>r.state==='waiting_for_user') ?? [];
  const inspect=(a:Activity)=>{edit(undefined);show(undefined);select(a);warn('');window.scrollTo(0,0);};
  return <main className="min-h-full bg-white text-sm text-slate-800">
    <div className="mx-auto max-w-6xl space-y-6 px-5 py-8">
      <div className="flex items-center justify-between text-slate-600"><span>Champ</span>
        <button onClick={()=>{warn('');void refresh();}} className="inline-flex items-center gap-2"><RefreshCw size={15}/> Refresh</button></div>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-4xl font-semibold tracking-tight">My Day</h1><p className="mt-2 text-base text-slate-600">Review what changed and manage upcoming checks.</p></div>
        {!editor && day?.enabled && day.threads.length>0 && <button className={primary} onClick={()=>open()}><Plus size={17}/> New responsibility</button>}
      </header>
      {error && <p className="rounded-xl bg-rose-50 p-4 text-rose-900" role="alert">{error}</p>}
      {!day && !error && <p role="status">Loading your responsibilities…</p>}
      {day && <>
        {!day.enabled?<section className="rounded-xl bg-teal-50 p-4 text-teal-950">
          <h2 className="font-semibold">Champ is disabled in this workspace</h2>
          <p className="mt-1">Past activity is listed below. To run checks or open reports, ask your administrator to review Cloud browsing, background tasks and scheduling.</p>
        </section>:
          !day.threads.length?<p>Start a private conversation in this organization to create a responsibility.</p>:
          !day.online && <p className="rounded-xl bg-amber-50 p-3">The background worker is offline. Checks will wait for it to reconnect.</p>}
        {editor && editor.context===day.context && day.enabled && <Editor key={editor.requestId} initial={editor} day={day} onClose={()=>edit(undefined)} onSaved={()=>{edit(undefined);void refresh();}}/>}
        {day.enabled && selected && <div className="space-y-3"><button className={button} onClick={()=>{show(undefined);select(undefined);}}>Close details</button>
          {((day.handoffs && report?.brief.mode==='health') || selected.handoff) &&
            <WebsiteHandoff key={'link-'+selected.id} run={selected.id} linked={!!selected.handoff}/>}
          {report?<Delivery key={report.id} report={report}/>:selected.coverage?<p role="status">{error?'Report unavailable.':'Loading report…'}</p>:<BackgroundComparison key={selected.id} threadId={selected.thread_id} runId={selected.id}
            allowStart={day.enabled} onStarted={()=>void refresh()}/>}</div>}
        {day.enabled && approvals.length>0 && <section className={panel}><h2 className="mb-2 text-lg font-semibold">Needs your attention</h2>
          {approvals.map(a=><button className={button} key={a.id} onClick={()=>inspect(a)}>Review {a.reason} · {a.objective}</button>)}</section>}
        <div className="grid items-start gap-5 md:grid-cols-2">
          <section className={panel+' min-w-0 space-y-4'}>
            <h2 className="flex items-center gap-2 text-lg font-semibold"><CalendarClock size={20}/> Responsibilities</h2>
            {!day.responsibilities.length && <p>Set up a one-time check, weekday brief or website monitor.</p>}
            {day.responsibilities.map(r=><article key={r.id} className="space-y-2 break-words border-t pt-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-teal-800">{r.state} · {r.cadence}</p>
              <h3 className="text-base font-semibold">{r.definition.champ?.objective}</h3>
              {r.next_at && <p>Next {date(r.next_at,r.zone)} · {r.zone}</p>}
              <p>{outputs[r.definition.champ!.output]} · up to {r.definition.maxCents}¢ per run</p>
              <details><summary className="cursor-pointer text-teal-800">Sources and settings</summary>
                {r.definition.urls.map(u=><p className="break-all" key={u}>{u}</p>)}
                <p>{r.definition.champ?.ask?'Ask before retry':'Mark inaccessible pages missing'} · {r.zone}</p>
                {r.definition.champ?.quietStart && <p>Quiet {r.definition.champ.quietStart} to {r.definition.champ.quietEnd}</p>}
                {!!r.definition.champ?.flex && <p>Follow-up window {r.definition.champ.flex} minutes</p>}
                {r.definition.champ?.render && <p>JavaScript rendering enabled</p>}
                <p>{r.definition.term || r.definition.champ?.mode} · {r.definition.champ?.pages} pages · depth {r.definition.champ?.depth}</p>
                {r.definition.champ?.binding && <p>Sync {r.definition.champ.binding}</p>}
                {r.last_success && <p>Last complete check {date(r.last_success)}</p>}
              </details>
              <div className="flex flex-wrap gap-2">
                {day.enabled && <button className={button} onClick={()=>open(r)}>{r.state==='active'?'Edit':'Edit and resume'}</button>}
                {r.state==='active' && <button className={button} onClick={()=>void manage(r,'suspend')}>Suspend</button>}
                <details><summary className="cursor-pointer px-2 py-2 text-slate-600">More actions</summary>
                  <button className="px-2 py-2 text-rose-800" onClick={()=>void manage(r,'delete')}>Delete</button>
                </details>
              </div>
            </article>)}
          </section>
          <section className={panel+' min-w-0 space-y-4 order-first'}>
            <h2 className="text-lg font-semibold">Latest reports and activity</h2>
            <p className="text-slate-600">Private outputs are available for 24 hours. Unchanged checks stay here without another alert.</p>
            {!day.activity.length && <p>No reports yet.</p>}
            {day.activity.map(a=><button key={a.id} disabled={!day.enabled || !canInspect(a)}
              className="flex w-full gap-3 border-t pt-4 text-left enabled:hover:text-teal-800 disabled:cursor-default disabled:text-slate-600" onClick={()=>inspect(a)}>
              {a.output==='podcast'?<Headphones size={20}/>:a.output==='mermaid'?<GitFork size={20}/>:a.output==='infographic'?<ImageIcon size={20}/>:<FileText size={20}/>}
              <span className="min-w-0 break-words"><strong>{a.objective}</strong><br/>{date(a.created_at)} · {a.cents}¢<br/>
                {a.handoff && 'Dev · '+a.handoff+' · '}{!canInspect(a)?'Report expired':!day.enabled?'Unavailable under current policy':a.change || a.state}{a.audio_state && ' · Audio '+a.audio_state}</span>
            </button>)}
          </section>
        </div>
      </>}
    </div>
  </main>;
}
