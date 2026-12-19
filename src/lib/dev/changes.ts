import {createHash,createHmac,randomUUID} from 'node:crypto';
import {sql,type Kysely} from 'kysely';
import type {DB} from '../db/db-types';
import {SiteError} from '../site-hosting/policy';
import {buildConnectorIdentityHeaders} from '../connector-identity';
import {safeDecrypt} from '../encryption';
import {devAccess,review,type Grant} from './service';
import {describe} from './review';

const steps=['apply','branch','commit','push','pull','merge','deploy'];
type Receipt={branch:string;commit?:string;pull?:number;merged?:string;deployment?:number};
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const invalid=()=>new SiteError('Approval expired or project changed. Review the file again.',409);
const denied=()=>new SiteError('This change is unavailable under the current Dev policy.',403);

export async function dispatch(grant:Grant,job:object,id:string):Promise<Partial<Receipt>> {
  const token=grant.credential?safeDecrypt(grant.credential):process.env.GITHUB_CONNECTOR_BEARER_TOKEN;
  const key=process.env.DEV_GITHUB_SECRET;
  const identity=buildConnectorIdentityHeaders(grant.email);
  if (!identity['X-Connector-User-Sig'] || !token || !key || key.length<32) throw denied();
  const body={id,until:Date.now()+20000,job};
  const signature=createHmac('sha256',key).update(JSON.stringify([grant.email,body])).digest('hex');
  const res=await fetch('http://github-connector:8091/dev-changes',{method:'POST',redirect:'error',cache:'no-store',
    signal:AbortSignal.timeout(32000),headers:{...identity,authorization:'Bearer '+token,
      'Content-Type':'application/json','X-Dev-Signature':signature},body:JSON.stringify(body)});
  if (!res.ok) throw new SiteError('GitHub action unconfirmed. Check the repository before starting again.',409);
  return res.json();
}

// Only opaque, single-use continuations and provider receipts persist. The
// browser must resubmit the exact reviewed bytes for each separate decision.
export async function changeStep(db:Kysely<DB>,user:number,input:Record<string,unknown>):Promise<Partial<Receipt> & {next?:string;id?:string;saved?:{site:string;slug:string;version:number;revision:string}}> {
  const {step,id,context,path,head,base,site,repo,page,draft,original,name,target,approved,version}=input;
  const scope=await devAccess(db,user);
  if (!scope.changes || scope.context!==context || approved!==true || typeof step!=='string' ||
      (!steps.includes(step) && step!=='website') || typeof path!=='string' || typeof head!=='string' ||
      typeof draft!=='string' || !draft || Buffer.byteLength(draft)>131072 ||
      draft.includes('\0') || Buffer.from(draft).toString()!==draft || typeof original!=='string' ||
      typeof name!=='string' || typeof target!=='string' || (site===undefined)===(repo===undefined) ||
      Object.keys(input).some(k=>!['step','id','context','path','head','base','site','repo','page',
        'draft','original','name','target','approved','version'].includes(k))) throw denied();
  if (repo!==undefined && (base!==null || !Number.isSafeInteger(repo))) throw denied();
  const remote=!!(scope.git && scope.github && repo && process.env.DEV_GITHUB_REPOSITORIES?.split(',')
    .some(s=>s.trim()===String(repo)) && /^[\w-][\w./ -]{0,499}$/.test(path) &&
    !path.split('/').some(part=>!part || part.startsWith('.')) && /^[\w-][\w.-]{0,99}$/.test(target));
  const website=scope.websites && typeof site==='string' && typeof version==='number' && Number.isSafeInteger(version);
  if (step==='website' ? !website : step!=='apply' && !remote) throw denied();
  const fingerprint=hash(JSON.stringify([context,site,version,repo,page,name,target,head,base,path,original,draft]));
  const requestId=randomUUID();
  let receipt:Receipt={branch:remote?'dev-change-'+requestId.replaceAll('-','').slice(0,24):''};
  if (step!=='apply') {
    if (typeof id!=='string' || !/^[a-f0-9-]{36}$/.test(id)) throw invalid();
    const {rows:[row]}=await sql<{receipt:Receipt}>`DELETE FROM dev_change_steps WHERE id=${id}
      AND user_id=${user} AND fingerprint=${fingerprint} AND step=${step}
      AND expires_at>clock_timestamp() RETURNING receipt`.execute(db);
    if (!row) throw invalid();
    receipt=row.receipt;
  }
  const audit=(outcome:string)=>sql`INSERT INTO task_operations(actor,organization_id,target,operation,outcome)
    VALUES (${user},${scope.org},${requestId},${'dev_change_'+step},${outcome})`.execute(db);
  const file=await review(db,user,{action:'file',context,site,version,repo,page,path,head:step==='deploy'?receipt.merged:head,base});
  if (!('current' in file) || file.current===null || file.redacted ||
      (step==='deploy'?file.current!==draft:hash(file.current)!==original || draft===file.current) ||
      describe({...file,current:draft}).redacted) throw invalid();
  const fresh=await devAccess(db,user);
  if (fresh.context!==scope.context) throw denied();
  await audit('requested');
  try {
    if (step==='website') {
      if (!website || !fresh.websites) throw denied();
      const {reviseWebsite}=await import('./website-storage');
      const saved=await reviseWebsite(user,site,version,head,path,draft);
      await audit('completed');
      return {saved};
    }
    if (step!=='apply') {
      if (!fresh.github || !fresh.git) throw denied();
      const result=await dispatch(fresh.github,{step,repo,name,target,path,head,...(step==='commit'?{draft}:{}),...receipt},requestId);
      if (step==='commit') receipt.commit=result.commit;
      if (step==='pull') receipt.pull=result.pull;
      if (step==='merge') receipt.merged=result.merged;
      if (step==='deploy') receipt.deployment=result.deployment;
    }
    const next=website?'website':remote?steps[steps.indexOf(step)+1]:undefined;
    const ticket=next?randomUUID():undefined;
    if (next) await sql`INSERT INTO dev_change_steps(id,user_id,fingerprint,step,receipt,expires_at)
      VALUES (${ticket},${user},${fingerprint},${next},${JSON.stringify(receipt)}::jsonb,now()+interval '15 minutes')`.execute(db);
    await audit('completed');
    return {next,id:ticket,...(remote?receipt:{})};
  } catch(error) {
    await audit('unconfirmed');
    throw error;
  }
}
