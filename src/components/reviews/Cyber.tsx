import {useState} from 'react';
import type {Control,Draft} from '@/lib/dev/reviews/model';
import {button,Field,field,grid,panel,type Props} from './shared';

function Exception({act,area}:{act:Props['act'];area:string}){
  const [reason,why]=useState(''),[measures,mitigate]=useState(''),[expires,until]=useState('');
  return <div className="space-y-2 rounded-lg bg-amber-50 p-3">
    <Field name="Risk acceptance rationale" value={reason} set={why}/>
    <Field name="Compensating measures" value={measures} set={mitigate}/>
    <Field name="Exception expires" type="date" value={expires} set={until}/>
    <button className={button} onClick={()=>void act('exception',{reason,measures,expires,ref:area})}>Accept time-limited risk</button>
  </div>;
}
export default function Cyber({v,act,editing,value,set}:Props&{value:Draft['cyber'];set:(x:Draft['cyber'])=>void}){
  const {candidate,controls}=value;
  return <section className="space-y-3">
    <div className={panel}><h3 className="text-lg font-semibold">Control register</h3>
      <p>Record evidence references and assessment dates. Leave unsupported controls untested. Use the exact build or design identifier for each assessment.</p>
      <fieldset disabled={!editing}><Field name="Assessment target" value={candidate} set={candidate=>set({...value,candidate})}/></fieldset>
    </div>
    {controls.map(c=>{
      const update=(patch:Partial<Control>)=>set({...value,controls:controls.map(v=>v===c?{...v,...patch}:v)});
      const exception=v.body.exceptions[c.area];
      return <details className={panel} key={c.area}>
        <summary className="cursor-pointer font-semibold">{c.area} · {c.status}{c.required?' · mandatory':''}</summary>
        <fieldset className={grid} disabled={!editing}>
          <Field name="Control owner" value={c.owner} set={owner=>update({owner})}/>
          <label>Assessment<select className={field} value={c.status} onChange={e=>update({status:e.target.value as Control['status']})}>
            {['Untested','Supported','Gap','Not applicable'].map(x=><option key={x}>{x}</option>)}</select></label>
          <Field name="Control requirement" large value={c.intent} set={intent=>update({intent})}/>
          <Field name="Evidence reference or exclusion rationale" large value={c.evidence} set={evidence=>update({evidence})}/>
          <Field name="Observed on" type="date" value={c.observed} set={observed=>update({observed})}/>
          <Field name="Valid until (exclusive)" type="date" value={c.expires} set={expires=>update({expires})}/>
          <Field name="Evidence applies to" value={c.candidate} set={candidate=>update({candidate})}/>
          <label className="self-center"><input type="checkbox" checked={c.required} onChange={e=>update({required:e.target.checked})}/> Mandatory control</label>
        </fieldset>
        {exception && <p>Risk accepted until {exception.expires} · {exception.reason} · {exception.measures}</p>}
        {!v.history && v.actor===v.risk && v.body.state==='Submitted' && !c.required && c.status==='Gap' && <Exception act={act} area={c.area}/>}
      </details>;
    })}
  </section>;
}
