import {createSiteProject,getSiteProject,withSiteStorageLock,type SiteProject,type SitePatch} from '../db/compat/site-projects';
import {initializeSiteDatabase} from '../db/compat/site-runtime';
import {applyFileEdit} from '../site-hosting/layout-review';
import {transitionSite} from '../site-hosting/lifecycle-policy';
import {prepareHostedBuild} from '../site-hosting/assemble';
import {readSiteFile,saveSiteBuild,removeSiteRevision} from '../site-hosting/store';
import {hostingConfig,SiteError,validateBuild} from '../site-hosting/policy';
import {allowedPath,describe,textFile} from './review';

function receipt(project:SiteProject) {
  return {site:project.id,slug:project.subdomain,revision:project.draft_revision!,version:project.version};
}

export async function preview(project:SiteProject,source:unknown,first:boolean):Promise<SitePatch> {
  const build=await saveSiteBuild(project.id,source);
  try {
    initializeSiteDatabase(project.id,build.manifest,build.revision);
    if (first) {
      const planned={...project,...transitionSite(project,'plan')};
      const designed={...planned,...transitionSite(planned,'design')};
      return {...transitionSite(designed,'build',build.revision),plan:project.brief,
        design:'Responsive single-page design reviewed in Dev.'};
    }
    return transitionSite(project,'annotate',build.revision,true);
  } catch (e) {
    await removeSiteRevision(project.id,build.revision);
    throw e;
  }
}

export async function createWebsite(user:number,name:string,brief:string,html:string,slug?:string,transaction?:import('kysely').Kysely<import('../db/db-types').DB>) {
  hostingConfig();
  if (!name.trim() || name.length>100 || !brief.trim() || brief.length>4000 || !html.trim() ||
      Buffer.byteLength(html)>131072 || html.includes('\0') || Buffer.from(html).toString()!==html ||
      describe({path:'index.html',head:'',base:null,current:html,previous:null}).redacted)
    throw new SiteError('Check the site name, brief, HTML size and possible credentials.');
  const build=prepareHostedBuild(name,{files:{'index.html':html}});
  validateBuild(build);
  return receipt(await createSiteProject(user,name.trim(),brief.trim(),slug,p=>preview(p,build,true),transaction));
}

export async function reviseWebsite(user:number,site:string,version:number,head:string,path:string,draft:string) {
  hostingConfig();
  const project=await getSiteProject(site,user);
  if (project.version!==version || project.deleting || !['preview','maintain','deploy'].includes(project.stage) ||
      head!==(project.stage==='maintain'?project.live_revision:project.draft_revision))
    throw new SiteError('The website changed. Reopen the current revision.',409);
  if (!allowedPath(path) || !textFile(path) || !draft || Buffer.byteLength(draft)>131072)
    throw new SiteError('Invalid file change.');
  return withSiteStorageLock(project,async update=>{
    await readSiteFile(site,head,path);
    const input=await applyFileEdit(project,head,{files:{[path]:draft}});
    const patch=await preview(project,prepareHostedBuild(project.name,input),false);
    try {return receipt(await update(patch,'build'));}
    catch (e) {await removeSiteRevision(site,patch.draft_revision!);throw e;}
  });
}
