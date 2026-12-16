import {useState} from 'react';
import {blockers,labels,submissionErrors,type Opened} from '@/lib/dev/reviews/model';
import {pack} from '@/lib/dev/reviews/export';
import {button,call,Field,field,panel,primary,row,type Props} from './shared';

export default function Decisions({v,act,catalog,editing}:Props){
  const [reason,set]=useState(''),[reviewer,assign]=useState(''),[risk,delegate]=useState('');
  const [error,warn]=useState(''),[reports,show]=useState<Opened['reports']>([]),[ref,pick]=useState('');
  const c=v.body,owner=v.actor===v.owner,issues=submissionErrors(c);
  async function download(format:Parameters<typeof pack>[1]){
    warn('');
    try{
      const fresh=await call<Opened>(catalog,'export',{id:v.id,version:v.version});
      const content=pack(fresh,format);
      const el=document.createElement('a');
      el.href=URL.createObjectURL(new Blob([content],{type:format==='json'?'application/json':format==='csv'?'text/csv':'text/html'}));
      el.download='review-'+v.id+'-v'+c.revision+'-'+format+'.'+(format==='client'?'html':format);
      el.click();setTimeout(()=>URL.revokeObjectURL(el.href),2000);
    }catch(e){warn(e instanceof Error?e.message:'Could not export.');}
  }
  return <section className={panel}>
    <h3 className="text-lg font-semibold">Review decisions</h3>
    {v.assignmentsUnknown?<p>Owner #{v.owner} · Historical assignments unavailable</p>:<p>Owner #{v.owner} · {v.reviewer?'Reviewer #'+v.reviewer:'Independent reviewer unassigned'} · {v.risk?'Risk owner #'+v.risk:'Risk owner unassigned'}</p>}
    {editing && catalog.organization && c.source && 'site' in c.source.target?
      <div>Private Site reviews are owner-only. Use a separate design review for collaborators.
        {(v.reviewer || v.risk) && <button className={button} onClick={()=>{if(confirm('Remove both assignments from this private Site review?'))void act('assign');}}>Remove assignments</button>}
      </div>:editing && catalog.organization && <details className="space-y-3">
      <summary className="cursor-pointer font-semibold">Manage assignments</summary>
      <p>Replace both assignments. Blank removes a role. Members can see all project versions and export them, subject to source access.</p>
      <Field type="email" name="Independent reviewer email" value={reviewer} set={assign}/>
      <Field type="email" name="Risk owner email" value={risk} set={delegate}/>
      <button className={button} onClick={()=>{if(confirm('Replace both assignments and grant access to project history?'))void act('assign',{reviewer,risk});}}>Update assignments</button>
    </details>}
    {editing && <>{issues.map(i=><p key={i} className="text-amber-800">{i}</p>)}
      <button className={primary} disabled={!!issues.length || !v.live} onClick={()=>void act('submit')}>Submit for review</button></>}
    {!v.history && !editing && <Field name="Decision or revision rationale" value={reason} set={set} large/>}
    {c.draft.tracks.map(track=>{
      const decision=c.decisions[track],issues=blockers(c,track);
      return <div className="space-y-2 border-t pt-3" key={track}>
        <h4 className="font-semibold">{labels[track]} · {decision?.outcome||'Pending'}</h4>
        {decision && <p>#{decision.by} · {new Date(decision.at).toLocaleString()} · {decision.reason}</p>}
        {issues.map((i,n)=><p className="text-amber-900" key={n}>{i}</p>)}
        {!v.history && c.state==='Submitted' && <div className={row}>
          {v.actor===v.reviewer && <>
            <button className={primary} disabled={!reason||!!issues.length||!v.live||decision?.outcome==='Approved'} onClick={()=>void act('approve',{track,reason})}>Approve {labels[track]}</button>
            <button className={button} disabled={!reason} onClick={()=>void act('request',{track,reason})}>Request changes</button></>}
          {owner && !v.reviewer && <button className={button} disabled={!reason} onClick={()=>void act('self',{track,reason})}>Record self-review</button>}
        </div>}
      </div>;
    })}
    {!v.history && owner && !editing && <button disabled={!reason} className={button} onClick={()=>void act('revise',{reason})}>Start new draft</button>}
    <p>Revisions require fresh decisions across the selected reviews. A self-review records your assessment only. Approval never merges or publishes.</p>
    {!v.history && <>
      <h4 className="font-semibold">Export this version</h4>
      <p>Internal records include findings and references. The client summary contains decision status and counts only.</p>
      <div className={row}>{(['html','json','csv','client'] as const).map((k,i)=><button key={k} className={button}
        onClick={()=>void download(k)}>{['Printable pack','JSON','Actions CSV','Client summary'][i]}</button>)}</div>
      {catalog.followUp && owner && <details className="space-y-3">
        <summary className="cursor-pointer font-semibold">Champ follow-up</summary>
        <p>Prepare a public website health check in Champ. Review the URL, schedule and budget there. No project text is transferred.</p>
        <div className={row}><a href="/champ?reviewFollowUp=1" className={button}>Open Champ</a>
          <button className={button} onClick={()=>void call<Opened['reports']>(catalog,'reports').then(show).catch(e=>warn(e.message))}>Find recent reports</button></div>
        <select className={field} aria-label="Health report" value={ref} onChange={e=>pick(e.target.value)}>
          <option value="">Select a completed health check</option>{reports.map(r=><option key={r.id} value={r.id}>{r.at} · {r.id}</option>)}</select>
        <button disabled={!ref} className={button} onClick={()=>void act('attach',{ref})}>Attach dated reference</button>
        {v.reports.map(r=><p key={r.id}>Linked · {r.at} · {r.id}</p>)}
      </details>}
      {error && <p role="alert">{error}</p>}
    </>}
  </section>;
}
