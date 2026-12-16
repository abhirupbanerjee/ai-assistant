import {useState} from 'react';
import {labels,type Kind} from '@/lib/dev/reviews/model';
import {button,Field,field,grid,panel,primary,row,type Props} from './shared';

export default function Findings({v,act}:Props){
  const c=v.body,d=c.draft.design;
  const [track,choose]=useState<Kind>(c.draft.tracks[0]);
  const [path,file]=useState(''),[side,locate]=useState('head'),[start,first]=useState('1'),[end,last]=useState('1');
  const [anchor,point]=useState(''),[description,write]=useState(''),[owner,assign]=useState(''),[due,date]=useState('');
  const [impact,rate]=useState('Medium'),[confidence,level]=useState('Confirmed'),[blocking,block]=useState(true),[verify,expect]=useState('');
  const anchors=[...d.components.map(v=>[v.id,v.name]),...d.fields.map(v=>[v.id,v.source]),...d.flows.map(v=>[v.id,v.boundary]),
    ...c.draft.cyber.controls.map(v=>[v.area,v.area])];
  const title=(id:string)=>anchors.find(([key])=>key===id)?.[1]||id;
  return <section className={panel}>
    <h3 className="text-lg font-semibold">Findings and comments</h3>
    {!c.findings.length && <p>No recorded findings.</p>}
    {c.findings.map(f=><article key={f.id} className="space-y-2 border-t pt-3">
      <p className="font-semibold">{labels[f.track]} · {f.impact} · {f.confidence} · {f.resolved?'Verified':f.blocking?'Blocking':'Advisory'}</p>
      <p>{title(f.anchor)} {f.line && f.line.path+' · '+f.line.side+' L'+f.line.start+'–'+f.line.end} · v{f.raised.revision}</p>
      <p>{f.description}</p><p>Verify — {f.verify}</p><p>{f.owner} · {f.due||'No due date'}</p>
      {f.resolved?<p>Verified in v{f.resolved.revision} · {f.resolved.reason}</p>:!v.history && v.actor===v.reviewer && c.state==='Submitted' &&
        <button className={button} onClick={()=>{
          const line=f.line,file=line && c.source?.inspected.find(x=>x.path===line.path);
          const removed=!!line && (!file || line.end>(line.side==='head'?file.headLines:file.baseLines));
          const reason=prompt(removed?'Confirm the old range was removed and explain how you checked its replacement.':'What evidence verifies the correction in this revision?');
          if(reason)void act('verify',{reason,ref:f.id,removed});
        }}>Verify correction</button>}
    </article>)}
    {c.messages.map(({anchor,note},i)=><p className="rounded-lg bg-slate-50 p-3" key={i}>#{note.by} · {title(anchor)} · {note.reason}</p>)}
    {!v.history && <>
      <label className="block">Comment on<select className={field} value={anchor} onChange={e=>point(e.target.value)}>
        <option value="">Whole review</option>{anchors.map(([id,title])=><option key={id} value={id}>{title}</option>)}</select></label>
      <Field name="Observation" large value={description} set={write}/>
      <button disabled={!description} className={button} onClick={()=>void act('comment',{reason:description,anchor})}>Add comment</button>
      {c.state!=='Draft' && v.actor!==v.risk && <details className="space-y-3"><summary className="cursor-pointer font-semibold">Turn observation into a finding</summary>
        <div className={grid}>
          <label>Review<select className={field} value={track} onChange={e=>choose(e.target.value as Kind)}>{c.draft.tracks.map(k=><option value={k} key={k}>{labels[k]}</option>)}</select></label>
          <Field name="Action owner" value={owner} set={assign}/><Field name="Due" type="date" value={due} set={date}/>
          <label>Impact<select className={field} value={impact} onChange={e=>rate(e.target.value)}>{['Low','Medium','High'].map(k=><option key={k}>{k}</option>)}</select></label>
          <label>Confidence<select className={field} value={confidence} onChange={e=>level(e.target.value)}><option>Confirmed</option><option>Needs evidence</option></select></label>
          <label className="self-center"><input type="checkbox" checked={blocking} onChange={e=>block(e.target.checked)}/> Blocks approval</label>
          {track==='code' && <>
            <label>Source anchor<select className={field} value={path} onChange={e=>file(e.target.value)}>
              <option value="">Whole revision</option>{c.source?.inspected.map(f=><option key={f.path}>{f.path}</option>)}</select></label>
            {path && <><label>Side<select className={field} value={side} onChange={e=>locate(e.target.value)}><option>head</option><option>base</option></select></label>
              <Field type="number" name="First line" value={start} set={first}/><Field type="number" name="Last line" value={end} set={last}/></>}
          </>}
        </div>
        <Field name="Expected correction and retest evidence" large value={verify} set={expect}/>
        <button className={primary} disabled={!description||!owner||!verify} onClick={()=>void act('finding',{finding:{track,description,anchor,owner,due,impact,confidence,blocking,verify,
          line:track==='code'&&path?{path,side,start:Number(start),end:Number(end)}:undefined}})}>Record finding</button>
      </details>}
    </>}
  </section>;
}
