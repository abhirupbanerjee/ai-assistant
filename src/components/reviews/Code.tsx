import {useState} from 'react';
import type {Detail,Project,Repositories,Target} from '@/lib/dev/review';
import {supported} from '@/lib/dev/audit-files';
import {api,button,field,panel,primary,row,type Props} from './shared';
import {Source,Checks} from './Source';

export default function Code({catalog,v,act,editing}:Props){
  const source=v.body.source,shared=!!(v.reviewer||v.risk);
  const [repos,list]=useState<Repositories>();
  const [page,turn]=useState(1);
  const [choice,choose]=useState<{target:Target;p:Project}>();
  const [detail,show]=useState<Detail>();
  const [busy,lock]=useState(false);
  const [error,warn]=useState('');
  const [filter,search]=useState('');
  const [paths,mark]=useState<string[]>([]);
  const [limit,more]=useState(80);
  const {context}=catalog;
  async function run(fn:()=>Promise<void>){
    lock(true);warn('');show(undefined);
    try{await fn();}catch(e){choose(undefined);warn(e instanceof Error?e.message:'Check access.');}finally{lock(false);}
  }
  function open(target:Target){
    void run(async()=>{
      const p=await api<Project>('/api/dev',{context,action:'review',...target});
      choose({target,p});mark([]);search('');more(80);
    });
  }
  function browse(next:number){
    void run(async()=>{list(await api<Repositories>('/api/dev',{context,action:'catalog',page:next}));turn(next);});
  }
  const p=choice?.p,target=choice?.target;
  const pinned=source && p && p.head===source.pin.head && p.base===source.pin.base && p.targetTip===source.pin.targetTip &&
    p.version===source.pin.version && target && ('site' in target?'site' in source.target && target.site===source.target.site:
      'repo' in source.target && target.repo===source.target.repo && target.pr===source.target.pr);
  const files=p?.files.filter(f=>f.path.toLowerCase().includes(filter.toLowerCase()))||[];
  return <fieldset disabled={busy} className={panel+' [overflow-wrap:anywhere]'}>
    <h3 className="text-lg font-semibold">Source and coverage</h3>
    {source && <>
      <p className="font-mono text-xs">{source.pin.base||'Snapshot'} → {source.pin.head} {source.pin.targetTip && '· target '+source.pin.targetTip}</p>
      <p>{source.visible} visible · {source.changed} changed · {source.readable} readable · {source.hidden} hidden · {source.inspected.length} inspected · {source.audit?.paths.length||0} audited</p>
      {source.inspected.map(f=><p key={f.path} className="font-mono text-xs">{f.path}{f.masked?' · masked content':''}</p>)}
      {source.audit && <p>Static sample · {source.audit.at} · {source.audit.paths.join(', ')} · {Object.entries(source.audit.counts).map(([s,n])=>n+' '+s).join(' · ')}</p>}
      {!v.closed && <button className={button} onClick={()=>open(source.target)}>Open current source</button>}
    </>}
    {editing && <div className={row}>
      {shared && catalog.sites.length>0 && <p>Private Site source needs a separate owner-only review. You can still link a prototype to an approved design.</p>}
      {catalog.sites.map(site=><button disabled={shared} className={button} key={site.id} onClick={()=>open({site:site.id})}>{site.name}</button>)}
      {catalog.github?<button className={button} onClick={()=>browse(1)}>Browse GitHub</button>:<p>Connect GitHub or open an eligible website to pin source.</p>}
      {repos && <div className={row}>
        {repos.repositories.map(r=><button key={r.id} className={button} onClick={()=>open({repo:r.id,page})}>{r.name}</button>)}
        <button className={button} disabled={page===1} onClick={()=>browse(page-1)}>Previous</button>
        <button className={button} disabled={!repos.more||page>=100} onClick={()=>browse(page+1)}>Next</button>
      </div>}
    </div>}
    {error && <p role="alert">{error}</p>}
    {p && target && <>
      <h4 className="font-semibold">{p.name} · {p.title}</h4>
      {editing && 'repo' in target && <div className={row}>{p.pulls?.map(pr=><button className={button} key={pr.number}
        onClick={()=>open({...target,pr:pr.number})}>#{pr.number} {pr.title}</button>)}</div>}
      <Checks project={p}/>
      {editing && <button className={primary} onClick={()=>{if(!source||confirm('Replace this pin, reset inspection and test evidence, and reopen code findings?'))
        void act('pin',{target,pin:{head:p.head,base:p.base,targetTip:p.targetTip,version:p.version}});}}>{source?'Replace pin and reset coverage':'Pin this revision'}</button>}
      {pinned && v.live && <>
        <input aria-label="Filter source files" placeholder="Filter files" className={field} value={filter} onChange={e=>search(e.target.value)}/>
        <div className="max-h-60 overflow-auto">
          {files.slice(0,limit).map(f=><div className={row+' border-b py-2'} key={f.path}>
            {editing && catalog.audits && supported(f.path) && f.readable && f.change!=='deleted' &&
              <input aria-label={'Audit '+f.path} type="checkbox" checked={paths.includes(f.path)} disabled={paths.length>=6&&!paths.includes(f.path)}
                onChange={e=>mark(e.target.checked?[...paths,f.path]:paths.filter(x=>x!==f.path))}/>}
            <button className="min-w-0 text-left text-indigo-700 disabled:text-slate-500" disabled={!f.readable} onClick={()=>void run(async()=>{
              show(await api<Detail>('/api/dev',{action:'file',context,...target,...source.pin,path:f.path}));
            })}>{f.path} · {f.change}{!f.readable?(f.size>131072?' · oversized':' · unsupported'):''}</button>
          </div>)}
          {files.length>limit && <button className={button} onClick={()=>more(limit+80)}>More files</button>}
        </div>
        {editing && catalog.audits && <button disabled={!paths.length} className={button} onClick={()=>void act('audit',{paths})}>Audit sample ({paths.length}/6)</button>}
        {detail && <><Source detail={detail}/>{editing && <button className={primary} onClick={()=>void act('inspect',{path:detail.path})}>Mark file inspected</button>}</>}
      </>}
    </>}
  </fieldset>;
}
