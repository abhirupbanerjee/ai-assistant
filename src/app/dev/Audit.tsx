'use client';

import {useState} from 'react';
import {supported} from '@/lib/dev/audit-files';
import type {auditReport} from '@/lib/dev/audit-checks';
import type {PerformanceReport} from '@/lib/dev/performance';
import type {Pin,Project,Target} from '@/lib/dev/review';

const button='rounded-lg border border-slate-300 px-3 py-2 font-medium hover:bg-slate-100 disabled:opacity-50';
const panel='min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4';
const styles={
  observed:'text-rose-800 bg-rose-50',review:'text-amber-800 bg-amber-50',
  untested:'text-slate-700 bg-slate-100',clear:'text-emerald-800 bg-emerald-50',
};
const date=(value:string)=>new Date(value).toLocaleString();
type Report=ReturnType<typeof auditReport>;

export default function ProjectAudit({project,query}:{project:Project;query:Target & Pin & {context:string}}) {
  const priority=(path:string)=>/(^|\/)(index\.html?|package\.json|tsconfig\.json|requirements\.txt|Dockerfile)$/i.test(path)?0:1;
  const files=project.files.filter(f=>f.readable && supported(f.path) && f.change!=='deleted')
    .sort((a,b)=>priority(a.path)-priority(b.path));
  const [paths,select]=useState(()=>files.slice(0,6).map(f=>f.path));
  const [filter,search]=useState('');
  const [report,show]=useState<Report>();
  const [metrics,measure]=useState<PerformanceReport>();
  const [busy,setBusy]=useState(false);
  const [error,warn]=useState('');
  async function run(action:'audit'|'metrics') {
    setBusy(true);warn('');
    try {
      const response=await fetch('/api/dev/audit',{method:'POST',cache:'no-store',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({...query,action,...(action==='audit'?{paths}:{})})});
      const data=await response.json();
      if (!response.ok) throw Error(data.error || 'Reopen the project to retry.');
      if (action==='audit') show(data);
      else measure(data);
    } catch (e) {
      show(undefined);measure(undefined);warn(e instanceof Error?e.message:'Audit unavailable.');
    } finally {setBusy(false);}
  }
  function download() {
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([JSON.stringify({project:project.name,report,metrics},null,2)],{type:'application/json'}));
    link.download='dev-audit.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  }

  return <div className="space-y-4" aria-busy={busy}>
    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Source audit</h3>
        {(report || metrics) && <button className={button} onClick={download}>Download report</button>}
      </div>
      <p>Choose up to six files for static checks. Dev compares pinned versions when available. Runtime behavior, advisory databases and visual accessibility remain untested.</p>
      <div className="flex flex-wrap items-center gap-3">
        <input className="min-w-0 rounded-lg border p-2" placeholder="Filter eligible files" aria-label="Filter eligible files" value={filter} onChange={e=>search(e.target.value)}/>
        <span>{paths.length} selected · {files.length} eligible</span>
        <button disabled={busy} className="underline" onClick={()=>{select([]);show(undefined);}}>Clear selection</button>
      </div>
      <div className="max-h-44 overflow-auto rounded-lg bg-slate-50 p-2">
        {files.filter(f=>f.path.toLowerCase().includes(filter.toLowerCase())).map(({path})=>
          <label key={path} className="flex items-center gap-2 break-all p-1 font-mono text-xs">
            <input type="checkbox" disabled={busy || (paths.length>=6 && !paths.includes(path))} checked={paths.includes(path)}
              onChange={e=>{select(e.target.checked?[...paths,path]:paths.filter(p=>p!==path));show(undefined);}}/>{path}
          </label>)}
      </div>
      <div className="flex flex-wrap gap-2">
        <button className="rounded-lg bg-indigo-700 px-4 py-2 font-medium text-white disabled:opacity-50" disabled={busy || !paths.length} onClick={()=>void run('audit')}>Run source audit</button>
        {'site' in query && <button className={button} disabled={busy} onClick={()=>void run('metrics')}>Read live site metrics</button>}
      </div>
      {'site' in query && <p className="text-xs text-slate-600">Read authorized Grafana data and existing k6 and PageSpeed results. No new load test will start.</p>}
      {busy && <p role="status">Checking access and gathering evidence…</p>}
      {error && <p role="alert" className="text-rose-800">{error}</p>}
    </section>

    {metrics && <section className={panel}>
      <h3 className="font-semibold">Live site history</h3>
      <p className="break-all text-xs">{metrics.origin} · Live revision {metrics.live}. Historical measurements may cover earlier releases.</p>
      {metrics.measurements.map((m,i)=><div key={i} className="border-t pt-2">
        <h4 className="font-medium">{m.label}</h4>
        <p>{m.current} {m.unit} · {date(m.at)}</p>
        <p className="text-xs text-slate-600">{m.baseline!==undefined && m.previousAt?
          'Baseline '+m.baseline+' '+m.unit+' · '+date(m.previousAt)+' · Change '+(m.current>m.baseline?'+':'')+Number((m.current-m.baseline).toPrecision(5))+' '+m.unit:
          'No comparable baseline'}</p>
      </div>)}
      {metrics.unavailable.map(s=><p key={s} className="text-slate-600">{s}</p>)}
    </section>}
    {report && <section className={panel}>
      <h3 className="font-semibold">Audit findings · {report.files.length} of {report.total} listed files selected</h3>
      <p className="break-all text-xs text-slate-600">{date(report.at)} · {report.head} {report.base && 'vs '+report.base}</p>
      {(['observed','review','untested','clear'] as const).map(status=>{
        const group=report.checks.filter(c=>c.status===status);
        return <details key={status} open={status!=='clear' && !!group.length}>
          <summary className={'cursor-pointer rounded-md p-2 font-medium capitalize '+styles[status]}>{status} · {group.length}</summary>
          {group.map((c,i)=><div key={i} className="space-y-1 border-b p-3">
            <h4 className="font-medium">{c.category} · {c.name} {c.comparison && <span className="text-xs uppercase text-indigo-700">{c.comparison}</span>}</h4>
            {c.path && <p className="break-all font-mono text-xs text-slate-600">{c.path}{c.line && ' · L'+c.line}</p>}
            <p>{c.message}</p>
          </div>)}
        </details>;
      })}
    </section>}
  </div>;
}
