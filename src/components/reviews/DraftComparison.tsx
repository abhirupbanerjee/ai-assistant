import {useState} from 'react';
import {labels,type Draft,type Kind,type Opened} from '@/lib/dev/reviews/model';
import {button,field,grid,panel,primary,row} from './shared';

type Side='local'|'saved';
type Difference={path:string;local:unknown;saved:unknown;changed:Side|'both'};

const names:Record<string,string>={
  title:'Project name',scope:'Scope and acceptance criteria',exclusions:'Exclusions and limitations',
  due:'Review due',tracks:'Required reviews',components:'Components',flows:'Data flows',fields:'Field mappings',
  current:'Current system',target:'Target architecture',constraints:'Constraints and service targets',
  assumptions:'Assumptions and open questions',decision:'Decision and rationale',alternatives:'Alternatives and trade-offs',
  confirmation:'Data owner confirmation reference',quality:'Reconciliation rule',candidate:'Assessment target',
  controls:'Control register',expectation:'Expected behavior and design references',tests:'Test evidence on this revision',
  limitations:'Coverage and exclusions',requireChecks:'Require passing recorded checks'
};
function title(path:string){
  const parts=path.split('.');
  const key=parts.pop()!;
  const name=names[key]||key.charAt(0).toUpperCase()+key.slice(1);
  return parts.length?labels[parts[0] as Kind]+' · '+name:name;
}

// Keep each ordered collection intact. Mixing rows could recreate deleted entries.
function compare(base:Draft,local:Draft,saved:Draft,choices:Record<string,Side>){
  const differences:Difference[]=[];
  function merge(a:unknown,b:unknown,c:unknown,path:string):unknown{
    if(JSON.stringify(b)===JSON.stringify(c))return b;
    if(a && b && c && typeof a==='object' && typeof b==='object' && typeof c==='object' && !Array.isArray(a)){
      return Object.fromEntries(Object.keys(a).map(k=>[k,merge(Reflect.get(a,k),Reflect.get(b,k),Reflect.get(c,k),path?path+'.'+k:k)]));
    }
    const changed=JSON.stringify(a)===JSON.stringify(b)?'saved':JSON.stringify(a)===JSON.stringify(c)?'local':'both';
    differences.push({path,local:b,saved:c,changed});
    return changed==='saved'||(changed==='both' && choices[path]==='saved')?c:b;
  }
  const draft=merge(base,local,saved,'') as Draft;
  return {draft,differences};
}

function describe(value:unknown,draft:Draft):string{
  if(Array.isArray(value)){
    if(!value.length)return 'None';
    return value.map((item,i)=>{
      if(typeof item==='string')return labels[item as Kind]||item;
      const fields=Object.entries(item).filter(([key])=>key!=='id').map(([key,v])=>{
        const text=key==='from'||key==='to'?draft.design.components.find(c=>c.id===v)?.name||'Missing component':describe(v,draft);
        return title(key)+' · '+text;
      });
      return (i+1)+'. '+fields.join('\n');
    }).join('\n\n');
  }
  if(typeof value==='boolean')return value?'Yes':'No';
  return String(value||'Empty');
}

type Props={base:Draft;local:Draft;latest:Opened;resolve:(draft?:Draft)=>void};
export default function DraftComparison({base,local,latest,resolve}:Props){
  const [choices,choose]=useState<Record<string,Side>>({});
  const saved=latest.body.draft;
  const {draft,differences}=compare(base,local,saved,choices);
  const editable=latest.body.state==='Draft' && latest.actor===latest.owner;
  const overlaps=differences.filter(d=>d.changed==='both');
  const independent=differences.filter(d=>d.changed!=='both');
  return <section className={panel+' [overflow-wrap:anywhere]'}>
    <h2 role="alert" className="text-xl font-semibold">Review changed · Record {latest.version}</h2>
    {!editable?<p>This record is no longer editable. Copy any work you want to keep before opening the latest record.</p>:
      overlaps.length?<p>Both copies changed the same fields. Choose which values to keep. You can edit the merged draft before saving.</p>:
      <p>Your edits fit the latest record. Merge them into a draft, then review and save.</p>}
    {!differences.length && <p>The two drafts have identical values.</p>}
    {[...overlaps,...independent].map(d=>{
      const conflict=d.changed==='both';
      const selected=conflict?choices[d.path]||'local':d.changed;
      return <fieldset key={d.path} className="min-w-0 space-y-2">
        <legend className="font-semibold">{title(d.path)}</legend>
        {conflict && Array.isArray(d.local) && <p>Keep one complete list to preserve its order.</p>}
        <div className={grid}>
          {(['local','saved'] as const).map(side=>{
            const name=side==='local'?'Your edit':'Latest saved';
            const text=describe(d[side],side==='local'?local:saved);
            return <div key={side} className={'min-w-0 rounded-lg border p-3 '+(selected===side && editable?'border-indigo-400 bg-indigo-50':'border-slate-200')}>
              {conflict && editable?<label className="flex cursor-pointer items-center gap-2 font-medium">
                <input type="radio" name={d.path} checked={selected===side} onChange={()=>choose({...choices,[d.path]:side})}/>{name}
              </label>:<p className="font-medium">{name}{selected===side && editable?' · Keep':''}</p>}
              <p className="mt-1 max-h-44 overflow-auto whitespace-pre-wrap text-sm">{text}</p>
            </div>;
          })}
        </div>
      </fieldset>;
    })}
    <details className="space-y-2">
      <summary className="cursor-pointer text-indigo-700">View full copies (JSON)</summary>
      <div className={grid}>
        <label>Your unsaved copy<textarea readOnly className={field} rows={8} value={JSON.stringify(local,null,2)}/></label>
        <label>Latest saved copy<textarea readOnly className={field} rows={8} value={JSON.stringify(saved,null,2)}/></label>
      </div>
    </details>
    <div className={row}>
      {editable && <button className={primary} onClick={()=>resolve(draft)}>Merge my changes</button>}
      <button className={button} onClick={()=>{if(confirm('Discard your unsaved changes and open the latest record?'))resolve();}}>Discard my changes</button>
    </div>
  </section>;
}
