import {lazy,Suspense,useState} from 'react';
import type {Draft} from '@/lib/dev/reviews/model';
import {button,panel,primary,row} from './shared';

const Diagram=lazy(()=>import('@/components/chat/viewers/DiagramViewer'));
// Use generated identifiers only. Imported names are plain labels, never directives.
const label=(text:string)=>text.replace(/[^\p{L}\p{N} ._-]/gu,' ').trim().slice(0,56)||'Unspecified';
type Design=Draft['design'];
function model(d:Design,mode:string){
  const index=(id:string)=>d.components.findIndex(c=>c.id===id);
  const links=d.flows.filter(f=>index(f.from)>=0 && index(f.to)>=0 && f.from!==f.to);
  if(mode==='Field lineage')return ['flowchart TD',...d.fields.map((f,i)=>
    's'+i+'["'+label(f.source)+'"] --> t'+i+'["'+label(f.entity)+'"]'+(d.metric?' --> metric["'+label(d.metric)+'"]':''))].join('\n');
  if(mode==='Sequence')return ['sequenceDiagram',
    ...d.components.map((v,i)=>'participant n'+i+' as '+label(v.name)),
    ...links.map(f=>'n'+index(f.from)+'->>n'+index(f.to)+': '+label(f.contract))].join('\n');
  return ['C4Container','title Target architecture',
    ...d.components.map((c,i)=>'Container(n'+i+', "'+label(c.name)+'", "'+label(c.location)+'", "'+label(c.responsibility)+'")'),
    ...links.map(f=>'Rel(n'+index(f.from)+', n'+index(f.to)+', "'+label(f.boundary)+'")')].join('\n');
}
export default function Views({design}:{design:Design}){
  const [mode,set]=useState('');
  return <section className={panel}>
    <h3 className="font-semibold">Architecture views</h3>
    <p>Generate a view from the entries below. Interface order defines the sequence. Labels are abbreviated.</p>
    <div className={row}>{['C4 containers','Sequence','Field lineage'].map(k=>
      <button key={k} disabled={k==='Field lineage'?!design.fields.length:!design.components.length||k==='C4 containers'&&design.components.length>8}
        className={mode===k?primary:button} aria-pressed={mode===k} onClick={()=>set(mode===k?'':k)}>{k}</button>)}</div>
    {design.components.length>8 && <p>Use up to eight components for the C4 view.</p>}
    {mode && <div className="h-96 overflow-auto [&_.max-w-full]:w-full [&_svg[id]]:!max-w-none [&_svg[id]]:!min-w-[720px]"><Suspense fallback="Preparing diagram…"><Diagram key={mode} artifact={{
      artifactId:'design',artifactType:'diagram',title:mode,downloadUrl:'',mermaidCode:model(design,mode)}}/></Suspense></div>}
  </section>;
}
