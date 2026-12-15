import {parse} from 'next/dist/compiled/node-html-parser';
import type {Detail,Project} from './review';

export type Category='Accessibility'|'SEO'|'Performance'|'Dependencies'|'Configuration'|'Code practices'|'Regression';
export type Check={
  category:Category;name:string;status:'observed'|'review'|'clear'|'untested';
  path?:string;line?:number;message:string;comparison?:'new'|'existing'|'resolved';
};
const categories:Category[]=['Accessibility','SEO','Performance','Dependencies','Configuration','Code practices','Regression'];

function inspect(path:string,source:string,project:Project) {
  const checks:Check[]=[];
  const add=(category:Category,name:string,status:Check['status'],message:string,offset?:number)=>{
    const line=offset===undefined?undefined:source.slice(0,offset).split('\n').length;
    checks.push({category,name,status,message,path,line});
  };
  if (/\.html?$/i.test(path)) {
    const doc=parse(source);
    const all=(tag:string)=>doc.querySelectorAll(tag);
    const meta=(key:string)=>all('meta').find(tag=>tag.getAttribute('name')?.toLowerCase()===key);
    const required=(category:Category,name:string,present:unknown,fix:string)=>{
      add(category,name,present?'clear':'observed',present?'Present in static markup.':fix);
    };
    required('SEO','Document title',all('title')[0]?.textContent.trim(),'Supply a descriptive, nonempty title.');
    required('SEO','Meta description',meta('description')?.getAttribute('content')?.trim(),'Add a page summary for search listings.');
    required('Accessibility','Page language',all('html')[0]?.getAttribute('lang')?.trim(),'Set the page language on the html element.');
    required('Accessibility','Primary heading',all('h1').some(e=>e.textContent.trim()),'No nonempty h1 found in the source.');
    required('Performance','Mobile viewport',/width\s*=\s*device-width/i.test(meta('viewport')?.getAttribute('content')??''),'Check the device-width viewport setting.');
    const images=all('img');
    const missing=images.filter(e=>e.getAttribute('alt')===undefined);
    if (images.length) add('Accessibility','Image alternatives',missing.length?'observed':'clear',
      missing.length?missing.length+' image(s) lack an alt attribute. Supply alternatives or explicitly mark decorative images.':'All images have alt attributes. Check their meaning manually.',missing[0]?.range[0]);
    const unsized=images.filter(e=>!e.getAttribute('width') || !e.getAttribute('height'));
    if (images.length) add('Performance','Image dimensions',unsized.length?'review':'clear',
      unsized.length?unsized.length+' image(s) omit width or height. Verify that CSS reserves space.':'Image dimensions supplied.',unsized[0]?.range[0]);
    const blocking=all('script').filter(e=>e.getAttribute('src') && e.getAttribute('async')===undefined &&
      e.getAttribute('defer')===undefined && e.getAttribute('type')!=='module');
    if (blocking.length) add('Performance','Script loading','review',blocking.length+' external script(s) may block parsing. Check load order.',blocking[0].range[0]);
    const ids=new Set<string>();
    const repeated=all('[id]').find(e=>{
      const id=e.getAttribute('id')!;
      if (ids.has(id)) return true;
      ids.add(id);return false;
    });
    if (repeated) add('Accessibility','Duplicate identifier','observed','More than one element uses the same id.',repeated.range[0]);
    const anchored=new Set(all('a').map(a=>a.getAttribute('name')));
    const relative=!all('base').length;
    const missingTarget=all('a').find(e=>{
      const href=e.getAttribute('href');
      return href && href.length>1 && href.startsWith('#') && relative && !anchored.has(href.slice(1)) && !ids.has(href.slice(1));
    });
    if (missingTarget) add('Regression','Fragment links','review','Verify that the linked section exists after rendering.',missingTarget.range[0]);
  }
  if (/(^|\/)package\.json$/i.test(path)) {
    const manifest=JSON.parse(source);
    const deps=Object.values({...manifest.dependencies,...manifest.devDependencies});
    const unbounded=deps.filter(v=>typeof v!=='string' || /^(?:\*|latest|next|>=|https?:|git[+:])/.test(v)).length;
    add('Dependencies','Version policy',unbounded?'review':'clear',unbounded+' of '+deps.length+' dependency ranges use open-ended or remote references.');
    const prefix=path.slice(0,-'package.json'.length);
    const lock=project.files.some(f=>[prefix,''].some(dir=>['package-lock.json','pnpm-lock.yaml','yarn.lock','bun.lock','npm-shrinkwrap.json'].includes(f.path.slice(dir.length)) && f.path.startsWith(dir)) && f.change!=='deleted');
    add('Dependencies','Lockfile',lock?'clear':'review',lock?'Lockfile listed. Consistency untested.':'No matching package lockfile listed. Check reproducible installs.');
    add('Configuration','Test script',manifest.scripts?.test?'clear':'review',manifest.scripts?.test?'Declared. Execution untested.':'No test script in this manifest.');
  }
  if (/(^|\/)requirements\.txt$/i.test(path)) {
    const entries=source.split('\n').filter(l=>l.trim() && !/^\s*#/.test(l));
    const loose=entries.filter(l=>!l.includes('==')).length;
    add('Dependencies','Python pins',loose?'review':'clear',loose+' of '+entries.length+' entries without an exact version. Check constraints and includes.');
  }
  if (/(^|\/)tsconfig\.json$/i.test(path)) {
    const strict=JSON.parse(source).compilerOptions?.strict;
    add('Configuration','Type checking',strict===true?'clear':'review',strict===true?'Strict mode declared.':'Check inherited settings and whether strict mode is intentional.');
  }
  if (/(^|\/)Dockerfile$/.test(path)) {
    const user=source.match(/^USER\s+(\S+)/gim)?.at(-1);
    add('Configuration','Runtime account',!user || /^USER\s+(root|0)\b/i.test(user)?'review':'clear','Verify the final image runs with the intended least-privileged account.');
  }
  if (/\.(?:[cm]?[jt]sx?|py)$/i.test(path)) {
    for (const [name,regex,fix] of [
      ['Exception handling',/catch\s*(?:\([^)]{0,200}\))?\s*\{\s*\}|except[^:\n]*:\s*pass\b/,'Review an empty handler and make failures visible.'],
      ['Test selection',/\b(?:it|test|describe)\.(?:skip|only)\s*\(/,'Verify that excluded or focused tests are intentional.'],
      ['Type-check suppression',/@ts-(?:nocheck|ignore)\b/,'Recheck the suppressed diagnostic.'],
    ] as const) {
      const offset=source.search(regex);
      add('Code practices',name,offset>=0?'review':'clear',offset>=0?fix:'No matching pattern found.',offset>=0?offset:undefined);
    }
  }
  return checks;
}

export function auditReport(project:Project,details:Detail[]) {
  const checks:Check[]=[];
  const files=details.map(file=>{
    const {path,current,previous}=file;
    const skip=(message:string)=>checks.push({category:'Regression',name:'File coverage',path,status:'untested',message});
    if (file.redacted) skip('Masked source excluded.');
    else if (current===null) skip('File removed. Review consumers.');
    else {
      try {
        const now=inspect(path,current,project);
        const compare=!!project.base && previous!==null && !/(^|\/)package\.json$/.test(path);
        const then=compare?inspect(path,previous!,project):[];
        const issue=(c:Check)=>c.status==='review'||c.status==='observed';
        for (const c of now) {
          if (compare && issue(c)) c.comparison=then.some(b=>b.name===c.name && issue(b))?'existing':'new';
          checks.push(c);
        }
        if (compare) {
          const count=now.filter(c=>c.comparison==='new').length;
          checks.push({category:'Regression',name:'Source comparison',path,status:count?'review':'clear',
            message:count?count+' new static marker(s) compared with the pinned base.':'No new static markers found compared with the pinned base.'});
        }
        for (const b of then.filter(issue)) {
          if (!now.some(c=>c.name===b.name && issue(c))) checks.push({...b,line:undefined,status:'clear',comparison:'resolved',message:'Previous marker no longer present.'});
        }
      } catch {skip('Static parser could not compare this file. Check syntax or format.');}
      const bytes=Buffer.byteLength(current);
      const delta=previous===null?null:bytes-Buffer.byteLength(previous);
      checks.push({category:'Performance',name:'Source size',path,status:bytes>100*1024?'review':'clear',
        message:bytes+' bytes'+(delta===null?' · no baseline':' · '+(delta>0?'+':'')+delta+' bytes vs base')+' before compression.'});
    }
    return path;
  });
  for (const item of project.checks.items) {
    const status=['failure','failed','timed_out'].includes(item.status)?'observed':
      ['passed','success'].includes(item.status)?'clear':'untested';
    checks.push({category:'Regression',name:'Recorded check',status,message:item.name+' · '+item.status});
  }
  if (!project.checks.items.length || project.checks.unavailable || project.checks.partial)
    checks.push({category:'Regression',name:'Recorded checks',status:'untested',message:'Recorded check coverage is absent or incomplete.'});
  if (!project.base) checks.push({category:'Regression',name:'Source comparison',status:'untested',message:'No pinned comparison revision.'});
  for (const category of categories) if (!checks.some(c=>c.category===category))
    checks.push({category,name:'Coverage',status:'untested',message:'No corresponding check in the selected files.'});
  return {head:project.head,base:project.base,files,checks,at:new Date().toISOString(),total:project.files.length};
}
