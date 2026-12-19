'use client';
import {useMemo,useState} from 'react';
import {compare,type Detail,type Finding,type Project} from '@/lib/dev/review';
import {checkSummary} from '@/lib/site-hosting/checks';
import {CheckDetails} from './RecordedCheck';
import {button,panel} from './shared';
const heading='text-xs font-semibold uppercase tracking-widest text-slate-500';
export function Checks({project}:{project:Project}) {
  const {items,partial}=project.checks;
  return <section className={panel+' space-y-3 p-4'}>
    <h3 className="font-semibold">Recorded checks</h3>
    <p className="break-all text-xs text-slate-500">Results for {project.head}. {checkSummary(project.checks)}</p>
    {items.map((check,i)=><CheckDetails key={project.head+i} check={check}/>)}
    {partial && <p>Showing the first 50 checks.</p>}
    {!!project.documents?.length&&<h4 className="font-semibold">Linked project file reviews</h4>}
    {project.documents?.map(({name,revision,report},i)=><details key={report.digest+i}>
      <summary>{name} v{revision} · {report.results.filter(r=>r.status==='passed').length} of {report.results.length} passed</summary>
      <code className="break-all">{report.digest}</code>
      {report.results.map((r,j)=><p key={j}>{r.name} · {r.status} · {r.detail}</p>)}
    </details>)}
  </section>;
}

export function Source({detail}:{detail:Detail}) {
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
