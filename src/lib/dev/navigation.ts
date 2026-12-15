import {parse} from 'next/dist/compiled/node-html-parser';
import {SiteError} from '../site-hosting/policy';
import {describe} from './review';

export function htmlPath(pathname:string) {
  if (!/^\/[a-z0-9_./-]*$/i.test(pathname)) return '';
  let path=pathname.slice(1);
  if (!path || path.endsWith('/')) path+='index.html';
  else if (!path.includes('.')) path+='.html';
  return path.endsWith('.html')?path:'';
}

// Review only literal, quoted links in the HTML source. Match the original
// attribute offset so a repair cannot reserialize or replace unrelated markup.
export function navigation(html:string,pages:string[],url:string) {
  if (Buffer.byteLength(html)>131072 || describe({path:'index.html',head:'',base:null,current:html,previous:null}).redacted)
    throw new SiteError('This page exceeds the source limits or contains masked values.',409);
  const doc=parse(html);
  if (doc.querySelectorAll('base').length) throw new SiteError('Pages with a base override need manual review.',409);
  const ids=new Set(doc.querySelectorAll('[id]').map(el=>el.getAttribute('id')));
  for (const a of doc.querySelectorAll('a')) ids.add(a.getAttribute('name'));
  const destinations=[...pages.filter(p=>/^[\w./-]+\.html$/.test(p)).map(p=>'/'+p),
    ...[...ids].filter(id=>id && /^[\w-]{1,80}$/.test(id)).slice(0,80).map(id=>'#'+id)];
  const issues:{offset:number;href:string;line:number}[]=[];
  let checked=0,skipped=0;
  for (const a of doc.querySelectorAll('a')) {
    const href=a.getAttribute('href');
    if (!href) continue;
    if (!/^(?:#[\w-]{1,80}|(?!\/\/)[\w./-]{1,256})$/.test(href)) {skipped++;continue;}
    const target=htmlPath(new URL(href,url).pathname);
    if (!target) {skipped++;continue;}
    checked++;
    if (href.startsWith('#')?(ids.has(href.slice(1)) || href.toLowerCase()==='#top'):pages.includes(target)) continue;
    const start=a.range[0];
    const opening=html.slice(start,start+2048).match(/^<a\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/i)?.[0];
    const attrs=opening?.matchAll(/"[^"]*"|'[^']*'|\shref\s*=\s*(["'])(.*?)\1/gi);
    const matches=attrs?[...attrs].filter(m=>m[1]):[];
    if (matches.length!==1 || matches[0][2]!==href) {skipped++;checked--;continue;}
    const match=matches[0];
    issues.push({offset:start+match.index!+match[0].length-1-href.length,href,line:html.slice(0,start).split('\n').length});
    if (issues.length===50) break;
  }
  return {checked,skipped,issues,destinations,limited:issues.length===50};
}

export function repair(html:string,pages:string[],url:string,index:unknown,destination:unknown) {
  const before=navigation(html,pages,url);
  if (typeof index!=='number' || !Number.isSafeInteger(index) || !before.issues[index] ||
      typeof destination!=='string' || !before.destinations.includes(destination) || before.limited)
    throw new SiteError('Select a listed link and destination.');
  const {offset,href}=before.issues[index];
  const draft=html.slice(0,offset)+destination+html.slice(offset+href.length);
  const after=navigation(draft,pages,url);
  if (after.checked!==before.checked || after.issues.length!==before.issues.length-1)
    throw new SiteError('Link verification failed. No draft was saved.',409);
  return {draft,remaining:after.issues.length};
}
