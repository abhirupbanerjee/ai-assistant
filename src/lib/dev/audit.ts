import {randomUUID} from 'node:crypto';
import {sql,type Kysely} from 'kysely';
import type {DB} from '../db/db-types';
import {SiteError} from '../site-hosting/policy';
import {devAccess,review} from './service';
import type {Detail} from './review';
import {auditReport} from './audit-checks';
import {supported} from './audit-files';
import {performanceReport} from './performance';

export async function auditProject(db:Kysely<DB>,user:number,input:Record<string,unknown>) {
  const {context,site,repo,page,pr,head,base,targetTip,action,paths}=input;
  const scope=await devAccess(db,user);
  if (!scope.audits || scope.context!==context || typeof head!=='string' ||
      (action!=='audit' && action!=='metrics') || (site===undefined)===(repo===undefined) ||
      (action==='metrics' && (typeof site!=='string' || paths!==undefined)) ||
      Object.keys(input).some(k=>!['context','site','repo','page','pr','head','base','targetTip','action','paths'].includes(k)))
    throw new SiteError('Review access or request changed. Reopen Dev.',403);
  const pin={context,site,repo,page,pr,head,base,targetTip};
  const project=await review(db,user,{...pin,action:'review'});
  if (!('files' in project)) throw new SiteError('Invalid project.');
  const id=randomUUID();
  const log=(status:string)=>sql`INSERT INTO task_operations(actor,organization_id,target,operation,outcome)
    VALUES (${user},${scope.org},${id},${'dev_'+action},${status})`.execute(db);
  try {
    let result;
    if (action==='metrics' && typeof site==='string') {
      result=await performanceReport(db,user,scope.org,site);
    } else {
      if (!Array.isArray(paths) || !paths.length || paths.length>6 || new Set(paths).size!==paths.length ||
          paths.some(path=>typeof path!=='string' || !supported(path) ||
            !project.files.some(f=>f.path===path && f.readable && f.change!=='deleted'))) throw new SiteError('Select one to six eligible files.');
      const details:Detail[]=[];
      for (const path of paths) {
        const detail=await review(db,user,{...pin,action:'file',path});
        if (!('current' in detail)) throw new SiteError('Unable to read file.');
        details.push(detail);
      }
      result=auditReport(project,details);
    }
    // Discard results on access, revision or deployment changes during the read.
    const fresh=await review(db,user,{...pin,action:'review'});
    if (!('files' in fresh) || fresh.version!==project.version) throw new SiteError('Project changed. Reopen Dev.',409);
    await log('completed');
    return result;
  } catch (e) {
    await log('unavailable');
    throw e;
  }
}
