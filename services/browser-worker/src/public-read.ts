import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { BlockList, isIPv4 } from 'node:net';
import { chromium, type Browser } from 'playwright';
import { isAllowed } from './egress';

const blocked = new BlockList();
for (const cidr of [
  '0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16','172.16.0.0/12',
  '192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16','198.18.0.0/15',
  '198.51.100.0/24','203.0.113.0/24','224.0.0.0/4','240.0.0.0/4','168.63.129.16/32',
]) {
  const [ip,bits] = cidr.split('/');
  blocked.addSubnet(ip,Number(bits));
}
export function publicAddress(ip:string) {
  return isIPv4(ip) && !blocked.check(ip);
}

// Pin the validated address while retaining normal TLS hostname verification.
// One anonymous document GET, no redirect following, cookies or subrequests.
async function download(url: URL, signal:AbortSignal) {
  const {address} = await lookup(url.hostname,{family:4});
  if (!publicAddress(address)) return {status:'failed'} as const;
  return new Promise<{status:'html';html:string}|{status:'waiting';reason:'login'|'redirect'}|{status:'retry'|'failed'}>((resolve,reject) => {
    const request = get(url,{signal,agent:false,family:4,lookup:(_host,_options,done)=>done(null,address,4),
      headers:{Accept:'text/html','Accept-Encoding':'identity'}},response=>{
      const status = response.statusCode ?? 0;
      response.on('error',reject);
      if (status !== 200 || !/^text\/html\b/i.test(response.headers['content-type'] ?? '')) {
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
      response.on('end',()=>resolve({status:'html',html:Buffer.concat(chunks).toString('utf8')}));
    });
    request.on('error',reject);
  });
}

// Render the downloaded HTML with no access to the network or an existing
// session. Never execute page scripts or feed page output into an action loop.
export async function extract(browser:Browser, html:string, term:string, base?:string, checkFragments=false) {
  const context=await browser.newContext({javaScriptEnabled:false,acceptDownloads:false,serviceWorkers:'block',offline:true});
  try {
    await context.route('**/*',route=>route.abort());
    const page=await context.newPage();
    await page.setContent(html,{waitUntil:'domcontentloaded',timeout:5000});
    if (await page.locator('input[type=password],input[autocomplete=one-time-code]').count()) {
      return {status:'waiting',reason:'login'};
    }
    return await page.evaluate(({phrase,base,checkFragments})=>{
      const clean=(s:string,n:number)=>s.replace(/\s+/g,' ').trim().slice(0,n);
      const title=clean(document.title,180);
      const heading=clean(document.querySelector('h1')?.innerText || '',180);
      const text=clean(document.body.innerText,100_000);
      const index=phrase ? text.toLowerCase().indexOf(phrase.toLowerCase()) : 0;
      const excerpt=index<0 ? '' : text.slice(Math.max(0,index-90),Math.max(0,index-90)+400);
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
      return !text ? {status:'failed' as const} : {status:'ok' as const,title,heading,excerpt,...(missingFragments===undefined?{}:{missingFragments}),...(base?{links:[...links]}:{})};
    },{phrase:term,base,checkFragments});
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

export async function publicRead(body:Record<string,unknown>, allowlist:string[], disconnected:AbortSignal) {
  const {nonce,term,url:target}=body;
  if (typeof nonce!=='string' || !/^[\da-f-]{36}$/.test(nonce) || typeof target!=='string' ||
      typeof term!=='string' || term.length>80 || target.length>1024 || /[?#@\\\s]/.test(target)) throw Error();
  const url=new URL(target);
  if (url.protocol!=='https:' || url.port || url.href!==target ||
      !publicHostAllowed(url.hostname,allowlist) || process.env.DEBUG || process.env.PWDEBUG) return {nonce,status:'failed'};
  const signal=AbortSignal.any([disconnected,AbortSignal.timeout(20000)]);
  let browser:Browser|undefined;
  const close=()=>{ void browser?.close().catch(()=>{}); };
  try {
    const response=await download(url,signal);
    if (response.status!=='html') return {nonce,...response};
    signal.throwIfAborted();
    browser=await chromium.launch({headless:true,chromiumSandbox:true,timeout:8000,env:{HOME:'/tmp'}});
    signal.addEventListener('abort',close,{once:true});
    signal.throwIfAborted();
    return {nonce,...await extract(browser,response.html,term,body.discover===true ? target : undefined,body.checkFragments===true)};
  } catch { return {nonce,status:'retry'}; }
  finally {
    signal.removeEventListener('abort',close);
    await browser?.close().catch(()=>{});
  }
}
