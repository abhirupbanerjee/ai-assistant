import {randomUUID} from 'node:crypto';
import {sql,type Kysely} from 'kysely';
import type {DB} from '../db/db-types';
import {createBrowserSession,terminateBrowserSession} from '../db/compat/browser-sessions';
import {audit,policy} from '../browser/policy';
import {adapter} from '../browser/providers';
import {BrowserPolicyError,permittedOrigin,webUrl} from '../browser/routing';
import {SiteError} from '../site-hosting/policy';
import {devAccess} from './service';
import {createWebsite} from './website-storage';

type Scope=Awaited<ReturnType<typeof devAccess>>;
async function reference(user:number,scope:Scope,value:string) {
  const url=webUrl(value);
  if (value.length>2048 || url.protocol!=='https:' || url.port || url.search || url.hash)
    throw new SiteError('Use a public HTTPS address without a port, query or fragment.');
  const access=await policy(user,null,'cloud');
  if (!access.images || access.organizationId!==scope.org || access.revision!==scope.policyRevision)
    throw new SiteError('Reference capture unavailable.',403);
  access.origin(url.href);
  permittedOrigin(url.href,access.domains);
  const ttl=Math.min(60000,Number(access.config.sessionTtlMinutes??1)*60000);
  const record=await createBrowserSession({userId:user,organizationId:scope.org,policyRevision:access.revision,
    provider:'cloud',allowlist:[url.hostname],expiresInMs:ttl,routeReason:'Dev website reference'});
  let client:ReturnType<typeof adapter>|undefined;
  const started=Date.now();
  try {
    client=adapter({...access,publicWeb:undefined,domains:[url.hostname],config:{...access.config,readOnly:true,fileTransfers:false}},record);
    await client.initialize(ttl);
    const result=await client.execute({type:'navigate',url:url.href},true);
    const image=result.observation?.screenshotDataUrl;
    if (!result.success || result.observation?.state!=='observing' || new URL(result.observation.url).origin!==url.origin ||
        !image || image.length>1500000 || !/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+=*$/.test(image))
      throw new SiteError('No eligible screenshot. Use an approved image instead.',409);
    await audit(access,'cloud','dev_reference','ok',record.sessionId,url.origin,started);
    return {image};
  } catch(e) {
    await audit(access,'cloud','dev_reference','failed',record.sessionId,undefined,started);
    throw e;
  } finally {
    await Promise.allSettled([client?.terminate(),terminateBrowserSession(record.sessionId,user)]);
  }
}

export async function websiteAction(db:Kysely<DB>,user:number,input:Record<string,unknown>) {
  const scope=await devAccess(db,user);
  const {action,context,approved,name,brief,html,slug,url}=input;
  if (!scope.websites || context!==scope.context || approved!==true)
    throw new SiteError('Check website access and refresh Dev.',403);
  if (action==='reference' && scope.references && typeof url==='string' &&
      Object.keys(input).every(k=>['context','action','approved','url'].includes(k))) {
    try {
      const result=await reference(user,scope,url);
      if ((await devAccess(db,user)).context!==context) throw new SiteError('Access changed.',403);
      return result;
    } catch(e) {
      if (e instanceof BrowserPolicyError) throw new SiteError('Check the approved host list and cloud browser limits.',403);
      throw e;
    }
  }
  if (action!=='create' || typeof name!=='string' || typeof brief!=='string' || typeof html!=='string' ||
      (slug!==undefined && typeof slug!=='string') || Object.keys(input).some(k=>!['context','action','approved','brief','name','html','slug'].includes(k)))
    throw new SiteError('Invalid website request.');
  const id=randomUUID();
  const log=(result:string)=>sql`INSERT INTO task_operations(actor,organization_id,target,operation,outcome)
    VALUES (${user},${scope.org},${id},'dev_website_create',${result})`.execute(db);
  await log('requested');
  try {
    const saved=await createWebsite(user,name,brief,html,slug);
    await log('completed');
    return {saved};
  } catch(error) {
    await log('unconfirmed');
    throw error;
  }
}
