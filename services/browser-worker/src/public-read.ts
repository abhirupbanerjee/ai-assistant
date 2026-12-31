import { checkThreat } from './champ-threats';
import { compareText, maxVisibleText } from './champ-text';
import { readTci, tciPortal } from './tci';
import { bonfireFeed, bonfireListings, isBonfirePortal } from './bonfire';
import { renderAllowed, renderPublic } from './champ-render';
import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { publicAddress, publicHost } from './public-network';
export {publicAddress} from './public-network';
import { chromium, type Browser } from 'playwright';
import { isAllowed } from './egress';

// Pin the validated address while retaining normal TLS hostname verification.
// One anonymous GET per call. Never forward cookies or follow redirects.
const formats={
  html:/^text\/html\b/i,
  data:/^application\/json\b/i,
  script:/^(?:application|text)\/(?:java|ecma)script\b/i,
  stylesheet:/^text\/css\b/i,
};
async function download(url: URL, signal:AbortSignal,kind:keyof typeof formats='html') {
  const {address} = await lookup(url.hostname,{family:4});
  if (!publicAddress(address)) return {status:'failed'} as const;
  return new Promise<{status:'html';html:string;contentType:string}|{status:'waiting';reason:'login'|'redirect'}|{status:'retry'|'failed'}>((resolve,reject) => {
    const request = get(url,{signal,agent:false,family:4,lookup:(_host,_options,done)=>done(null,address,4),
      headers:{Accept:kind==='html'?'text/html':kind==='data'?'application/json':'*/*','Accept-Encoding':'identity',
        ...(kind==='data'?{'X-Requested-With':'XMLHttpRequest'}:{})}},response=>{
      const status = response.statusCode ?? 0;
      response.on('error',reject);
      const contentType=(response.headers['content-type'] ?? '').split(';')[0].trim();
      if (status !== 200 || !formats[kind].test(contentType)) {
        response.destroy();
        if (status === 401 || status === 403) return resolve({status:'waiting',reason:'login'});
        if (status >= 300 && status < 400) return resolve({status:'waiting',reason:'redirect'});
        return resolve({status:status >= 500 || status === 429 || status === 408 ? 'retry':'failed'});
      }
      let bytes=0;
      const chunks:Buffer[]=[];
      response.on('data',(chunk:Buffer)=>{
        bytes+=chunk.length;
        if (bytes>2_000_000) { resolve({status:'failed'}); response.destroy(); }
        else chunks.push(chunk);
      });
      response.on('end',()=>resolve({status:'html',contentType,html:Buffer.concat(chunks).toString('utf8')}));
    });
    request.on('error',reject);
  });
}

// Render the downloaded HTML with no access to the network or an existing
// session. Never execute page scripts or feed page output into an action loop.
export async function extract(browser:Browser, html:string, term:string, base?:string, checkFragments=false, mode:'static'|'tci'|'text'='static') {
  const context=await browser.newContext({javaScriptEnabled:false,acceptDownloads:false,serviceWorkers:'block',offline:true});
  try {
    await context.route('**/*',route=>route.abort());
    const page=await context.newPage();
    await page.setContent(html,{waitUntil:'domcontentloaded',timeout:5000});
    if (await page.locator('input[type=password],input[autocomplete=one-time-code]').count()) {
      return {status:'waiting',reason:'login'} as const;
    }
    const listing=mode==='tci' ? await readTci(page,term) : undefined;
    if (listing && (listing.status==='failed' || !base)) return listing;
    const result=await page.evaluate(({phrase,base,checkFragments,full,limit})=>{
      const raw=document.body.innerText;
      const pageTitle=document.title;
      if (full && (raw.length>limit || pageTitle.length>limit)) return {status:'failed' as const,reason:'content' as const};
      const title=pageTitle.replace(/\s+/g,' ').trim().slice(0,180);
      const heading=(document.querySelector('h1')?.innerText || '').replace(/\s+/g,' ').trim().slice(0,180);
      // Only ordinary Chat and health checks use the legacy sample.
      const text=full ? raw.trim() : raw.replace(/\s+/g,' ').trim().slice(0,100_000);
      const needsScript=/\b(?:enable\s+javascript|javascript\s+(?:is\s+required|has\s+been\s+disabled)|requires\s+javascript|javascript,\s+which\s+has\s+been\s+disabled)\b/i.test(text) ||
        /^(loading|working|please wait)[.…\s]*$/i.test(text) || (!text && !!document.scripts.length);
      if (!text && !needsScript) return {status:'failed' as const};
      let excerpt='';
      if (!full || needsScript) {
        const index=phrase ? text.toLowerCase().indexOf(phrase.toLowerCase()) : 0;
        if (index>=0) excerpt=text.slice(Math.max(0,index-90),Math.max(0,index-90)+400);
      }
      // Passive signal only. Never request a destination or send its name back.
      let missingFragments:number|undefined;
      if (checkFragments && !document.querySelector('base')) {
        missingFragments=0;
        const named=new Set(Array.from(document.querySelectorAll('a[name]'),a=>a.getAttribute('name')));
        for (const anchor of Array.from(document.links).slice(0,500)) {
          const href=anchor.getAttribute('href');
          if (!href || !/^#[\w-]{1,80}$/.test(href)) continue;
          const id=href.slice(1);
          if (!document.getElementById(id) && !named.has(id) && id.toLowerCase()!=='top') missingFragments++;
        }
      }
      const links=new Set<string>();
      if (base) {
        const origin=new URL(base).origin;
        for (const anchor of Array.from(document.links).slice(0,500)) {
          const href=anchor.getAttribute('href');
          if (!href || /[?#@\\]/.test(href) || anchor.hasAttribute('download') || anchor.relList.contains('nofollow')) continue;
          try {
            const url:URL=new URL(href,base);
            if (url.origin===origin && url.href.length<=1024 && url.href!==base) links.add(url.href);
          } catch { /* malformed page link */ }
          if (links.size===30) break;
        }
      }
      return {
        status:'ok' as const,title,heading,excerpt,
        ...(full && !needsScript ? {content:{raw,title:pageTitle}} : {}),
        ...(needsScript?{needsScript:true}:{}),
        ...(missingFragments===undefined?{}:{missingFragments}),
        ...(base?{links:[...links]}:{}),
      };
    },{phrase:term,base,checkFragments,full:mode==='text',limit:maxVisibleText});
    if (result.status!=='ok') return result;
    const {content,...evidence}=result;
    if (listing) return {...listing,links:result.links};
    if (!content) return evidence;
    const comparison=compareText(content.raw,content.title,term,'static');
    return comparison ? {...evidence,...comparison} : {status:'failed',reason:'content'} as const;
  } finally { await context.close(); }
}

/** Check policy only. No DNS lookup, navigation or disclosure of the worker list. */
export function publicHostAllowed(host: string, allowlist: string[]) {
  if (host.length > 253 || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host)) return false;
  try {
    const url = new URL('https://' + host);
    return url.hostname === host && isAllowed(url, allowlist);
  } catch { return false; }
}

// Same policy as src/lib/task-runs/champ-urls.ts in the app build.
export function navigationQuery(search:string) {
  const keys=new Set<string>();
  return !search || search.slice(1).split('&').every(part=>{
    const match=/^(tab|category|lang|page)=([a-zA-Z0-9_-]{1,64})$/.exec(part);
    if(!match || keys.has(match[1])) return false;
    keys.add(match[1]);
    return match[1]!=='page'||/^\d{1,6}$/.test(match[2]);
  });
}

export { publicHost as champHostAllowed } from './public-network';

// Legacy requests retain their allowlist. The two new authenticated endpoints
// share domain filtering but keep separate reader and query contracts.
export async function publicRead(body:Record<string,unknown>, allowlist:string[], disconnected:AbortSignal, endpoint: boolean | 'chat' = false) {
  const {nonce,term,url:target}=body;
  if (typeof nonce!=='string' || !/^[\da-f-]{36}$/.test(nonce) || typeof target!=='string' ||
      typeof term!=='string' || term.length>80 || target.length>1024 || /[#@\\\s]/.test(target)) throw Error();
  const url=new URL(target);
  const tci=body.reader==='tci';
  if (tci && target!==tciPortal) return {nonce,status:'failed',reason:'content'};
  const linked=body.reader==='linked';
  const champ=tci||body.reader==='text'||linked||body.reader==='static'||body.reader==='bonfire'||body.reader==='rendered';
  if (endpoint === 'chat' && (body.reader !== undefined || body.discover || body.checkFragments)) throw Error();
  if(target.includes('?') && (linked || !champ || !url.search || !navigationQuery(url.search))) throw Error();
  if (url.protocol!=='https:' || url.port || url.href!==target ||
      process.env.DEBUG || process.env.PWDEBUG) return {nonce,status:'failed'};
  if (endpoint) {
    if ((endpoint === true && !champ) || (body.threatFeed !== undefined && typeof body.threatFeed !== 'boolean')) throw Error();
    if (!publicHost(url.hostname)) return {nonce,status:'failed',reason:'host'};
    if (body.threatFeed !== false) {
      const reason = await checkThreat(url.hostname);
      if (reason) return {nonce,status:'failed',reason};
      disconnected.throwIfAborted();
    }
  } else {
    if(!publicHostAllowed(url.hostname,allowlist)) return {nonce,status:'failed',...(champ?{reason:'host'}:{})};
    if(body.reader==='rendered' && !renderAllowed(url)) return {nonce,status:'failed',reason:'render'};
  }
  const signal=AbortSignal.any([disconnected,AbortSignal.timeout(20000)]);
  let browser:Browser|undefined;
  const close=()=>{ void browser?.close().catch(()=>{}); };
  try {
    if(body.reader==='bonfire') {
      if(!isBonfirePortal(url)) return {nonce,status:'failed'};
      const feed=await download(new URL(bonfireFeed,url),signal,'data');
      if(feed.status!=='html') return {nonce,...feed};
      return {nonce,...bonfireListings(feed.html,term)};
    }
    const response=await download(url,signal);
    if (response.status!=='html') return {nonce,...response};
    signal.throwIfAborted();
    browser=await chromium.launch({headless:true,chromiumSandbox:true,timeout:8000,env:{HOME:'/tmp'}});
    signal.addEventListener('abort',close,{once:true});
    if (signal.aborted) { close(); signal.throwIfAborted(); }
    if(body.reader==='rendered') return {nonce,...await renderPublic(browser,url,response.html,term,async(resource,kind)=>{
      const result=await download(resource,signal,kind);
      return result.status==='html'?{body:result.html,contentType:result.contentType}:undefined;
    })};
    const result=await extract(browser,response.html,term,body.discover===true ? target : undefined,body.checkFragments===true,
      tci?'tci':linked||body.reader==='text'?'text':'static');
    if(!champ && result.status==='ok' && 'needsScript' in result && result.needsScript && !result.excerpt && !term) return {nonce,status:'failed'};
    return {nonce,...result};
  } catch { return {nonce,status:'retry'}; }
  finally {
    signal.removeEventListener('abort',close);
    await browser?.close().catch(()=>{});
  }
}
