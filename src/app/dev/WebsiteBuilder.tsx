'use client';

import {useRef,useState} from 'react';
import {Frame} from '../sites/VisualReview';
import {generatePage,initialDesign,sampleDesign,type Design} from '@/lib/dev/website-design';
import type {LayoutSnapshot} from '@/lib/site-hosting/layout-review';

const field='mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2 font-normal';
const button='rounded-lg border bg-white px-3 py-2 font-medium hover:bg-slate-100 disabled:opacity-50';
const primary='rounded-lg bg-indigo-700 px-4 py-2 font-semibold text-white hover:bg-indigo-800 disabled:opacity-50';
export type Saved={site:string;slug:string;revision:string;version:number};
type Device='Desktop'|'Tablet'|'Mobile';

export function SavedWebsite({saved,path='index.html'}:{saved:Saved;path?:string}) {
  const [error,warn]=useState('');
  function refine() {
    try {
      const key=crypto.randomUUID();
      const message=[
        'Use site_project to inspect my website '+saved.site+' at version '+saved.version+'. Stop if the version or draft changed.',
        'Start from private revision '+saved.revision+'. Read the source and use baseRevision with only the changed files.',
        'Preserve other pages and data access. Use original code and permitted assets. Leave a private preview for review.',
        'My requested changes for '+path+' — ',
      ].join('\n');
      sessionStorage.setItem('site-edit:'+key,message);
      location.assign('/chat?siteEdit='+key);
    } catch {warn('Could not prepare the chat draft. Open Websites to continue.');}
  }
  const params=new URLSearchParams({edit:saved.slug,page:path.endsWith('.html')?path:'index.html',revision:saved.revision});
  return <div className="space-y-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4">
    <p role="status" className="break-all font-semibold">Private preview saved · {saved.revision}</p>
    <p>The live website is unchanged. Verify the revision in Websites before approving and deploying it separately.</p>
    <div className="flex flex-wrap gap-2">
      <a href={'/sites?'+params} className={primary}>Review in Websites</a>
      <a href={'/dev?site='+encodeURIComponent(saved.site)} className={button}>Inspect new revision</a>
      <button className={button} onClick={refine}>Draft a change request in Chat</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>;
}

function Devices({device,set}:{device:Device;set:(value:Device)=>void}) {
  return <div className="flex flex-wrap gap-2">{(['Desktop','Tablet','Mobile'] as const).map(d=>
    <button type="button" key={d} aria-pressed={device===d} onClick={()=>set(d)} className={d===device?primary:button}>{d}</button>)}</div>;
}

export function CompareWebsite({site,version,head,path,draft}:{site:string;version:number;head:string;path:string;draft:string}) {
  const [snapshot,show]=useState<LayoutSnapshot>();
  const [device,set]=useState<Device>('Mobile');
  const [error,warn]=useState('');
  const [busy,lock]=useState(false);
  const [proposal,stage]=useState('');
  if (!/\.(html|css)$/.test(path)) return null;
  async function compare() {
    lock(true);warn('');
    try {
      const response=await fetch('/api/user/sites',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:site,version,action:'layout',revision:head,path:path.endsWith('.html')?path:'index.html'})});
      const result=await response.json();
      if (!response.ok || result.revision!==head) throw Error();
      show(result);stage(draft);
    } catch {warn('Layout unavailable. Reopen the current website revision.');}
    finally {lock(false);}
  }
  const after=snapshot && (path.endsWith('.html')?{...snapshot,html:proposal}:{...snapshot,styles:{...snapshot.styles,[path]:proposal}});
  return <section className="space-y-2">
    <button className={button} disabled={busy} onClick={()=>snapshot && proposal===draft?show(undefined):void compare()}>
      {snapshot && proposal===draft?'Hide layouts':'Compare layouts'}</button>
    {error && <p role="alert">{error}</p>}
    {snapshot && after && proposal===draft && <>
      <Devices device={device} set={set}/>
      <p>Static comparison of {snapshot.path}. Scripts and visitor data are excluded.</p>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="min-w-0">Pinned<Frame key={device} device={device} snapshot={snapshot} title="Pinned page"/></div>
        <div className="min-w-0">Proposed<Frame key={device} device={device} snapshot={after} title="Proposed page"/></div>
      </div>
    </>}
  </section>;
}

async function request(body:object) {
  const response=await fetch('/api/dev/websites',{method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',body:JSON.stringify(body)});
  const data=await response.json();
  if (!response.ok) throw Error(data.error || 'Check your website settings and try again.');
  return data;
}

async function sample(image:string) {
  const img=new Image();
  img.src=image;
  await img.decode();
  const canvas=document.createElement('canvas');
  canvas.width=48;canvas.height=32;
  const ctx=canvas.getContext('2d')!;
  ctx.fillStyle='white';ctx.fillRect(0,0,48,32);
  ctx.drawImage(img,0,0,48,32);
  return sampleDesign(ctx.getImageData(0,0,48,32).data);
}

export default function WebsiteBuilder({context,references}:{context:string;references?:boolean}) {
  const [open,toggle]=useState(false);
  const [name,title]=useState(''),[brief,describe]=useState(''),[sections,items]=useState(''),[slug,address]=useState('');
  const [source,code]=useState(''),[mode,choose]=useState('Brief');
  const [device,set]=useState<Device>('Desktop');
  const [design,style]=useState(initialDesign);
  const [url,link]=useState(''),[image,display]=useState('');
  const [approved,consent]=useState(false);
  const [busy,lock]=useState(false),[error,warn]=useState('');
  const [preview,review]=useState('');
  const [saved,finish]=useState<Saved>();
  const file=useRef<HTMLInputElement>(null);
  const visual=mode==='Screenshot' || mode==='Reference URL';
  const html=mode==='My HTML'?source:generatePage({name,brief,sections,design});
  async function run(task:()=>Promise<void>) {
    lock(true);warn('');
    try {await task();} catch(e) {warn(e instanceof Error?e.message:'Could not complete this action.');}
    finally {lock(false);}
  }
  async function capture() {
    let data:string;
    if (mode==='Screenshot') {
      const upload=file.current?.files?.[0];
      if (!upload || !['image/png','image/jpeg','image/webp'].includes(upload.type) || upload.size>5*1024*1024)
        throw Error('Choose a PNG, JPEG or WebP up to 5 MiB.');
      data=await new Promise<string>((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(Error('Unable to read image.'));
        reader.readAsDataURL(upload);
      });
    } else data=(await request({context,action:'reference',approved:true,url})).image;
    style(await sample(data));display(data);
  }
  function resetReference() {display('');consent(false);style(initialDesign);warn('');}
  if (saved) return <SavedWebsite saved={saved}/>;
  return <section className="space-y-4 rounded-xl border bg-white p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-lg font-semibold">Website builder</h2><p>Start with a brief, a visual reference or your own HTML.</p></div>
      <button className={primary} disabled={busy} aria-expanded={open} onClick={()=>toggle(!open)}>{open?'Hide builder':'Create website'}</button>
    </div>
    {open && <fieldset disabled={busy} className="min-w-0 space-y-4">
      {!preview?<><div className="flex flex-wrap gap-2">
        {['Brief','Screenshot',...(references?['Reference URL']:[]),'My HTML'].map(m=>
          <button key={m} className={mode===m?primary:button} aria-pressed={mode===m} onClick={()=>{choose(m);resetReference();}}>{m}</button>)}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>Website name<input className={field} maxLength={100} value={name} onChange={e=>title(e.target.value)}/></label>
        <label>Subdomain (optional)<input className={field} maxLength={40} value={slug} placeholder="Auto-generated" onChange={e=>address(e.target.value)}/></label>
      </div>
      <label className="block">{mode==='My HTML'?'Project brief':'Brief · shown as the introduction'}<textarea className={field} rows={3} maxLength={4000}
        placeholder="Describe what visitors can find or do here." value={brief} onChange={e=>describe(e.target.value)}/></label>
      {mode==='My HTML'?<label className="block">Complete index.html · include one nav and one main
        <textarea className={field+' font-mono text-xs'} rows={10} maxLength={131072} value={source} onChange={e=>{code(e.target.value);consent(false);}}/></label>:
        <label className="block">Sections · up to eight, one per line
          <textarea className={field} value={sections} rows={3} placeholder="Opening hours | We welcome visitors Monday to Saturday." onChange={e=>items(e.target.value)} maxLength={8000}/></label>}
      {visual && (mode==='Screenshot'?<input aria-label="Reference screenshot" type="file" className="block max-w-full" ref={file}
        onChange={resetReference} accept="image/png,image/jpeg,image/webp"/>:<label className="block">Approved public HTTPS page<input className={field} type="url" value={url} onChange={e=>{link(e.target.value);resetReference();}}/></label>)}
      {mode!=='Brief' && <label className="block"><input type="checkbox" checked={approved} onChange={e=>{consent(e.target.checked);display('');}}/> I have permission to use this {visual?'reference':'source and its assets'}.</label>}
      {visual && <div className="space-y-2">
        <p>Sample the color, brightness and layout in this tab. The reference image stays out of the website.</p>
        <button className={button} disabled={!approved} onClick={()=>void run(capture)}>{mode==='Screenshot'?'Sample screenshot locally':'Capture with cloud browser'}</button>
        {image && <p role="status">Sample ready. Adjust the suggested design below.</p>}
      </div>}
      {mode!=='My HTML' && <div className="flex flex-wrap items-center gap-4">
        <label>Layout <select className={button} value={design.layout} onChange={e=>style({...design,layout:e.target.value as Design['layout']})}>
          <option value="split">Split hero</option><option value="center">Centered</option><option value="editorial">Editorial</option>
        </select></label>
        <label className="flex items-center gap-2">Accent <input type="color" value={design.accent} onChange={e=>style({...design,accent:e.target.value})}/></label>
        <label><input type="checkbox" checked={design.dark} onChange={e=>style({...design,dark:e.target.checked})}/> Dark background</label>
      </div>}
      <button className={primary} disabled={!name.trim() || !brief.trim() || !html.trim() || (mode!=='Brief' && !approved) ||
        (visual && !image) || (mode!=='My HTML' && sections.split('\n').filter(s=>s.trim()).length>8)}
        onClick={()=>{warn('');review(html);}}>Preview website</button>
      </>:<>
        <Devices device={device} set={set}/>
        <p>Static preview · Scripts are disabled. Saving creates a private Website Project. Review any supplied scripts before publishing.</p>
        <div className={image?'grid items-start gap-3 lg:grid-cols-2':''}>
          {image && <div>Reference<img className="w-full rounded-lg border" alt="Approved visual reference" src={image}/></div>}
          <div className="min-w-0">Proposed website<Frame key={device} device={device} title="Proposed website" snapshot={{revision:'draft',html:preview,path:'index.html',styles:{},assets:{},pages:['index.html']}}/></div>
        </div>
        <details><summary className="cursor-pointer">Review HTML</summary><pre className="max-h-60 overflow-auto text-xs">{preview}</pre></details>
        <div className="flex flex-wrap gap-3">
          <button className={button} onClick={()=>{review('');warn('');}}>Edit design</button>
          <button className={primary} onClick={()=>void run(async()=>finish((await request({context,action:'create',approved:true,name,brief,html:preview,slug:slug.trim()||undefined})).saved))}>Save private website</button>
        </div>
      </>}
      {error && <p role="alert" className="text-rose-800">{error}</p>}
    </fieldset>}
  </section>;
}
