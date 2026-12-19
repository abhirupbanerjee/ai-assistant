import {createHmac,timingSafeEqual} from 'node:crypto';
import type {AppConfig} from './config';
import {authHeaders,resolveAuth} from './ops';
import {invalidateUserToken} from './vault';
import {ReviewError} from './review';

import {handover,allowedCreator} from './handover';
type Request=(path:string,method?:'POST'|'PATCH'|'PUT',body?:object)=>Promise<unknown>;
type Job={
  repo:number;name:string;head:string;path:string;draft:string;step:string;
  branch:string;commit?:string;pull?:number;merged?:string;target:string;
};
const sha=(v:unknown):v is string=>typeof v==='string' && /^[0-9a-f]{40}$/.test(v);
const stale=():never=>{throw new ReviewError(409);};
const spent=new Map<string,number>();

// Require a separate, short-lived signature over the exact operation. The
// normal connector headers alone never authorize a Dev write.
export function verifyChange(user:string,body:unknown,signature:unknown) {
  const key=process.env.DEV_GITHUB_SECRET;
  if (!key || key.length<32 || typeof signature!=='string' || !/^[a-f0-9]{64}$/.test(signature)
    || !body || typeof body!=='object') throw new ReviewError(403);
  const expected=createHmac('sha256',key).update(JSON.stringify([user,body])).digest();
  if (!timingSafeEqual(expected,Buffer.from(signature,'hex'))) throw new ReviewError(403);
  const {id,until,job}=body as {id:string;until:number;job:Job};
  const now=Date.now();
  for (const [k,v] of spent) if (v<=now) spent.delete(k);
  if (!Number.isSafeInteger(until) || until<=now || until>now+30000 || !/^[a-f0-9-]{36}$/.test(id) ||
      spent.has(id) || spent.size>=1000 || !Number.isSafeInteger(job?.repo) ||
      !(job.step==='handover'&&job.repo===0&&typeof job.name==='string'&&allowedCreator(job.name)) &&
      !process.env.DEV_GITHUB_REPOSITORIES?.split(',').map(s=>s.trim()).includes(String(job.repo)))
    throw new ReviewError(403);
  spent.set(id,until);
  return job;
}

export async function changeRequest(cfg:AppConfig,user:string,body:unknown,signature:unknown) {
  const job=verifyChange(user,body,signature);
  invalidateUserToken(user,'github');
  const auth=await resolveAuth(cfg,user);
  if (!auth.ok || !auth.data) throw new ReviewError(403);
  const headers={...authHeaders(auth.data.token),'Content-Type':'application/json'};
  const signal=AbortSignal.timeout(Math.min(cfg.githubTimeoutMs,30000));
  const send:Request=async(path,method,data)=>{
    const response=await fetch('https://api.github.com'+path,{headers,method:method ?? 'GET',
      body:data && JSON.stringify(data),redirect:'error',signal});
    if (!response.ok || !response.body) throw new ReviewError(response.status===403?403:409);
    const chunks:Uint8Array[]=[];
    const reader=response.body.getReader();
    let size=0;
    while (true) {
      const chunk=await reader.read();
      if (chunk.done) break;
      if ((size+=chunk.value.length)>8388608) {await reader.cancel();throw new ReviewError(413);}
      chunks.push(chunk.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString());
  };
  if(job.step==='handover')return handover(job as unknown as Parameters<typeof handover>[0],send);
  return change(job,send);
}

export async function change(job:Job,send:Request) {
  const {repo,name,head,path,draft,step,branch,commit,pull,merged,target}=job;
  if (!Number.isSafeInteger(repo) || !sha(head) || !/^dev-change-[a-f0-9]{24}$/.test(branch) ||
      !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,99}$/.test(target) || target===branch ||
      !/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(name) || /\/\.{1,2}$/.test(name) ||
      !/^[\w-][\w./ -]{0,499}$/.test(path) || path.split('/').some(x=>!x || x.startsWith('.')) ||
      (step==='commit' && (typeof draft!=='string' || !draft || Buffer.byteLength(draft)>131072))) throw new ReviewError(400);
  const root='/repos/'+name;
  const info=await send(root) as {id:number;full_name:string;default_branch:string;permissions?:{push:boolean}};
  if (info.id!==repo || info.full_name!==name || info.default_branch!==target || !info.permissions?.push)
    throw new ReviewError(403);
  const ref=async (name:string)=>{
    const result=await send(root+'/git/ref/heads/'+name) as {ref:string;object:{sha:string}};
    if (result.ref!=='refs/heads/'+name || !sha(result.object.sha)) return stale();
    return result.object.sha;
  };
  if (step==='deploy') {
    if (!sha(merged) || await ref(target)!==merged) return stale();
    const result=await send(root+'/deployments','POST',{ref:merged,environment:'staging',
      production_environment:false,auto_merge:false,description:'Approved Dev staging request'}) as {id:number};
    if (!Number.isSafeInteger(result.id)) return stale();
    return {deployment:result.id};
  }
  if (await ref(target)!==head) return stale();
  if (step==='branch') {
    const result=await send(root+'/git/refs','POST',{ref:'refs/heads/'+branch,sha:head}) as {object:{sha:string}};
    if (result.object.sha!==head) return stale();
    return {};
  }
  if (await ref(branch)!==(['commit','push'].includes(step)?head:commit)) return stale();
  if (step==='commit') {
    const parent=await send(root+'/git/commits/'+head) as {tree:{sha:string}};
    if (!sha(parent.tree.sha)) return stale();
    const tree=await send(root+'/git/trees/'+parent.tree.sha+'?recursive=1') as {
      truncated:boolean;tree:{path:string;type:string;mode:string}[]};
    const file=tree.tree.find(f=>f.path===path);
    if (tree.truncated || file?.type!=='blob' || !/^100(644|755)$/.test(file.mode)) return stale();
    const updated=await send(root+'/git/trees','POST',{base_tree:parent.tree.sha,
      tree:[{path,mode:file.mode,type:'blob',content:draft}]}) as {sha:string};
    if (!sha(updated.sha) || updated.sha===parent.tree.sha) return stale();
    const result=await send(root+'/git/commits','POST',{message:'Update '+path,tree:updated.sha,parents:[head]}) as {sha:string};
    if (!sha(result.sha)) return stale();
    return {commit:result.sha};
  }
  if (!sha(commit)) return stale();
  if (step==='push') {
    const result=await send(root+'/git/refs/heads/'+branch,'PATCH',{sha:commit,force:false}) as {object:{sha:string}};
    if (result.object.sha!==commit) return stale();
    return {};
  }
  if (step==='pull') {
    const result=await send(root+'/pulls','POST',{title:('Update '+path).slice(0,180),head:branch,base:target}) as {number:number};
    if (!Number.isSafeInteger(result.number)) return stale();
    return {pull:result.number};
  }
  if (step!=='merge' || !Number.isSafeInteger(pull)) return stale();
  type Side={ref:string;sha:string;repo:{id:number}};
  const pr=await send(root+'/pulls/'+pull) as {state:string;head:Side;base:Side};
  if (pr.state!=='open' || pr.head.repo.id!==repo || pr.base.repo.id!==repo || pr.head.ref!==branch ||
      pr.head.sha!==commit || pr.base.ref!==target || pr.base.sha!==head) return stale();
  const result=await send(root+'/pulls/'+pull+'/merge','PUT',{sha:commit,merge_method:'merge'}) as {merged:boolean;sha:string};
  if (!result.merged || !sha(result.sha)) return stale();
  return {merged:result.sha};
}
