import { canFlag, flagged } from './data-warning';
import { verificationGuide } from './text-hint';
import type { Frame, Story } from './storyboard';
import type { Message } from '@/types';
import { checkCitation, probeUrl } from '../tools/citation-health';
import { SlideProblem } from './problem';
import { capabilities } from './features';
import { preflight } from './preflight';

type Sources = Map<string,string>;

// Only successful public retrievals in this chat are eligible. Never probe a
// URL proposed by an author or one copied from a private document.
export function publicKey(value: string) {
  const u = probeUrl(value);
  if (!u || u.hostname.startsWith('preview--')) return;
  // Public record identifiers are part of the source. Keep the exact query,
  // including parameter order. Never probe uncited, signed or unknown queries.
  if (u.search) {
    const fields = [...u.searchParams];
    if (!fields.length || fields.length > 4 || fields.some(([key, id]) =>
      !/^(?:t|id|table|series|year|page|article|dataset|record|report)$/i.test(key) ||
      !/^[a-z0-9_.-]{1,64}$/i.test(id)) ||
      new Set(fields.map(([key]) => key.toLowerCase())).size !== fields.length) return;
    return u.href;
  }
  return u.href.replace(/\/$/,'');
}
export function presentationSources(history: Message[]) {
  const sources: Sources = new Map();
  const add = (url?:string, content?:string) => {
    if (typeof url !== 'string' || typeof content !== 'string' || !content.trim()) return;
    const key = publicKey(url);
    if (!key || (sources.size >= 160 && !sources.has(key))) return;
    if ((sources.get(key)?.length ?? 0) < content.length) sources.set(key,content.slice(0,12000));
  };
  for (const message of history.slice(-16).reverse()) {
    if (message.role !== 'assistant') continue;
    for (const s of message.sources ?? []) {
      if (s.documentName?.startsWith('[WEB] ') && !s.evidence && !s.browserObservation && !s.retrievalMethod)
        add(s.url, s.chunkText);
    }
  }
  function collect(raw: string) {
    try {
      const result = JSON.parse(raw);
      if (result?.error || result?.success === false) return;
      const hits = Array.isArray(result) ? result : result?.results;
      if (Array.isArray(hits)) for (const hit of hits)
        if (hit && !hit.error && hit.success !== false) add(hit.url, hit.content || hit.raw_content || hit.passage);
    } catch { /* Failed tools have no evidence. */ }
  }
  return { sources, collect };
}

// A country label can tell the writer which evidence to cite, but cannot add
// an unobserved URL to the evidence set. Keep these bindings in this turn only.
export function specialistSources() {
  const observed = presentationSources([]);
  const references = new Map<string, Set<string>>();
  function record(rows: Array<{title: string; url?: string}>) {
    for (const row of rows) {
      const label = typeof row?.title === 'string' && row.title.match(/^([\p{L} .’'-]{2,60})\s*\|/u)?.[1].trim();
      const key = typeof row?.url === 'string' && publicKey(row.url);
      if (!label || !key || !observed.sources.has(key) || key.length > 500) continue;
      const links = references.get(label) ?? new Set<string>();
      if (links.size < 3 && (references.size < 50 || references.has(label))) {
        links.add(key);
        references.set(label, links);
      }
    }
  }
  function bindings() {
    return [...references].flatMap(([country, links]) => [...links].map(url => [country, url]));
  }
  return { ...observed, record, bindings };
}

export function bindCountryNotes(slide: import('@/types/pptx-gen').SlideDefinition,
  sources: Sources, bindings: string[][]) {
  if (!bindings.length) return slide;
  const notes = slide.speakerNotes ?? '';
  const extra = new Set<string>();
  const tables = [slide.tableData, ...(slide.exhibit?.blocks ?? []).filter(b => b.kind === 'table')];
  for (const table of tables) {
    if (!table) continue;
    const column = table.headers.findIndex(h => /^(country|jurisdiction|country example)$/i.test(h.trim()));
    if (column < 0) continue;
    for (const row of table.rows) {
      const country = String(row[column] ?? '').split(/\s*[·:–(]/)[0].trim();
      const label = country.toLowerCase();
      if (!label || notes.split('\n').some(line => line.toLowerCase().includes(label) && /https?:\/\//i.test(line))) continue;
      for (const [name, url] of bindings) {
        if (label === name.toLowerCase() && sources.has(url)) extra.add(country + ' — ' + url);
      }
    }
  }
  if (!extra.size) return slide;
  return { ...slide, speakerNotes: [notes, ...extra].filter(Boolean).join('\n') };
}

export function urls(s: Frame) {
  const text = [s.evidence,s.speakerNotes,s.content,s.description,s.takeaway,JSON.stringify([s.tableData,s.exhibit?.blocks,s.processData,s.swimlaneData,s.chartData,s.stats]).replace(/["\\]/g,' '),...(s.claims ?? []).map(c => c.source)].join('\n');
  return [...new Set((text.match(/https?:\/\/[^\s<>"']+/gi) ?? []).map(u => u.replace(/[.,;:)\]]+$/, '')))];
}

const target = /\b(?:target(?:ed|s)?|planned|forecast|expected|aims?)\b/i;
const actual = /\b(?:distributed|issued|activated|achieved|completed|delivered)\b/i;
// Compare a number in the same short context as its qualifier. Never
// infer a replacement quantity from a similar-looking number.
export function statusConflict(text: string, source: string) {
  const clean = (s:string) => s.replace(/(\d),(?=\d{3}\b)/g,'$1').replace(/\s+/g,' ');
  const excerpt = clean(source);
  const contexts = (s:string) => {
    const map = new Map<string,string[]>();
    for (const match of s.matchAll(/\b\d{4,}\b/g)) {
      if (/^(19|20)\d\d$/.test(match[0])) continue;
      const values = map.get(match[0]) ?? [];
      values.push(s.slice(Math.max(0,match.index-36),match.index+match[0].length+46));
      map.set(match[0],values);
    }
    return map;
  };
  const cited = contexts(excerpt);
  for (const [key,claim] of contexts(clean(text))) {
    const seen = cited.get(key) ?? [];
    const only = (fragments:string[], a:RegExp,b:RegExp) => fragments.length>0 &&
      fragments.every(v=>a.test(v) && !b.test(v));
    if (only(claim,/\bactivated\b/i,/\bdistributed\b/i) && only(seen,/\bdistributed\b/i,/\bactivated\b/i)) return true;
    if ((only(claim,target,actual) && only(seen,actual,target)) ||
        (only(claim,actual,target) && only(seen,target,actual))) return true;
  }
  return false;
}

// A valid-looking URL can still be a transcription error. Do not request
// invented URLs or silently substitute the closest source for a fact.
function nearCitation(key:string, sources: Sources) {
  if (key.length<54 || sources.has(key)) return false;
  const split = key.lastIndexOf('/');
  if (key.length-split < 25) return false;
  for (const url of sources.keys()) {
    if (key.length!==url.length || !url.startsWith(key.slice(0,split+1))) continue;
    let changes = 0;
    for (let i=split+1; i<key.length && changes<2; i++) if (key[i]!==url[i]) changes++;
    if (changes===1) return true;
  }
  return false;
}

export function textOnlyFallback(request:string) {
  return /\b(?:no|without|avoid|exclude|omit|do not (?:add|include|use))\s+(?:any\s+)?(?:images?|icons?|pictures?|illustrations?)\b|\btext[- ]only\b/i.test(request);
}

// Licence terms should come from the project or a repository's licence
// file. A vendor comparison or a different library on the same slide cannot
// substantiate the licence of this component.
function unsupportedLicence(page:Frame,keys:string[],sources:Sources) {
  const labels = (text:string) => new Set(Array.from(text.matchAll(
    /\b(?:MIT|Apache(?:\s+License)?(?:,?\s+(?:Version|v))?\s*2(?:\.0)?|MPL\s*2(?:\.0)?|Mozilla Public License(?:,?\s+Version)?\s*2(?:\.0)?|A?GPL[- ]?v?3(?:\.0)?)\b/gi
  ),m=>m[0].toLowerCase().split(/[\s\d-]/)[0].replace(/^mozilla$/,'mpl')));
  const clean=(t:string)=>t.toLowerCase().replace(/[^a-z0-9]/g,'');
  const rows=[...(page.tableData?.rows ?? []),...(page.exhibit?.blocks ?? []).flatMap(b=>b.kind==='table'?b.rows:[])];
  const text=[page.title,page.content,page.description,page.takeaway,JSON.stringify(rows),JSON.stringify(page.exhibit?.blocks)].join(' ');
  if (!/\b(?:licen[cs]e|licensed|licen[cs]ing|open[- ]source|software)\b/i.test(text)) return false;
  const checks=rows.map(row=>row.join(' '));
  checks.push([page.title,page.content,page.description,page.takeaway,
    JSON.stringify(page.exhibit?.blocks.filter(b=>b.kind!=='table'))].join(' '));
  for(const line of checks) for(const licence of labels(line)){
    if (licence==='mit' && !/\b(?:licen[cs]e|open[- ]source|software)\b/i.test(text)) continue;
    const words=clean(line);
    const matches=keys.some(key=>{
      const {hostname,pathname}=new URL(key);
      const parts=pathname.split('/').filter(Boolean);
      const repo=/^(?:github\.com|gitlab\.com|raw\.githubusercontent\.com)$/.test(hostname);
      const name=clean(repo?parts[1]??'':hostname.split('.').at(-2)??'');
      if(name.length<4 || !words.includes(name) || !/licen[cs]e|copying/i.test(pathname))return false;
      const found=labels(sources.get(key)??'');
      return found.size===1 && found.has(licence);
    });
    if(!matches)return true;
  }
  return false;
}

// Bind supporting passages to each version of the physical pages. A later
// page citing the same source must not overwrite an earlier page's evidence.
export function relevantPassage(excerpt: string, visible: string, limit = 2) {
  const words = (v: string) => v.toLowerCase().match(/[\p{L}\d-]{4,}|\d+%?/gu) ?? [];
  const terms = new Set(words(visible.replace(/https?:\/\/[^"\s]+/g, '')));
  const windows = excerpt.match(/[\s\S]{1,560}/g) ?? [];
  const scores = windows.map((value, i) => {
    const hits = [...new Set(words(value))].filter(t => terms.has(t));
    return {value, i, score: hits.reduce((n,t) => n + (/^\d/.test(t) ? 3 : 1), 0)};
  });
  return scores.sort((a,b) => b.score-a.score).slice(0,limit).sort((a,b)=>a.i-b.i).map(t => t.value).join(' … ');
}

export function reviewerEvidence(pages: Frame[], sources: Sources) {
  const citations = new Map<string, Set<string>>();
  for (const page of pages) {
    const visible = JSON.stringify([page.title,page.content,page.description,page.takeaway,
      page.tableData,page.stats,page.exhibit?.blocks,page.processData,page.swimlaneData,page.speakerNotes,page.claims]);
    for (const raw of urls(page)) {
      const key = publicKey(raw);
      if (!key || !sources.has(key)) continue;
      const values = citations.get(key) ?? new Set<string>();
      values.add(relevantPassage(sources.get(key)!, visible));
      citations.set(key, values);
    }
  }
  return [...citations].flatMap(([url, values]) => [...values].map(text => [url,text]));
}

export async function checkResearch(pages: Frame[], sources: Sources, probe = checkCitation) {
  const problems = new Map<number,string>();
  const pending = new Set<string>();
  const signal = AbortSignal.timeout(4500);
  const matches = pages.map((p,i) => {
    const links = urls(p);
    const tables = [p.tableData, ...(p.exhibit?.blocks ?? []).filter(b => b.kind === 'table')];
    const comparison = tables.some(t => t && /\b(country|countries|jurisdiction|country example)\b/i.test(t.headers.join(' ')));
    if (sources.size && comparison && !links.length && !p.evidence && !p.claims?.some(c=>c.source) &&
        !/\b(?:p\.|page|section|annex)\s*\d|\b(?:illustrative|fictional|hypothetical)\b/i.test(p.speakerNotes ?? ''))
      problems.set(i,'Add the primary sources for this comparison, with a URL or document locator for each country.');
    const keys = links.flatMap(raw=>{
      const key = publicKey(raw);
      if (!key) return [];
      if (!sources.has(key)) {
        if (nearCitation(key,sources))
          problems.set(i,'Verify the full URL against the retrieved source before presenting this slide. The addresses differ.');
        return [];
      }
      if (pending.size < 80) pending.add(key);
      return [key];
    });
    if(sources.size && unsupportedLicence(p,keys,sources))
      problems.set(i,'Check each software licence against the project’s own licence page or repository before presenting this comparison.');
    return keys;
  });
  const stale = new Set<string>();
  const queue = [...pending];
  await Promise.all(Array.from({length:5}, async () => {
    while (!signal.aborted && queue.length) {
      const url = queue.shift()!;
      if (await probe(url,signal) === 'stale') stale.add(url);
    }
  }));
  matches.forEach((keys,i)=>{
    const p = pages[i];
    const visible = JSON.stringify([p.title,p.content,p.description,p.takeaway,p.tableData,p.stats,p.exhibit?.blocks,p.processData,p.swimlaneData,p.speakerNotes,p.claims]).replace(/https?:\/\/[^"\\\s]+/g,'');
    const countries = [...(p.tableData ? [p.tableData] : []), ...(p.exhibit?.blocks ?? []).filter(b => b.kind === 'table')]
      .flatMap(table => {
        const column = table.headers.findIndex(v => /\b(country|countries|jurisdiction)\b/i.test(v));
        return column < 0 ? [] : table.rows.map(row => String(row[column] ?? '').trim().toLowerCase().split(/\s*[·:–(]/)[0]);
      });
    if (sources.size && countries.length && keys.length && countries.some(country=>{
      return country.length>2 && !keys.some(k=>[sources.get(k),k].join(' ').toLowerCase().includes(country)) &&
        !(p.speakerNotes??'').split('\n').some(s=>s.toLowerCase().includes(country)&&keys.some(u=>s.includes(u)));
    })) problems.set(i,'Match every country comparison to a retrieved source or a labelled document reference.');
    for (const url of keys) {
      const excerpt = sources.get(url)!;
      if (stale.has(url)) {
        problems.set(i,'Replace the unavailable citation with a verified source before using these claims.');
      } else if (statusConflict(visible,excerpt)) {
        problems.set(i,'Verify whether the cited figure is a target or a reported result before using it.');
      }
    }
  });
  return {problems, excerpts:reviewerEvidence(pages,sources).filter(([url])=>!stale.has(url)),matches,stale};
}

// Fail closed for deck-wide validation, navigation, mandatory visible text,
// image operations and unlocalized errors. Never bypass evidence validation by
// reusing a rejected statement in the hint or its notes.
export function prepareExport(input: Story, auto: boolean) {
  const slides = input.slides.slice();
  const held = new Map<number,string>();
  function hold(index:number, advice:string) {
    const p = slides[index];
    if (!capabilities.repair || !p || held.has(index) || p.capture || p.imagePrompt || p.type==='image' || p.exhibit?.required?.length ||
        p.agendaData || p.chartLinks?.length || p.exhibit?.blocks.some(b => 'items' in b && b.items.some(x=>x.slide!=null)) ||
        held.size>=8 || held.size+1>=slides.length) return false;
    slides[index] = {type:'content',title:'Verification required',...verificationGuide(input,advice,p),jump:p.jump};
    held.set(index,advice);
    return true;
  }
  function build() {
    for (;;) {
      try { return preflight({...input,slides},auto,true); }
      catch (error) {
        if (!(error instanceof SlideProblem) || error.code!=='INVALID_INPUT' || !error.slide) throw error;
        const advice = error.field==='workflow'
          ? 'Confirm the workflow steps, lanes and branch outcomes before drawing this process.'
          : /\.refs\[/.test(error.field)
          ? 'Reconcile the displayed figures and statements with the source evidence before presenting this slide.'
          : undefined;
        if (!advice || !error.affected.every(n=>hold(n-1,advice))) throw error;
      }
    }
  }
  // Only a data slide that already passed structural preflight can keep its
  // values. Invalid references and malformed diagrams still use the hold path.
  const warned = new Set<number>();
  function flagData(index: number) {
    if (held.has(index) || !canFlag(slides[index])) return false;
    slides[index] = flagged({...slides[index], speakerNotes:undefined});
    warned.add(index);
    return true;
  }
  return {build,held,hold,flagData,warned};
}
