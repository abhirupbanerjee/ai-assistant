import {createHash,randomUUID} from 'node:crypto';
import {sql} from 'kysely';
import {activeOrganization} from '../active-membership';
import {siteHistory,updateOn,type SiteProject} from '../db/compat/site-projects';
import {SiteError,siteOrigin} from '../site-hosting/policy';
import {smokeStatus} from '../site-hosting/lifecycle-policy';
import {applyFileEdit,type LayoutSnapshot} from '../site-hosting/layout-review';
import {prepareHostedBuild} from '../site-hosting/assemble';
import {readSiteFile,readSiteManifest,removeSiteRevision} from '../site-hosting/store';
import {uuid,type Definition} from '../task-runs/definition';
import {authorize,insertRun,type Run,type Store} from '../task-runs/store';
import {cancelHandoffs} from '../task-runs/handoff-worker';
import {getReport} from '../task-runs/champ';
import {devAccess} from './service';
import {preview} from './website-storage';
import {htmlPath,navigation,repair} from './navigation';

type Handoff={run_id:string;site_id:string;site_version:number;revision:string;step:number;policy:string;
  draft:string|null;state:string;findings:number|null;approval:string|null;valid:boolean};
type Choice={site:string;name:string;slug:string;step:number;url:string;path:string;version:number;revision:string;pin:string};
type Result={
  state:string;canRepair?:boolean;choices?:Choice[];target?:Choice;remaining?:number;rate?:number;objective?:string;expected?:string;
  draft?:string|null;smoke?:string;findings?:number|null;inspection?:ReturnType<typeof navigation>;
  proposal?:{snapshot:LayoutSnapshot;ticket:string;remaining:number};
  events?:{event:string;at:string}[];verification?:{state:string;fragments?:number|null;status:string|null;cents:number;at:string|null};
};
const stale=()=>new SiteError('The report, project or permission changed. Refresh the handoff.',409);
const denied=()=>new SiteError('Website handoff unavailable for this account or policy.',403);
const hash=(...parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const fields:Record<string,string[]>={
  status:[],assign:['pin','approved'],inspect:[],preview:['issue','destination'],
  save:['issue','destination','ticket','approved'],decline:[],cancel:[],verify:['pin','approved'],
};

export async function handoff(db:Store,user:number,input:Record<string,unknown>):Promise<Result> {
  const {run,action}=input;
  if (typeof run!=='string'||!uuid.test(run)||typeof action!=='string'||!Object.hasOwn(fields,action)||
      Object.keys(input).some(k=>!['action','run',...fields[action]].includes(k)) ||
      (fields[action].includes('approved') && input.approved!==true)) throw new SiteError('Review the requested action first.');
  return db.transaction().execute(async tx=>{
    const org=await activeOrganization(tx,user);
    const {rows:[parent]}=await sql<Run>`SELECT * FROM task_runs WHERE id=${run} AND user_id=${user}
      AND organization_id IS NOT DISTINCT FROM ${org}::integer AND state='completed' AND handoff_parent IS NULL
      AND definition->>'surface'='champ' FOR NO KEY UPDATE`.execute(tx);
    if (!parent?.schedule_id || parent.definition.champ?.mode!=='health') throw denied();
    const log=async(name:string,step:number)=>{
      await sql`INSERT INTO task_run_events(run_id,generation,step,event)
        VALUES(${run},0,${step},${'handoff_'+name}) ON CONFLICT DO NOTHING`.execute(tx);
      await sql`INSERT INTO task_operations(actor,organization_id,target,operation,outcome)
        VALUES(${user},${org},${run},'champ_dev',${name})`.execute(tx);
    };
    // Stopping remains available to the original owner after the switches are disabled.
    if (action==='cancel' || action==='decline') {
      const {rows}=await sql`SELECT 1 FROM champ_handoffs WHERE run_id=${run}
        AND state NOT IN ('cancelled','declined','stale') AND (${action==='cancel'} OR state IN ('assigned','inspected','draft'))
        AND NOT EXISTS (SELECT 1 FROM task_runs WHERE handoff_parent=${run} AND state IN ('completed','failed','cancelled'))
        FOR UPDATE`.execute(tx);
      if (!rows.length) throw stale();
      await cancelHandoffs(tx,{parent:run},action==='decline');
      await sql`INSERT INTO task_operations(actor,organization_id,target,operation,outcome)
        VALUES(${user},${org},${run},'champ_dev',${action})`.execute(tx);
      return {state:action==='cancel'?'cancelled':'declined'};
    }
    const {rows:[schedule]}=await sql<{ok:boolean}>`SELECT state IN ('active','finished') AND
      revision=${parent.revision} AND consent_at<=(SELECT created_at FROM task_runs WHERE id=${run}) AS ok FROM task_schedules
      WHERE id=${parent.schedule_id} AND user_id=${user} AND thread_id=${parent.thread_id}
      AND organization_id IS NOT DISTINCT FROM ${org}::integer FOR SHARE`.execute(tx);
    const report=await getReport(tx,user,run);
    const scope=await devAccess(tx,user);
    const access=await authorize(tx,parent,parent.definition,true);
    if (!access.config.handoffsEnabled || !scope.sites || scope.org!==org || scope.policyRevision!==access.revision) throw denied();
    const {rows:[existing]}=await sql<Handoff>`SELECT *,valid_until>clock_timestamp() valid FROM champ_handoffs
      WHERE run_id=${run} FOR UPDATE`.execute(tx);
    let link=existing;
    const events=async()=> (await sql<{event:string;at:string}>`SELECT event,created_at AS at FROM task_run_events
      WHERE run_id=${run} AND event LIKE 'handoff_%' ORDER BY created_at,event`.execute(tx)).rows;
    if (link && ['cancelled','declined','stale'].includes(link.state)) {
      if (action!=='status') throw stale();
      return {state:link.state,events:await events()};
    }
    if (!schedule?.ok || (link && link.policy!==access.revision)) throw stale();
    const summary={remaining:parent.definition.maxCents-parent.cents,rate:parent.definition.rate,
      objective:report.brief.objective,expected:'Review local navigation, propose one private link repair and check public readability after release.'};
    function choice(site:SiteProject,step:number,head:string,version:number):Choice|undefined {
      const evidence=report.sources[step]?.evidence;
      if (!evidence || evidence.depth!==0 || parent.definition.urls[step]!==evidence.url) return;
      const url=new URL(evidence.url),path=htmlPath(url.pathname);
      if (!path || url.origin!==siteOrigin(site.subdomain)) return;
      return {site:site.id,name:site.name,slug:site.subdomain,step,url:url.href,path,version,revision:head,
        pin:hash(run,user,org,site.id,version,head,step,access.revision,summary)};
    }
    if (!link) {
      if (action!=='status' && action!=='assign') throw stale();
      const sites=await tx.selectFrom('site_projects').selectAll().where('owner_id','=',user)
        .where('stage','=','maintain').where('deleting','=',false).where('paused','=',false)
        .where('created_at','<=',parent.created_at).execute();
      const choices:Choice[]=[];
      for (const site of sites) if (site.live_revision) for (const [step] of report.sources.entries()) {
        const observed=new Date(report.sources[step].at).getTime();
        if (new Date(site.updated_at).getTime()>observed) continue;
        const item=choice(site,step,site.live_revision,site.version);
        if (item) choices.push(item);
      }
      if (action==='status') return {...summary,state:'review',choices};
      const selected=choices.find(c=>c.pin===input.pin);
      if (!selected) throw stale();
      await sql`SELECT pg_advisory_xact_lock(72839,${user})`.execute(tx);
      if ((await sql`SELECT 1 FROM champ_handoffs h JOIN champ_reports c ON c.run_id=h.run_id
        WHERE h.site_id=${selected.site} AND h.state IN ('assigned','inspected','draft','published','verifying')
        AND c.expires_at>now() AND NOT EXISTS (SELECT 1 FROM task_runs v WHERE v.handoff_parent=h.run_id
        AND v.state IN ('completed','failed','cancelled'))`.execute(tx)).rows.length)
        throw new SiteError('This project already has an open handoff.',409);
      const inserted=await sql<Handoff>`INSERT INTO champ_handoffs(run_id,site_id,site_version,revision,step,policy,state)
        VALUES(${run},${selected.site},${selected.version},${selected.revision},${selected.step},${access.revision},'assigned') RETURNING *`.execute(tx);
      link=inserted.rows[0];
      await log('assigned',link.step);
    } else if (action==='assign') throw stale();
    const project=await tx.selectFrom('site_projects').selectAll().where('id','=',link.site_id)
      .where('owner_id','=',user).where('deleting','=',false).forUpdate().executeTakeFirst();
    if (!project || project.paused) throw denied();
    const target=choice(project,link.step,link.revision,link.site_version);
    if (!target) throw stale();
    const setState=async(state:string)=>{
      link.state=state;
      await sql`UPDATE champ_handoffs SET state=${state},draft=${link.draft},site_version=${link.site_version},
        findings=${link.findings},approval=NULL,valid_until=NULL WHERE run_id=${run}`.execute(tx);
      await log(state,link.step);
    };
    const result:Result={...summary,canRepair:scope.websites,state:link.state,target};
    if (!link.draft) {
      if (project.version!==link.site_version || project.stage!=='maintain' || project.live_revision!==link.revision) {
        if (action!=='status') throw stale();
        await setState('stale');
      } else if (['inspect','preview','save'].includes(action)) {
        const {files}=await readSiteManifest(project.id,link.revision);
        const pages=files.filter(path=>path.endsWith('.html'));
        const {content}=await readSiteFile(project.id,link.revision,target.path);
        const html=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(content);
        const snapshot:LayoutSnapshot={revision:link.revision,path:target.path,pages,html,assets:{},styles:{}};
        const inspection=navigation(html,pages,target.url);
        if (action==='inspect') {
          link.findings=inspection.issues.length;
          await setState('inspected');
          result.inspection=inspection;
        } else {
          if (link.state!=='inspected' || !scope.websites) throw denied();
          const fix=repair(html,pages,target.url,input.issue,input.destination);
          const fingerprint=(ticket:string)=>hash(ticket,target.pin,input.issue,input.destination,fix.draft);
          if (action==='preview') {
            const ticket=randomUUID();
            await sql`UPDATE champ_handoffs SET approval=${fingerprint(ticket)},valid_until=now()+interval '5 minutes'
              WHERE run_id=${run}`.execute(tx);
            await log('preview',link.step);
            result.proposal={snapshot:{...snapshot,html:fix.draft},ticket,remaining:fix.remaining};
            result.inspection=inspection;
          } else {
            if (!link.valid || typeof input.ticket!=='string' || link.approval!==fingerprint(input.ticket)) throw stale();
            const source=await applyFileEdit(project,link.revision,{files:{[target.path]:fix.draft}});
            const patch=await preview(project,prepareHostedBuild(project.name,source),false);
            try {
              if ((await devAccess(tx,user)).context!==scope.context ||
                  (await authorize(tx,parent,parent.definition,true)).revision!==link.policy ||
                  !(await sql`SELECT 1 FROM champ_reports WHERE run_id=${run} AND expires_at>clock_timestamp()`.execute(tx)).rows.length)
                throw stale();
              const saved=await updateOn(tx,project,patch,'build');
              link.draft=saved.draft_revision;
              link.findings=fix.remaining;
              link.site_version=saved.version;
              await setState('draft');
            } catch (e) {await removeSiteRevision(project.id,patch.draft_revision!);throw e;}
          }
        }
      } else if (!['status','assign'].includes(action)) throw stale();
    } else {
      if (action!=='status' && action!=='verify') throw stale();
      const history=siteHistory(project).filter(e=>e.revision===link.draft);
      const deployed=project.stage==='maintain' && project.live_revision===link.draft &&
        project.approved_revision===link.draft && history.some(e=>e.action==='approved') &&
        history.some(e=>e.action==='deployed') && smokeStatus(project)==='passed';
      const changed=project.draft_revision!==link.draft || (!deployed && project.live_revision!==link.revision);
      if (link.state==='draft') {
        for (const [i,item] of history.entries()) if (['smoke_failed','smoke_passed','approved','feedback'].includes(item.action)) {
          await sql`INSERT INTO task_run_events(run_id,generation,step,event,created_at)
            VALUES(${run},${-1-i},${link.step},${'handoff_'+item.action},${item.at}) ON CONFLICT DO NOTHING`.execute(tx);
        }
        if (changed) await setState('stale');
        else if (history.some(e=>e.action==='feedback')) await setState('declined');
        else if (deployed) {link.site_version=project.version;await setState('published');}
      }
      if (link.state==='published') {
        if (!deployed || changed || project.version!==link.site_version) await setState('stale');
        else {
          result.target=choice(project,link.step,link.draft,project.version);
          if (action==='verify') {
            if (input.pin!==result.target?.pin || summary.remaining<summary.rate) throw stale();
            const plan:Definition={version:1,kind:'public-comparison',surface:'champ',rate:summary.rate,
              urls:[target.url],term:'',maxCents:summary.rate,
              champ:{objective:'Verify published page',mode:'health',pages:1,depth:0,ask:false,output:'report',
                quietStart:'',quietEnd:'',zone:'UTC',flex:0,binding:'',bindingRevision:0,connectionGeneration:0}};
            await sql`SELECT pg_advisory_xact_lock(72824,0)`.execute(tx);
            await insertRun(tx,parent,access.config,plan,randomUUID(),null,undefined,run);
            await setState('verifying');
          }
        }
      } else if (action==='verify') throw stale();
      if (link.state==='verifying') {
        const {rows:[verification]}=await sql<NonNullable<Result['verification']>>`SELECT v.state,v.cents,
          e.evidence->>'status' status,(e.evidence->>'missingFragments')::integer fragments,e.observed_at AS at FROM task_runs v LEFT JOIN task_run_results e
          ON e.run_id=v.id AND e.step=0 WHERE v.handoff_parent=${run}`.execute(tx);
        if (verification) {
          result.verification=verification;
          result.remaining=summary.remaining-verification.cents;
        }
      }
      result.smoke=smokeStatus(project);
    }
    const check=result.verification;
    const state=check && ['completed','failed','cancelled'].includes(check.state)
      ?(check.state==='cancelled'?'cancelled':check.status==='ok'?'readable':'unverified'):link.state;
    return {...result,state,draft:link.draft,findings:link.findings,events:await events()};
  });
}
export type HandoffResult=Result;
