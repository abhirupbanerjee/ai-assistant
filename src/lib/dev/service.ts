import { runner } from './runner-config';
import { createHash, randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db/db-types';
import { activeOrganization } from '../active-membership';
import { browserSettings } from '../browser/access';
import { settings } from '../browser/settings';
import { coerceAllowlist } from '../browser/routing';
import { buildConnectorIdentityHeaders, getConnectorHmacSecret } from '../connector-identity';
import { safeDecrypt } from '../encryption';
import { hostingConfig, assertRevision, SiteError } from '../site-hosting/policy';
import { readSiteFile, readSiteManifest } from '../site-hosting/store';
import { previewCheck } from '../site-hosting/checks';
import { allowedPath, describe, summarize, textFile, type Catalog, type Entry, type FileData,
  type Pin, type ProjectData, type Repositories } from './review';

type Store=Kysely<DB>;
type Input=Record<string,unknown>;
export type Grant={email:string;credential:string;version:string;account:string;account_version:string;schema:string};
type ConnectorResult=Repositories | ProjectData | FileData;
const url='http://github-connector:8091';
const denied=()=>new SiteError('Dev access is unavailable. Check the project and current permissions.',403);
const stale=()=>new SiteError('The revision or access changed. Reopen the project to start a fresh review.',409);
const invalid=()=>new SiteError('Invalid review request.',400);
const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');

export async function devAccess(db:Store,user:number) {
  const policy=await browserSettings(db);
  const config=settings(policy.start?.config ?? {});
  if (!policy.start?.isEnabled || !config.devEnabled) throw denied();
  const org=await activeOrganization(db,user);
  if (org!==null && !(await sql`SELECT 1 FROM organizations o JOIN users u ON u.id=${user}
      WHERE o.id=${org} AND o.status='active' AND (u.role='super_admin' OR EXISTS (
        SELECT 1 FROM organization_memberships WHERE user_id=u.id AND organization_id=o.id AND status='active'))`.execute(db)).rows.length)
    throw denied();

  // Reuse the assigned Function API categories and the user's own active
  // connection. An unassigned connector cannot grant repository access.
  const {rows:[grant]}=await sql<Grant>`SELECT u.email,f.auth_credentials credential,f.tools_schema AS schema,
      f.xmin::text version,a.id account,a.xmin::text account_version
    FROM users u JOIN user_connected_accounts a ON a.user_email=u.email AND a.provider='github'
      AND NOT a.revoked AND coalesce(a.access_token,'')<>''
    JOIN function_api_configs f ON f.name='GitHub Connector' AND f.is_enabled=1
      AND f.status IN ('active','untested') AND f.base_url=${url} AND f.auth_type='bearer'
    JOIN function_api_categories fc ON fc.api_id=f.id JOIN categories c ON c.id=fc.category_id
    WHERE u.id=${user} AND (c.organization_id IS NULL OR c.organization_id=${org}::int)
      AND NOT (c.id=ANY(${config.blockedCategories}::integer[]))
      AND (u.role IN ('admin','super_admin') OR EXISTS (SELECT 1 FROM user_subscriptions us
        WHERE us.user_id=u.id AND us.category_id=c.id AND us.is_active=1)
        OR (u.role='superuser' AND EXISTS (SELECT 1 FROM super_user_categories sc
          WHERE sc.user_id=u.id AND sc.category_id=c.id))) LIMIT 1`.execute(db);
  let github:Grant|undefined;
  if (grant && getConnectorHmacSecret() && (grant.credential || process.env.GITHUB_CONNECTOR_BEARER_TOKEN)) {
    const names=new Set((JSON.parse(grant.schema) as {function?:{name?:string}}[]).map(t=>t.function?.name));
    if (['list_repos','list_commits','get_file','list_dir','list_prs','get_pr'].every(op=>names.has('github_'+op))) github=grant;
  }
  let sites=false;
  try {
    hostingConfig();
    sites=!!(await sql`SELECT 1 FROM tool_configs WHERE tool_name='site_project' AND is_enabled=1`.execute(db)).rows.length;
  } catch (e) {if (!(e instanceof SiteError)) throw e;}
  const changes=config.devChangesEnabled;
  const websites=changes && sites && config.devWebsitesEnabled;
  const references=websites && config.cloudEnabled && config.screenshotEnabled && policy.next?.config.screenshotEnabled!==false &&
    !!config.allowlist && config.responsiveReview;
  const git=changes && !!process.env.DEV_GITHUB_REPOSITORIES?.trim() && config.devGitEnabled && !!github && (process.env.DEV_GITHUB_SECRET?.length ?? 0)>=32;
  const createOwners=changes&&config.devGitEnabled&&github&&(process.env.DEV_GITHUB_SECRET?.length??0)>=32
    ? (process.env.DEV_GITHUB_CREATE_OWNERS||'').split(',').map(s=>s.trim()).filter(Boolean):[];
  const context=hash(JSON.stringify([user,org,policy.revision,sites,createOwners,git,git?process.env.DEV_GITHUB_REPOSITORIES:null,config.devSandboxEnabled?runner()?.origin:null,github?.account,github?.account_version,github?.version]));
  const organizations=coerceAllowlist(config.desktopOrganizations);
  const desktop=config.devDesktopEnabled && (!organizations.length || organizations.includes(String(org)));
  const reviews=config.devReviewsEnabled;
  const features={reviews,organization:org!==null,chatTransfer:reviews && config.devReviewChatEnabled,
    followUp:reviews && config.devReviewChampEnabled && config.champEnabled && config.schedulesEnabled &&
      config.backgroundEnabled && config.cloudEnabled && !!config.allowlist.trim() && !!policy.next?.isEnabled,
    prototypes:websites && config.sitePrototypesEnabled};
  return {features,context,github,createOwners,sites,org,desktop,audits:config.devAuditsEnabled,changes,policyRevision:policy.revision,websites,references,git,sandbox:config.devSandboxEnabled};
}

export async function catalog(db:Store,user:number):Promise<Catalog> {
  const scope=await devAccess(db,user);
  const sites=scope.sites ? (await sql<Catalog['sites'][number]>`SELECT id,name,stage FROM site_projects
    WHERE owner_id=${user} AND NOT deleting AND coalesce(draft_revision,live_revision) IS NOT NULL
    ORDER BY updated_at DESC`.execute(db)).rows:[];
  return {...scope.features,context:scope.context,audits:scope.audits,websites:scope.websites,references:scope.references,changes:scope.changes,git:scope.git,github:!!scope.github,sites,desktop:scope.desktop,sandbox:scope.sandbox ? runner()?.origin : undefined};
}

function verifyPin(input:Input,pin:Pin) {
  if ((input.action==='file' || input.head!==undefined) && (input.head!==pin.head || input.base!==pin.base || input.targetTip!==pin.targetTip)) throw stale();
}

async function website(db:Store,user:number,id:string,input:Input):Promise<ProjectData|FileData> {
  assertRevision(id);
  const load=()=>db.selectFrom('site_projects').select(['id','name','version','draft_revision','live_revision','history_json','stage','approved_revision'])
    .where('id','=',id).where('owner_id','=',user).where('deleting','=',false).executeTakeFirst();
  const site=await load();
  if (!site) throw denied();
  if (input.version!==undefined && (input.version!==site.version || !['preview','maintain','deploy'].includes(site.stage))) throw stale();
  const head=site.stage==='maintain'?site.live_revision:site.draft_revision || site.live_revision;
  if (!head) throw stale();
  const base=site.live_revision!==head ? site.live_revision : null;
  verifyPin(input,{head,base});
  const file=input.action==='file';
  async function revision(ref:string|null) {
    const entries:Entry[]=[];
    let source:string|null=null;
    if (ref) {
      const manifest=await readSiteManifest(id,ref);
      for (const path of manifest.files) {
        if (file && path!==input.path) continue;
        const {content}=await readSiteFile(id,ref,path);
        if (file) {
          if (content.length>131072) throw new SiteError('File exceeds the 128 KiB review limit.',413);
          source=new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(content);
        } else entries.push({path,size:content.length,sha:hash(content)});
      }
    }
    return {entries,source};
  }
  const [a,b]=await Promise.all([revision(base),revision(head)]);
  if ((await load())?.version!==site.version) throw stale();
  if (file) {
    if (a.source===null && b.source===null) throw invalid();
    return {head,base,path:input.path as string,previous:a.source,current:b.source};
  }
  return {head,base,version:['preview','deploy','maintain'].includes(site.stage)?site.version:undefined,name:site.name,title:base?'Draft compared with live':site.live_revision===head?'Live revision':'Private draft',
    before:a.entries,after:b.entries,pulls:[],checks:{items:[previewCheck(site,head)]}};
}

async function connector(grant:Grant,body:Input):Promise<ConnectorResult> {
  const identity=buildConnectorIdentityHeaders(grant.email);
  const token=grant.credential?safeDecrypt(grant.credential):process.env.GITHUB_CONNECTOR_BEARER_TOKEN;
  if (!identity['X-Connector-User-Sig'] || !token) throw denied();
  const response=await fetch(url+'/dev-review',{method:'POST',redirect:'error',cache:'no-store',
    signal:AbortSignal.timeout(32000),headers:{...identity,authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify(body)});
  if (response.status===410) throw new SiteError('This pull request has closed. Choose a new candidate.',410);
  if (response.status===403) throw denied();
  if (response.status===409) throw stale();
  if (response.status===413) throw new SiteError('Repository or file exceeds the review limits.',413);
  if (response.status===415) throw new SiteError('This file is not readable text.',415);
  if (!response.ok) throw new SiteError('GitHub review unavailable. Recheck the connection and repository access.',502);
  return response.json();
}

export async function review(db:Store,user:number,input:Input,read=connector) {
  const {action,site,repo,page,pr,path,head,base,targetTip}=input;
  if (action!=='catalog' && action!=='review' && action!=='file') throw invalid();
  const scope=await devAccess(db,user);
  if (input.context!==scope.context) throw stale();
  if (action==='file' && (typeof path!=='string' || !allowedPath(path) || !textFile(path) || typeof head!=='string')) throw invalid();
  if (action!=='file' && path!==undefined) throw invalid();
  let result:ConnectorResult;
  if (site!==undefined) {
    if (!scope.sites || action==='catalog' || typeof site!=='string' || repo!==undefined || pr!==undefined) throw denied();
    result=await website(db,user,site,input);
  } else {
    if (!scope.github) throw denied();
    if (!Number.isSafeInteger(page) || (action!=='catalog' && !Number.isSafeInteger(repo)) ||
      (pr!==undefined && !Number.isSafeInteger(pr))) throw invalid();
    result=await read(scope.github,{action,repo,page,pr,path,head,base,targetTip});
  }
  if ((await devAccess(db,user)).context!==scope.context) throw stale();
  if ('repositories' in result) {
    if (action!=='catalog') throw invalid();
    return result;
  }
  verifyPin(input,result);
  const source=site?'website':'github';
  await sql`INSERT INTO task_operations(actor,organization_id,operation,target,outcome)
    VALUES (${user},${scope.org},${'dev_'+source+'_'+action},${randomUUID()},'allowed')`.execute(db);
  if ('path' in result) {
    if (action!=='file' || path!==result.path) throw invalid();
    return describe(result);
  }
  if (action!=='review') throw invalid();
  if(site && scope.features.reviews && process.env.PRIVATE_PROJECTS_ENABLED!=='false'){
    const reports=await sql<NonNullable<ProjectData['documents']>[number]>`SELECT f.name,f.revision,r.report
      FROM project_sites x JOIN private_projects p ON x.project=p.id JOIN current_project_files f ON f.project=p.id
      JOIN project_file_reviews r ON r.file=f.id AND r.digest=f.digest
      WHERE x.site=${site} AND p.owner=${user} AND p.org IS NOT DISTINCT FROM ${scope.org}::int
        AND (r.report->>'head' IS NULL OR r.report->>'head'=${result.head})
      ORDER BY r.id DESC LIMIT 15`.execute(db);
    if(reports.rows.length) result.documents=reports.rows;
  }
  return summarize(result);
}
