import { champUrl } from './champ-urls';
import { createHash } from 'node:crypto';
import { BrowserPolicyError, privateHost } from '../browser/routing';

export const MAX_ATTEMPTS = 3;
export const LEASE_SECONDS = 30;
export type Brief = {
  specialist?:import('../agent-registry/catalogue').Selection;
  objective:string; output:keyof typeof import('./champ-visuals').outputLabels; mode:'research'|'health';
  bonfire?:boolean; render?:boolean; pages:number; depth:number; ask:boolean; quietStart:string; quietEnd:string;
  flex:number; zone:string; binding:string; bindingRevision:number; connectionGeneration:number;
};
export type Page = {url:string;depth:number};
export type Definition = {
  kind: 'public-comparison'; surface: 'chat'|'champ'; champ?:Brief; version: 1; urls: string[];
  term: string; rate: number; maxCents: number;
};
export const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export function revision(plan: Definition) {
  const brief=plan.champ;
  const canonical=brief?.specialist?{...brief,specialist:[brief.specialist.kind,brief.specialist.id,brief.specialist.version]}:brief;
  const extra=canonical ? [Object.entries(canonical).sort(([a],[b])=>a<b?-1:a>b?1:0)] : [];
  return createHash('sha256').update(JSON.stringify([plan.kind,plan.version,plan.surface,plan.urls,plan.term,plan.rate,plan.maxCents,...extra])).digest('hex');
}

export function publicUrl(value: unknown) {
  try {
    if (typeof value !== 'string' || value.length > 1024 || !/^https:\/\//i.test(value) || /[?#@\\\s]/.test(value)) throw Error();
    const url = new URL(value);
    if (url.href.length > 1024 || url.port || url.username || url.password || privateHost(url.hostname) || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)) throw Error();
    return url.href;
  } catch { throw new BrowserPolicyError('Use public HTTPS pages without credentials, ports, fragments or query parameters.'); }
}

export function comparison(input: Record<string,unknown>, rate: number, minimum = 2, champ = false): Definition {
  if (['profile','profileId','cookies','storageState'].some(key=>Object.hasOwn(input,key))) {
    throw new BrowserPolicyError('Public comparisons cannot use saved sign-ins.');
  }
  if (!Array.isArray(input.urls) || input.urls.length < minimum || input.urls.length > 10 ||
      typeof input.term !== 'string' || input.term.length > 80 || /[\x00-\x1f]/.test(input.term)) {
    throw new BrowserPolicyError(`Supply ${minimum} to 10 public pages and an optional phrase of up to 80 characters.`);
  }
  const urls = input.urls.map((value,index)=>{
    if (!champ) return publicUrl(value);
    try { return champUrl(value); }
    catch(e) { throw new BrowserPolicyError('Link '+(index+1)+' — '+(e as Error).message); }
  });
  if (new Set(urls).size !== urls.length) throw new BrowserPolicyError('Remove duplicate pages.');
  if (input.rate !== rate) throw new BrowserPolicyError('The estimated rate changed. Refresh before starting.');
  return {kind:'public-comparison',surface:'chat',version:1,urls,term:input.term.trim(),rate,
    maxCents: rate * MAX_ATTEMPTS * urls.length};
}

export type Opportunity = { id:string; reference:string; name:string; closes:string };
export type Tender = { reference:string; notice:string; url:string; comparison?:'baseline'|'new'|'changed'|'unchanged' };
export type TextComparison = {
  version:1; reader:'static'|'rendered'; characters:number; matches:number|null; digest:string;
};
export type ReadDetails = { tenders?:Tender[]; opportunities?:Opportunity[]; textComparison?:TextComparison; needsScript?:boolean };

function parseTextComparison(input:unknown):TextComparison|undefined {
  if (!input || typeof input!=='object') return;
  const {version,reader,characters,matches,digest}=input as Record<string,unknown>;
  if (version!==1 || (reader!=='static' && reader!=='rendered') ||
      typeof characters!=='number' || !Number.isInteger(characters) || characters<1 || characters>4_000_000 ||
      !(matches===null || (typeof matches==='number' && Number.isInteger(matches) && matches>=0 && matches<=characters)) ||
      typeof digest!=='string' || !/^[a-f0-9]{64}$/.test(digest)) return;
  return {version,reader,characters,matches,digest};
}

function validTenders(items:unknown):items is Tender[] {
  return Array.isArray(items) && items.length<=200 && items.every(item=>
    item && typeof item.reference==='string' && /^TR \d{2,4}\/\d{1,6}$/.test(item.reference) &&
    typeof item.notice==='string' && !!item.notice.trim() && item.notice.length<=1500 &&
    typeof item.url==='string' && item.url.length<=1024 &&
    /^https:\/\/www\.gov\.tc\/publicservice\/government-tenders\/[a-zA-Z0-9_-]+\/?$/.test(item.url)) &&
    new Set(items.map(i=>i.reference)).size===items.length;
}

function validOpportunities(items:unknown):items is Opportunity[] {
  return Array.isArray(items) && items.length<=200 && items.every(item=>
    item && typeof item.id==='string' && /^\d{1,15}$/.test(item.id) &&
    typeof item.reference==='string' && item.reference.length<=160 &&
    typeof item.name==='string' && !!item.name && item.name.length<=500 &&
    typeof item.closes==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(item.closes) &&
    Number.isFinite(Date.parse(item.closes))) && new Set(items.map(i=>i.id)).size===items.length;
}

export type Outcome =
  | ReadDetails & { status:'ok'; title:string; heading:string; excerpt:string; missingFragments?:number; links?:string[] }
  | { status:'waiting'; reason:'login'|'redirect' }
  | { status:'failed'|'retry'; reason?:'host'|'render'|'content'|'threat'|'feed' };

export function parseOutcome(data: unknown, nonce: string): Outcome {
  const x = data as Record<string,unknown>;
  if (!x || x.nonce !== nonce) return {status:'failed'};
  if (x.status === 'waiting' && (x.reason === 'login' || x.reason === 'redirect')) return {status:'waiting',reason:x.reason};
  if (x.status === 'failed' && (x.reason==='host'||x.reason==='threat'||x.reason==='feed'||x.reason==='render'||x.reason==='content')) return {status:'failed',reason:x.reason};
  if (x.status === 'retry') return {status:'retry'};
  if (x.status === 'ok' && typeof x.title === 'string' && x.title.length <= 180 &&
      typeof x.heading === 'string' && x.heading.length <= 180 && typeof x.excerpt === 'string' && x.excerpt.length <= 400) {
    const textComparison=parseTextComparison(x.textComparison);
    if (x.textComparison!==undefined && (!textComparison || x.tenders!==undefined || x.opportunities!==undefined ||
        x.needsScript===true || (textComparison.matches===0)!==(x.excerpt===''))) return {status:'failed',reason:'content'};
    const items=x.opportunities;
    const tenders=x.tenders;
    if (tenders!==undefined && !validTenders(tenders)) return {status:'failed',reason:'content'};
    if (items!==undefined && !validOpportunities(items)) return {status:'failed'};
    return {status:'ok',
      ...(tenders?{tenders:tenders.map(({reference,notice,url})=>({reference,notice,url}))}:{}),
      ...(items?{opportunities:items.map(({id,name,reference,closes})=>({id,name,reference,closes}))}:{}),
      ...(textComparison?{textComparison}:{}),
      ...(x.needsScript===true?{needsScript:true}:{}),
      title:x.title,heading:x.heading,excerpt:x.excerpt,
      ...(typeof x.missingFragments==='number' && Number.isInteger(x.missingFragments) && x.missingFragments>=0 &&
        x.missingFragments<=500 ? {missingFragments:x.missingFragments}:{}),
      ...(Array.isArray(x.links) ? {links:x.links.slice(0,30).filter(v=>typeof v==='string' && v.length<=1024)} : {})};
  }
  return {status:'failed'};
}
