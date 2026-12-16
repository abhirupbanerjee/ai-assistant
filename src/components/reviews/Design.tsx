import type {Draft} from '@/lib/dev/reviews/model';
import {button,field,Field,grid,panel,row} from './shared';

type Model=Draft['design'];
function example():Model {
  const components=['Provider intake','Reconciliation','Dashboard'].map((name,i)=>({id:crypto.randomUUID(),name,
    owner:['Provider lead','Data steward','Reporting lead'][i],location:'Approved client region',responsibility:['Receive A and B','Resolve disputed cases','Show aggregate measures'][i]}));
  return {
    current:'Two spreadsheets with overlapping local IDs',target:'Curated cases feed one dashboard.',
    constraints:'Daily refresh · provider-scoped records',assumptions:'Confirm calendar and reporting time zone.',
    decision:'ADR-01 · Use provider + local ID to prevent collisions.',alternatives:'Global case ID would require an external identity service.',
    components,flows:components.slice(1).map((node,i)=>({id:crypto.randomUUID(),from:components[i].id,to:node.id,
      boundary:i?'Aggregate only':'Provider to steward',contract:i?'Daily accepted cases by period':'C-02 · Daily intake, deduplicate identical submissions'})),
    fields:['A','B'].map(name=>({id:crypto.randomUUID(),source:name+'.case_number',entity:'Case.local_id',rule:'Pair with provider ID',owner:'Data steward'})),
    metric:'Share completed in five calendar days',numerator:'Accepted cases completed by day five',
    denominator:'All accepted cases including late cases. Show no eligible cases for zero.',
    quality:'Exclude conflicting dates pending steward review. Expect 2/3 before resolution and 2/4 after a late resolution.',confirmation:''
  };
}
export default function Design({value:d,set,editing}:{value:Model;set:(v:Model)=>void;editing:boolean}){
  function group(fields:Partial<Record<keyof Model,string>>){
    return <div className={grid}>{Object.entries(fields).map(([k,name])=>
      <Field key={k} large name={name} value={String(d[k as keyof Model])} set={value=>set({...d,[k]:value})}/>)}</div>;
  }
  const name=(id:string)=>d.components.find(c=>c.id===id)?.name||'Missing component';
  return <fieldset disabled={!editing} className="min-w-0 space-y-4">
    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="text-lg font-semibold">Architecture brief</h3>
        {editing && <button className={button} onClick={()=>{if(confirm('Replace design fields with a fictional two-provider example?'))set(example());}}>Use dashboard example</button>}</div>
      {group({current:'Current system',target:'Target architecture',constraints:'Constraints and service targets',assumptions:'Assumptions and open questions',alternatives:'Alternatives and trade-offs',decision:'Decision and rationale'})}
    </section>
    <section className={panel}><h3 className="text-lg font-semibold">Components and data flows</h3>
      {d.flows.map(f=><div key={f.id} className={row+' rounded-lg bg-indigo-50 p-3 text-indigo-950'}>
        <strong>{name(f.from)}</strong><span>→ {f.boundary} →</span><strong>{name(f.to)}</strong></div>)}
      {d.components.map((v,i)=><div key={v.id} className={grid+' border-t pt-3'}>
        {(['name','owner','location','responsibility'] as const).map(k=>
          <Field key={k} name={['Component','Owner','Processing location','Responsibility'][['name','owner','location','responsibility'].indexOf(k)]}
            value={v[k]} set={value=>set({...d,components:d.components.map(x=>x===v?{...x,[k]:value}:x)})}/>)}
        <button className={button} onClick={()=>set({...d,components:d.components.filter((_,j)=>i!==j)})}>Remove component</button>
      </div>)}
      <button className={button} onClick={()=>set({...d,components:[...d.components,{id:crypto.randomUUID(),name:'',owner:'',location:'',responsibility:''}]})}>+ Component</button>
      {d.flows.map(f=>{
        const change=(key:string,value:string)=>set({...d,flows:d.flows.map(x=>x===f?{...x,[key]:value}:x)});
        return <div key={f.id} className={grid+' border-t pt-3'}>
          {(['from','to'] as const).map(k=><label key={k}>{k==='from'?'Producer':'Consumer'}
            <select className={field} value={f[k]} onChange={e=>change(k,e.target.value)}>
              <option value="">Select component</option>{d.components.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
            </select></label>)}
          <Field name="Trust boundary" value={f.boundary} set={v=>change('boundary',v)}/>
          <Field name="Interface contract" large value={f.contract} set={v=>change('contract',v)} placeholder="Format, version, frequency, error and retry rules"/>
          <button className={button} onClick={()=>set({...d,flows:d.flows.filter(x=>x!==f)})}>Remove flow</button>
        </div>;
      })}
      <button disabled={d.components.length<2} className={button} onClick={()=>set({...d,flows:[...d.flows,{id:crypto.randomUUID(),from:d.components[0].id,to:d.components[1].id,boundary:'',contract:''}]})}>+ Interface</button>
    </section>
    <section className={panel}><h3 className="text-lg font-semibold">Data contract and metric</h3>
      {d.fields.map(v=><div className={grid+' border-t pt-3'} key={v.id}>
        {(['source','entity','rule','owner'] as const).map(k=>
          <Field key={k} name={({source:'Source field and type',entity:'Target entity and field',rule:'Transformation and quality rule',owner:'Data owner'})[k]}
            value={v[k]} set={value=>set({...d,fields:d.fields.map(x=>x===v?{...x,[k]:value}:x)})}/>)}
        <button className={button} onClick={()=>set({...d,fields:d.fields.filter(x=>x!==v)})}>Remove mapping</button>
      </div>)}
      <button className={button} onClick={()=>set({...d,fields:[...d.fields,{id:crypto.randomUUID(),source:'',entity:'',rule:'',owner:''}]})}>+ Field mapping</button>
      <Field name="Metric" value={d.metric} set={metric=>set({...d,metric})}/>
      {group({numerator:'Numerator',denominator:'Denominator and zero rule',quality:'Reconciliation and test cases',confirmation:'Data owner confirmation reference'})}
    </section>
  </fieldset>;
}
