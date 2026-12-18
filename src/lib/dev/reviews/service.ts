import {randomUUID,createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {sql,type Kysely} from 'kysely';
import {z} from 'zod';
import type {DB} from '../../db/db-types';
import {SiteError} from '../../site-hosting/policy';
import {champThread} from '../../task-runs/store';
import {devAccess,review} from '../service';
import {auditProject} from '../audit';
import {changed,type Project,type Target} from '../review';
import {blank,blockers,draftSchema,findingSchema,kinds,pinSchema,readiness,submissionErrors,targetSchema,today,
  type Case,type Entry,type Event,type Opened,type Source,type Summary} from './model';

type Store=Kysely<DB>;
type Scope=Awaited<ReturnType<typeof devAccess>>;
const deny=()=>new SiteError('Review unavailable. Check workspace and access.',403);
const conflict=()=>new SiteError('The review or its source changed. Refresh and check the latest version.',409);
const uuid=z.string().uuid();
const positive=z.number().int().positive();
const text=z.string().trim().max(4000);
const kind=z.enum(kinds);
const command=z.object({
  action:z.enum(['list','open','create','save','assign','pin','inspect','audit','submit','revise','comment','finding','verify',
    'approve','request','self','exception','purge','chat','summary','reports','attach','brief','export','prototype']),
  context:z.string(),id:uuid.optional(),version:positive.optional(),request:uuid.optional(),history:positive.optional(),
  track:kind.optional(),draft:draftSchema.optional(),reviewer:z.string().trim().max(254).optional(),risk:z.string().trim().max(254).optional(),
  target:targetSchema.optional(),pin:pinSchema.optional(),path:z.string().max(500).optional(),paths:z.array(z.string().max(500)).max(6).optional(),
  reason:text.default(''),anchor:z.string().trim().max(250).default(''),finding:findingSchema.optional(),ref:z.string().max(255).optional(),
  removed:z.boolean().optional(),measures:text.optional(),expires:z.string().date().optional(),offset:z.number().int().nonnegative().max(100000).default(0)
}).strict();
type Input=z.infer<typeof command>;

function check(ok:unknown,message='Complete the required fields.'):asserts ok {if(!ok)throw new SiteError(message,400);}
async function participant(db:Store,org:number|null,email?:string){
  if(!email)return null;
  if(org===null)throw deny();
  const {rows}=await sql<{id:number}>`SELECT u.id FROM users u JOIN organization_memberships m ON m.user_id=u.id
    WHERE m.organization_id=${org} AND m.status='active' AND lower(u.email)=lower(${email}) LIMIT 2`.execute(db);
  check(rows.length===1,'Select an active member of this organization.');
  return rows[0].id;
}
async function currentMembers(db:Store,org:number|null,e:Entry){
  if(org===null)return true;
  const actors=[e.owner,e.reviewer,e.risk].filter((x):x is number=>x!==null);
  // Match devAccess for owners. Assigned reviewers and risk owners still need active membership.
  const {rows}=await sql`SELECT u.id FROM users u WHERE u.id IN (${sql.join(actors)})
    AND ((u.id=${e.owner} AND u.role='super_admin') OR EXISTS (
      SELECT 1 FROM organization_memberships m
      WHERE m.user_id=u.id AND m.organization_id=${org} AND m.status='active'))`.execute(db);
  return rows.length===actors.length;
}
async function sourceProject(db:Store,user:number,s:Scope,target:Target){
  const project=await review(db,user,{...target,context:s.context,action:'review'});
  if(!('files' in project))throw deny();
  return project;
}
// A closed comparison is historical evidence only. Never swallow an access failure.
async function comparison(db:Store,user:number,s:Scope,target:Target){
  try{return await sourceProject(db,user,s,target);}
  catch(error){
    if('repo' in target && target.pr && error instanceof SiteError && error.status===410)return null;
    throw error;
  }
}
function pinFor({base,head,targetTip,version}:Project){
  return {base,head,...(targetTip?{targetTip}:{}),...(version!==undefined?{version}:{})};
}
function matches(source:Source,p:Project){
  return isDeepStrictEqual(pinFor(p),source.pin) && isDeepStrictEqual(source.checked,p.checks);
}
async function chatSource(db:Store,user:number,s:Scope,ref:string,excerpt?:string){
  if(!s.features.chatTransfer)return false;
  return !!(await sql`SELECT 1 FROM messages m JOIN threads t ON t.id=m.thread_id
    WHERE t.user_id=${user} AND t.thread_kind='owned' AND m.id=${ref}
    AND m.role IN ('user','assistant') AND ${champThread(user,s.org)}
    AND strpos(m.content,${excerpt||''})>0`.execute(db)).rows.length;
}
async function reports(db:Store,user:number,s:Scope,refs?:string[]){
  if(!s.features.followUp || refs?.length===0)return [];
  return (await sql<{id:string;at:string}>`SELECT x.id,x.updated_at::text AS at FROM task_runs x
    JOIN threads t ON t.id=x.thread_id JOIN champ_reports r ON r.run_id=x.id
    WHERE x.user_id=${user} AND t.user_id=${user} AND x.organization_id IS NOT DISTINCT FROM ${s.org}::int
    AND ${champThread(user,s.org)} AND x.definition->>'surface'='champ'
    AND x.definition->'champ'->>'mode'='health' AND x.state='completed' AND r.expires_at>now()
    ${refs?sql`AND x.id IN (${sql.join(refs)})`:sql``} ORDER BY x.updated_at DESC LIMIT 50`.execute(db)).rows;
}
function fresh(track:typeof kinds[number]):Case {
  return {draft:blank(track),state:'Draft',revision:0,decisions:{},findings:[],exceptions:{},runs:[],messages:[]};
}
type EventSnapshot=Case & {_event?:{reviewer:number|null;risk:number|null;hash:string}};
// Zod projects each input into schema order, including defaults and nested objects.
function fingerprint(q:Input){
  return createHash('sha256').update(JSON.stringify(q)).digest('hex');
}
async function replay(db:Store,user:number,q:Input){
  const {rows:[event]}=await sql<{actor:number;action:string;hash:string|null}>`
    SELECT actor,action,snapshot->'_event'->>'hash' AS hash FROM dev_review_events
    WHERE project=${q.id} AND request=${q.request}`.execute(db);
  if(!event)return false;
  if(event.actor!==user || event.action!==q.action || event.hash!==fingerprint(q))throw conflict();
  return true;
}
async function persist(db:Store,user:number,s:Scope,e:Entry,q:Input,initial=false){
  const {id,body,owner,reviewer,risk,version}=e;
  const value=JSON.stringify(body);
  check(Buffer.byteLength(value)<=384*1024,'Review capacity reached. Reduce the size of the draft.');
  await db.transaction().execute(async trx=>{
    const access=await devAccess(trx,user);
    if(access.context!==s.context || !access.features.reviews)throw deny();
    if(initial){
      const created=await sql`INSERT INTO dev_review_projects (id,org,owner,body) VALUES (${id},${s.org},${user},${value}::jsonb)
        ON CONFLICT DO NOTHING RETURNING id`.execute(trx);
      if(!created.rows.length){
        if(!await replay(trx,user,q))throw conflict();
        return;
      }
    }else{
      if(process.env.PROJECT_DEFINITIONS_ENABLED==='true' && (q.action==='approve'||q.action==='self'||q.action==='prototype'))await (await import('../../projects/definitions')).guardReview(trx,id);
      const result=await sql`UPDATE dev_review_projects SET body=${value}::jsonb,reviewer=${reviewer},risk=${risk},
        version=version+1,updated=now() WHERE id=${id} AND owner=${owner} AND version=${version}
        AND org IS NOT DISTINCT FROM ${s.org}::int RETURNING id`.execute(trx);
      if(!result.rows.length){
        if(await replay(trx,user,q))return;
        throw conflict();
      }
    }
    const snapshot:EventSnapshot={...body,_event:{reviewer,risk,hash:fingerprint(q)}};
    await sql`INSERT INTO dev_review_events(project,version,request,actor,action,reason,snapshot)
      VALUES (${id},${initial?1:version+1},${q.request},${user},${q.action},${q.reason},${JSON.stringify(snapshot)}::jsonb)`.execute(trx);
  });
}
async function load(db:Store,user:number,s:Scope,id:string){
  const {rows:[e]}=await sql<Entry>`SELECT id,owner,reviewer,risk,version,updated::text,body FROM dev_review_projects
    WHERE id=${id} AND org IS NOT DISTINCT FROM ${s.org}::int AND ${user} IN (owner,reviewer,risk)`.execute(db);
  if(!e)throw deny();
  if(user!==e.owner && !(await currentMembers(db,s.org,e)))throw deny();
  // Older snapshots lack a verification pin. Require fresh proof in the
  // working record while leaving the immutable event history untouched.
  const {source,findings,decisions}=e.body;
  for(const f of findings){
    if(f.track!=='code'||!f.resolved)continue;
    const proof=f.resolved;
    const file=f.line && source?.inspected.find(item=>item.path===f.line?.path);
    if(!source || !isDeepStrictEqual(proof.pin,source.pin) || !isDeepStrictEqual(proof.line,f.line) ||
       (f.line && (file?file.digest!==proof.digest:!proof.removed))){
      delete f.resolved;
      if(f.blocking)delete decisions.code;
    }
  }
  return e;
}
async function view(db:Store,user:number,s:Scope,e:Entry,q:Input):Promise<Opened>{
  const {id,version}=e;
  let assignmentsUnknown=false;
  if(e.body.source && q.history)await comparison(db,user,s,e.body.source.target);
  if(q.history){
    const {rows:[old]}=await sql<{snapshot:EventSnapshot;updated:string}>`
      SELECT snapshot,at::text AS updated FROM dev_review_events WHERE project=${id} AND version=${q.history}`.execute(db);
    if(!old)throw deny();
    const {_event,...body}=old.snapshot;
    assignmentsUnknown=!_event;
    e={...e,body,version:q.history,updated:old.updated,reviewer:_event?.reviewer??null,risk:_event?.risk??null};
  }
  const c=e.body;
  const membersActive=await currentMembers(db,s.org,e) &&
    Object.values(c.decisions).every(d=>d.outcome!=='Approved'||d.by===e.reviewer)
    && (!Object.keys(c.exceptions).length||!!e.risk);
  const project=c.source && await comparison(db,user,s,c.source.target);
  const live=!c.source || !!project && matches(c.source,project);
  const events=(await sql<Event>`SELECT version,actor,action,reason,at::text,(snapshot->>'revision')::int revision FROM dev_review_events
    WHERE project=${id} ORDER BY version DESC LIMIT 250`.execute(db)).rows;
  const available=await reports(db,user,s,c.runs);
  const chatAvailable=c.chat?await chatSource(db,user,s,c.chat):undefined;
  if(c.prototype){
    if(user!==e.owner || !s.features.prototypes)delete c.prototype;
    else try {
      const site=await sourceProject(db,user,s,{site:c.prototype.site});
      c.prototype.outdated=site.head!==c.prototype.head || c.revision!==c.prototype.revision || c.state!=='Submitted';
    }catch{delete c.prototype;}
  }
  delete c.chat;
  c.runs=available.map(r=>r.id);
  const current=await load(db,user,s,id);
  if(current.version!==version || q.action==='export' && e.version!==q.version)throw conflict();
  if((await devAccess(db,user)).context!==s.context)throw deny();
  const status=readiness(c,live,membersActive);
  return {...e,actor:user,events,reports:available,live,closed:project===null,assignmentsUnknown,membersActive,chatAvailable,...status,history:!!q.history,ready:!q.history && status.ready};
}

export async function reviews(db:Store,user:number,input:Record<string,unknown>){
  const parsed=command.safeParse(input);
  if(!parsed.success)throw new SiteError('Invalid review input. Check dates and field lengths.',400);
  const q=parsed.data,s=await devAccess(db,user);
  if(!s.features.reviews || q.context!==s.context)throw deny();
  if(q.action==='list'){
    return (await sql<Summary>`SELECT id,owner,reviewer,risk,version,updated::text,body->'draft'->>'title' title,
      body->>'state' state,body->'draft'->'tracks' tracks,body->'draft'->>'due' due,(body->>'revision')::int revision,
      (SELECT count(*)::int FROM jsonb_array_elements_text(body->'draft'->'tracks') AS t(track)
        WHERE body->'decisions'->t.track->>'outcome' IS DISTINCT FROM 'Approved'
           OR body->'decisions'->t.track->>'revision' IS DISTINCT FROM body->>'revision'
           OR body->'decisions'->t.track->>'by' IS DISTINCT FROM reviewer::text
           OR (t.track='code' AND EXISTS (SELECT 1 FROM jsonb_array_elements(body->'findings') f
             WHERE f->>'track'='code' AND f->>'blocking'='true'
               AND f->'resolved'->'pin' IS DISTINCT FROM body->'source'->'pin'))) AS pending,
      (SELECT min(exp) FROM (SELECT nullif(v->>'expires','') exp FROM jsonb_array_elements(body->'draft'->'cyber'->'controls') v
        WHERE body->'draft'->'tracks' ? 'cyber'
        UNION ALL SELECT value->>'expires' FROM jsonb_each(body->'exceptions')) d) expiry,${user}::int actor
      FROM dev_review_projects WHERE org IS NOT DISTINCT FROM ${s.org}::int AND ${user} IN (owner,reviewer,risk)
      ORDER BY updated DESC,id LIMIT 50 OFFSET ${q.offset}`.execute(db)).rows;
  }
  if(q.action==='reports'){
    if(!s.features.followUp)throw deny();
    return reports(db,user,s);
  }
  check(q.id);
  const id=q.id;
  if(q.action==='create'||q.action==='chat'){
    check(q.request && q.track);
    const body=fresh(q.track);
    if(q.action==='chat'){
      if(!q.ref||!q.reason||!await chatSource(db,user,s,q.ref,q.reason))throw deny();
      body.chat=q.ref;body.draft.scope=q.reason;body.draft.title='Design from Chat';
    }
    await persist(db,user,s,{id,owner:user,reviewer:null,risk:null,version:1,updated:'',body},q,true);
    return {id};
  }
  const e=await load(db,user,s,id),c=e.body;
  if(q.action==='open'||q.action==='export'){
    if(q.action==='export' && q.history)throw deny();
    return view(db,user,s,e,q);
  }
  if(q.action==='summary'||q.action==='brief'){
    const brief=q.action==='brief';
    if(brief?!s.features.prototypes:!s.features.chatTransfer)throw deny();
    const v=await view(db,user,s,e,{...q,history:undefined});
    if(v.version!==q.version)throw conflict();
    if(brief && (e.owner!==user || c.state!=='Submitted' || c.decisions.design?.outcome!=='Approved' || !v.membersActive || !v.live))throw deny();
    return {title:c.draft.title,revision:c.revision,version:e.version,scope:c.draft.scope,tracks:c.draft.tracks,ready:v.ready,
      ...(brief?{metric:c.draft.design.metric,quality:c.draft.design.quality}:{})};
  }
  check(q.request && q.version);
  if(await replay(db,user,q))return {id};
  if(e.version!==q.version)throw conflict();
  const owner=user===e.owner,reviewer=user===e.reviewer;
  if(q.action==='purge'){
    if(!owner)throw deny();
    if(!(await sql`DELETE FROM dev_review_projects WHERE id=${id} AND owner=${user} AND version=${e.version} RETURNING id`.execute(db)).rows.length)throw conflict();
    return {deleted:true};
  }
  const editing=owner && c.state==='Draft';
  const tracking=q.track && c.draft.tracks.includes(q.track);
  const note={by:user,at:new Date().toISOString(),reason:q.reason,revision:c.revision};
  const source=c.source;
  const current=source && await comparison(db,user,s,source.target);
  const live=!source || !!current && matches(source,current);
  if(!live && !['revise','pin','save','assign','request'].includes(q.action))throw conflict();
  switch(q.action){
    case 'assign':{
      if(!editing)throw deny();
      check(!source || !('site' in source.target) || !(q.reviewer||q.risk),
        'A private Site requires an owner-only review. Share the design in a separate project.');
      const reviewer=await participant(db,s.org,q.reviewer),risk=await participant(db,s.org,q.risk);
      check(reviewer!==user && risk!==user && (!reviewer||risk!==reviewer),'Assign separate people to the three roles.');
      e.reviewer=reviewer;e.risk=risk;break;
    }
    case 'save':
      if(!editing || !q.draft)throw deny();
      check(!c.source || q.draft.tracks.includes('code'),'Keep the pinned source in scope.');
      check(c.findings.every(f=>q.draft!.tracks.includes(f.track)),'A track with findings must stay in scope.');
      c.draft=q.draft;break;
    case 'pin':{
      if(!editing || !q.target || !q.pin || !c.draft.tracks.includes('code'))throw deny();
      if(source){
        const a=source.target,b=q.target;
        check('site' in a?'site' in b && a.site===b.site:'repo' in b && a.repo===b.repo,
          'Use a separate project for another repository or Site.');
      }
      check(!('site' in q.target) || !(e.reviewer||e.risk),
        'Use a separate owner-only review for private Site source.');
      const p=await sourceProject(db,user,s,q.target);
      if(!isDeepStrictEqual(pinFor(p),q.pin))throw conflict();
      c.source={target:q.target,pin:pinFor(p),checked:p.checks,visible:p.files.length,hidden:p.hidden,
        changed:p.files.filter(changed).length,readable:p.files.filter(f=>f.readable).length,inspected:[]};
      if(c.draft.tracks.includes('cyber'))c.draft.cyber.candidate=p.head;
      // Replacing a pin clears all inspected evidence, even for a repeated SHA.
      for(const f of c.findings)if(f.track==='code')delete f.resolved;
      c.draft.code.tests='';
      break;
    }
    case 'inspect':{
      if(!editing || !source || !q.path)throw deny();
      const detail=await review(db,user,{...source.target,...source.pin,action:'file',path:q.path,context:s.context});
      if(!('current' in detail))throw deny();
      const lines=(v:string|null)=>v===null?0:v.split('\n').length;
      source.inspected=source.inspected.filter(f=>f.path!==q.path);
      source.inspected.push({path:q.path,masked:detail.redacted,headLines:lines(detail.current),baseLines:lines(detail.previous),
        digest:createHash('sha256').update(JSON.stringify([detail.previous,detail.current])).digest('hex')});
      break;
    }
    case 'audit':{
      if(!editing || !source || !q.paths)throw deny();
      const {head,base,targetTip}=source.pin;
      const report=await auditProject(db,user,{...source.target,head,base,targetTip,context:s.context,action:'audit',paths:q.paths});
      if(!('checks' in report))throw deny();
      const counts:Record<string,number>={};
      for(const item of report.checks)counts[item.status]=(counts[item.status]||0)+1;
      source.audit={paths:report.files,at:report.at,counts};break;
    }
    case 'submit':{
      if(!editing)throw deny();
      const errors=submissionErrors(c);
      check(!errors.length,errors.join(' '));
      check(await currentMembers(db,s.org,e),'Update inactive assignments.');
      c.state='Submitted';c.revision++;break;
    }
    case 'revise':
      if(!owner || c.state==='Draft')throw deny();
      check(q.reason,'Explain what needs to change.');
      c.state='Draft';c.decisions={};c.exceptions={};break;
    case 'comment':
      check(q.reason);c.messages.push({anchor:q.anchor,note});break;
    case 'finding':{
      if(!(owner||reviewer)||!q.finding || !c.draft.tracks.includes(q.finding.track) || c.state==='Draft')throw deny();
      const f=q.finding,l=f.line;
      const file=l && source?.inspected.find(v=>v.path===l.path);
      if(l)check(f.track==='code' && file && l.end>=l.start && l.end<=(l.side==='head'?file.headLines:file.baseLines),'Choose an inspected line range.');
      c.findings.push({...f,id:randomUUID(),raised:note,digest:file?.digest});
      delete c.decisions[f.track];break;
    }
    case 'verify':{
      if(!reviewer || c.state!=='Submitted' || !q.reason)throw deny();
      const f=c.findings.find(v=>v.id===q.ref);
      check(f && !f.resolved);
      if(f.track==='code' && source){
        const line=f.line,file=line && source.inspected.find(x=>x.path===line.path);
        const removed=!!line && !!current && !current.files.some(x=>x.path===line.path);
        check(!line || file || removed,'Inspect the referenced file on this revision before verifying.');
        const rangeGone=!!line && !!file && line.end>(line.side==='head'?file.headLines:file.baseLines);
        check(!(removed||rangeGone) || q.removed,'Confirm the original line range is gone and document the disposition.');
        f.resolved={...note,pin:source.pin,line,digest:file?.digest,removed:removed||rangeGone};
      }else f.resolved=note;
      break;
    }
    case 'exception':{
      if(user!==e.risk || c.state!=='Submitted' || !c.draft.tracks.includes('cyber'))throw deny();
      const v=c.draft.cyber.controls.find(x=>x.area===q.ref);
      check(v && !v.required && v.status==='Gap' && q.expires && q.expires>today() && q.expires<=v.expires &&
        q.measures && q.reason && v.evidence && v.candidate===c.draft.cyber.candidate,'Only documented, optional residual gaps are eligible. Include rationale, measures and a valid expiry.');
      c.exceptions[v.area]={...note,expires:q.expires,measures:q.measures};delete c.decisions.cyber;break;
    }
    case 'request':
    case 'self':
    case 'approve':{
      if(c.state!=='Submitted'||!q.track||!tracking||(q.action==='self'?(!owner||e.reviewer!==null):!reviewer))throw deny();
      check(q.reason,'Record the reason for the decision.');
      if(q.action==='approve' && c.decisions[q.track]?.outcome==='Approved')throw conflict();
      if(q.action==='approve')check(!blockers(c,q.track).length,'Resolve the blocking items first.');
      if(q.action==='request')c.state='Changes requested';
      c.decisions[q.track]={...note,outcome:q.action==='approve'?'Approved':q.action==='self'?'Self-reviewed':'Changes requested'};break;
    }
    case 'prototype':{
      if(!owner || !s.features.prototypes || c.state!=='Submitted' || c.decisions.design?.outcome!=='Approved' ||
        !q.target || !('site' in q.target) || !q.pin || !await currentMembers(db,s.org,e))throw deny();
      const site=await sourceProject(db,user,s,q.target);
      if(site.head!==q.pin.head || site.version!==q.pin.version)throw conflict();
      c.prototype={site:q.target.site,head:site.head,revision:c.revision};break;
    }
    case 'attach':
      if(!owner||!q.ref||!uuid.safeParse(q.ref).success||!(await reports(db,user,s,[q.ref])).length)throw deny();
      if(c.runs.includes(q.ref))return {id};
      c.runs.push(q.ref);break;
    default:throw deny();
  }
  await persist(db,user,s,e,q);
  return {id};
}
