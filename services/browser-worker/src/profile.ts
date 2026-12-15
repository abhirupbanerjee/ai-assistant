import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { BrowserContext, Route } from 'playwright';
import { isAllowed } from './egress';

export type Binding = {
  id:string; user:number; org:number|null; origin:string; until:number;
};
type Cookies=Awaited<ReturnType<BrowserContext['cookies']>>;

export function profilesReady() {
  const secret=process.env.BROWSER_PROFILE_SECRET;
  const key=process.env.BROWSER_PROFILE_KEY;
  return !!secret && secret.length>=32 && secret!==process.env.BROWSER_WORKER_SHARED_SECRET &&
    !!key && /^[0-9a-f]{64}$/i.test(key) && key!==secret && key!==process.env.BROWSER_WORKER_SHARED_SECRET &&
    !process.env.DEBUG && !process.env.PWDEBUG;
}

export function binding(input:unknown,domains:string[]):Binding {
  const b=input as Binding;
  const positive=(n:unknown)=>Number.isSafeInteger(n) && Number(n)>0;
  if (!profilesReady() || !b || typeof b.id!=='string' || !/^[a-f0-9-]{36}$/.test(b.id) ||
      !positive(b.user) || (b.org!==null && !positive(b.org)) || typeof b.origin!=='string' ||
      !positive(b.until) || b.until<=Date.now() || b.until>Date.now()+7*86400000+60000) throw Error('Invalid profile');
  const url=new URL(b.origin);
  if (url.protocol!=='https:' || url.port || url.origin!==b.origin || !isAllowed(url,domains) ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(url.hostname) || /\.(local|internal|localhost)$/.test(url.hostname)) {
    throw Error('Site unavailable');
  }
  return {id:b.id,user:b.user,org:b.org,origin:b.origin,until:b.until};
}

function aad(b:Binding) {
  if (b.until<=Date.now() || !profilesReady()) throw Error('Profile unavailable');
  return Buffer.from(JSON.stringify(['browser-profile-v1',b.id,b.user,b.org,b.origin,b.until]));
}

// Only explicitly persistent, secure, HTTP-only host cookies are eligible.
// No session cookies, parent domains, local storage, forms or browser files.
function eligible(cookies:Cookies,b:Binding) {
  const host=new URL(b.origin).hostname;
  const valid=cookies.filter(c=>c.secure && c.httpOnly && c.domain===host &&
    !c.partitionKey && c.expires>Date.now()/1000);
  if (!valid.length) throw Error('No eligible sign-in');
  return valid;
}

export async function seal(context:BrowserContext,b:Binding) {
  const data=Buffer.from(JSON.stringify(eligible(await context.cookies(),b)));
  if (data.length>128*1024) throw Error('Profile too large');
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',Buffer.from(process.env.BROWSER_PROFILE_KEY!,'hex'),iv);
  cipher.setAAD(aad(b));
  const encrypted=Buffer.concat([cipher.update(data),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64');
}

export function restore(value:unknown,b:Binding) {
  if (typeof value!=='string' || value.length>180000) throw Error('Profile unavailable');
  const bytes=Buffer.from(value,'base64');
  const cipher=createDecipheriv('aes-256-gcm',Buffer.from(process.env.BROWSER_PROFILE_KEY!,'hex'),bytes.subarray(0,12));
  cipher.setAAD(aad(b));
  cipher.setAuthTag(bytes.subarray(12,28));
  const data=Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]);
  return eligible(JSON.parse(data.toString('utf8')),b);
}

export function matches(value:string,profile:Binding) {
  try {
    const url=new URL(value);
    return profile.until>Date.now() && url.protocol==='https:' && url.origin===profile.origin &&
      !url.username && !url.password;
  } catch { return false; }
}

// Keep redirects under the same origin policy. Playwright's default route
// continuation only intercepts the first URL of a redirect chain.
export function profileGuard(b:Binding) {
  return async (route:Route)=>{
    try {
      const target=route.request().url();
      if (!matches(target,b)) throw Error();
      const response=await route.fetch({maxRedirects:0,timeout:15000});
      try {
        const location=response.headers()['location'];
        if (location && !matches(new URL(location,target).href,b)) throw Error();
        if (!matches(response.url(),b)) throw Error();
        await route.fulfill({response});
      } finally { await response.dispose(); }
    } catch { await route.abort('blockedbyclient').catch(()=>{}); }
  };
}
