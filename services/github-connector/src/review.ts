import { createHash } from 'node:crypto';
import type { AppConfig } from './config';
import { authHeaders, resolveAuth } from './ops';
import { invalidateUserToken } from './vault';

export class ReviewError extends Error {
  constructor(public status:number) { super('Review unavailable'); }
}

type Get = (path:string)=>Promise<unknown>;
type Repo = {id:number;full_name:string;default_branch:string};
type Pull = {number:number;title:string;state:string;base:{sha:string;repo:Repo};head:{sha:string;repo:Repo|null}};
type Tree = {path:string;type:string;mode:string;size:number;sha:string};
const validSHA=(value:unknown):value is string=>typeof value==='string' && /^[0-9a-f]{40}$/.test(value);
const validName=(v:string)=>/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(v) && !/\/\.{1,2}$/.test(v);

export async function reviewRequest(cfg:AppConfig,user:string,body:unknown) {
  // A reconnected account must never inherit the previous account's cached grant.
  invalidateUserToken(user,'github');
  const auth=await resolveAuth(cfg,user);
  if (!auth.ok || !auth.data) throw new ReviewError(403);
  const headers=authHeaders(auth.data.token);
  const signal=AbortSignal.timeout(Math.min(cfg.githubTimeoutMs,30000));
  return inspect(body,async path=>{
    const response=await fetch('https://api.github.com'+path,{method:'GET',headers,redirect:'error',signal});
    if (!response.ok || !response.body) throw new ReviewError(response.status===404?404:502);
    const reader=response.body.getReader();
    const chunks:Uint8Array[]=[];
    let bytes=0;
    while (true) {
      const {done,value}=await reader.read();
      if (done) break;
      if ((bytes+=value.length)>8*1024*1024) {await reader.cancel();throw new ReviewError(413);}
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  });
}

// Only paths generated below reach the provider. A client cannot supply a URL,
// operation name, arbitrary commit or blob ID. Membership is checked on every read.
export async function inspect(body:unknown,get:Get) {
  if (!body || typeof body!=='object') throw new ReviewError(400);
  const {page,repo,pr,path,head,base,targetTip,action}=body as Record<string,unknown>;
  if (typeof page!=='number' || !Number.isSafeInteger(page) || page<1 || page>100 ||
      (action!=='catalog' && action!=='review' && action!=='file')) throw new ReviewError(400);
  const list=async (n:number)=>await get('/user/repos?affiliation=owner,collaborator,organization_member&sort=full_name&per_page=50&page='+n) as Repo[];
  const rows=await list(page);
  const repositories=rows.filter(r=>Number.isSafeInteger(r.id) && validName(r.full_name))
    .map(r=>({id:r.id,name:r.full_name,branch:r.default_branch}));
  if (action==='catalog') return {repositories,more:rows.length===50};
  // The discovery page is a hint. Each reader has a different, changing catalog.
  if (!Number.isSafeInteger(repo)) throw new ReviewError(400);
  let project=repositories.find(r=>r.id===repo);
  for (let n=1; !project && n<=100; n++) {
    const batch=n===page?rows:await list(n);
    const match=batch.find(r=>r.id===repo && validName(r.full_name));
    if (match) project={id:match.id,name:match.full_name,branch:match.default_branch};
    if (batch.length<50) break;
  }
  if (!project) throw new ReviewError(403);
  const root='/repos/'+project.name;
  let revision:string, parent:string|null=null, tip:string|undefined, title=project.branch;
  if (pr!==undefined) {
    if (typeof pr!=='number' || !Number.isSafeInteger(pr) || pr<1) throw new ReviewError(400);
    const pull=await get(root+'/pulls/'+pr) as Pull;
    // Only an authenticated member with a matching PR can receive this signal.
    if (action==='review' && pull.state==='closed' && pull.number===pr && pull.base.repo.id===repo) throw new ReviewError(410);
    if (pull.state!=='open' || pull.number!==pr || pull.base.repo.id!==repo || pull.head.repo?.id!==repo ||
        !validSHA(pull.head.sha) || !validSHA(pull.base.sha)) throw new ReviewError(409);
    tip=pull.base.sha;
    revision=pull.head.sha;
    const compare=await get(root+'/compare/'+pull.base.sha+'...'+revision+'?per_page=1') as {merge_base_commit:{sha:string}};
    parent=compare.merge_base_commit.sha;
    if (!validSHA(parent)) throw new ReviewError(502);
    title='#'+pr+' '+pull.title.slice(0,200);
  } else {
    const commits=await get(root+'/commits?per_page=1') as {sha:string}[];
    revision=commits[0]?.sha;
    if (!validSHA(revision)) throw new ReviewError(404);
  }
  if ((action==='file' || head!==undefined) && (revision!==head || parent!==base || tip!==targetTip)) throw new ReviewError(409);

  async function tree(commit:string) {
    const detail=await get(root+'/git/commits/'+commit) as {sha:string;tree:{sha:string}};
    if (detail.sha!==commit || !validSHA(detail.tree.sha)) throw new ReviewError(502);
    const data=await get(root+'/git/trees/'+detail.tree.sha+'?recursive=1') as {sha:string;truncated:boolean;tree:Tree[]};
    if (data.sha!==detail.tree.sha || data.truncated || data.tree.length>12000) throw new ReviewError(413);
    const files=data.tree.filter(f=>f.type==='blob' && /^100(644|755)$/.test(f.mode) && validSHA(f.sha));
    return files.map(f=>({path:f.path,sha:f.sha,size:f.size,mode:f.mode}));
  }
  const [after,before]=await Promise.all([tree(revision),parent?tree(parent):[]]);
  if (action==='file') {
    if (typeof path!=='string' || ![...before,...after].some(f=>f.path===path)) throw new ReviewError(404);
    async function content(files:typeof after) {
      const file=files.find(f=>f.path===path);
      if (!file) return null;
      if (file.size>131072) throw new ReviewError(413);
      const blob=await get(root+'/git/blobs/'+file.sha) as {encoding:string;content:string};
      if (blob.encoding!=='base64') throw new ReviewError(415);
      const buffer=Buffer.from(blob.content,'base64');
      const hash=createHash('sha1').update('blob '+buffer.length+'\0').update(buffer).digest('hex');
      if (buffer.length!==file.size || hash!==file.sha) throw new ReviewError(409);
      if (buffer.includes(0)) throw new ReviewError(415);
      return new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(buffer);
    }
    const [previous,current]=await Promise.all([content(before),content(after)]);
    return {base:parent,head:revision,targetTip:tip,path,previous,current};
  }

  const checks=await get(root+'/commits/'+revision+'/check-runs?per_page=50').then(raw=>{
    const data=raw as {total_count:number;check_runs:{id:number;head_sha:string;name:string;status:string;conclusion:string|null}[]};
    return {items:data.check_runs.filter(c=>c.head_sha===revision).slice(0,50)
      .map(c=>({name:c.name.slice(0,160),status:c.conclusion || c.status,...(Number.isSafeInteger(c.id)?{link:'https://github.com/'+project.name+'/runs/'+c.id}:{})})),partial:data.total_count>50};
  }).catch(()=>({items:[],unavailable:true}));
  const pulls=await get(root+'/pulls?state=open&per_page=30').then(raw=>(raw as Pull[])
    .filter(p=>p.head.repo?.id===repo && p.base.repo.id===repo).map(p=>({number:p.number,title:p.title.slice(0,200)})))
    .catch(()=>null);
  return {name:project.name,title,base:parent,head:revision,targetTip:tip,after,before,checks,pulls};
}
