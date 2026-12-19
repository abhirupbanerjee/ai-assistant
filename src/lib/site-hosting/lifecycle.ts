import {randomUUID} from 'node:crypto';
import type { SiteContext } from '../projects/site-context';
import type { Store } from '../projects/context';
import { getSiteProject, createSiteProject, listSiteProjects, updateSiteProject, finishSiteDeletion, withSiteStorageLock, prepareLiveSeeds, siteHistory, initializeSiteDatabase, provisionSiteUser, readSiteHits } from '../db/compat';
import { assertStage, hostingConfig, SiteError, siteOrigin } from './policy';
import { saveSiteBuild, readSiteManifest, removeSiteFiles, removeSiteRevision, siteDiskUsage, listRevisionFiles, witnessSiteCleanupBatch } from './store';
import { applyFileEdit, layoutSnapshot, sourceExcerpt } from './layout-review';
import { makePreviewToken } from './tokens';
import { prepareHostedBuild } from './assemble';
import { transitionSite } from './lifecycle-policy';
import { forkSource, regionNote } from './review';
import { reserveReview } from '../browser/limits';
import { audit } from '../browser/policy';
import { reviewPreview, verifyPreview } from './preview-smoke';
import { packageWebsite } from '../site-gen/packager/zip';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { releaseDir } from './paths';
import { LIMITS } from './policy';

export type ProjectInput = Record<string, unknown>;
function text(value: unknown, max = 20000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new SiteError('TEXT_REQUIRED_OR_TOO_LONG');
  return value.trim();
}
export async function manageSiteProject(ownerId: number, input: ProjectInput, ownerAction = false, context?: SiteContext) {
  hostingConfig();
  const action = input.action;
  if (context && ownerId !== context.owner) throw new SiteError('SITE_NOT_FOUND', 404);
  if (action === 'create') {
    const create = (tx?: Store) => createSiteProject(ownerId, text(input.name, 100), text(input.brief),
      input.subdomain === undefined ? undefined : text(input.subdomain, 40), undefined, tx);
    const project = context?.project
      ? await (await import('../projects/site-context')).createLinkedSite(context, create)
      : await create();
    return { project };
  }
  const allowed = context ? await (await import('../projects/site-context')).allowedSites(context) : undefined;
  if (action === 'list') return { projects: (await listSiteProjects(ownerId)).filter(s => !allowed || allowed.has(s.id)) };
  if (allowed && !allowed.has(text(input.id, 40))) throw new SiteError('SITE_NOT_FOUND', 404);
  const project = await getSiteProject(text(input.id, 40), ownerId);
  if (action === 'inspect') return { project, liveUrl: !project.deleting && project.live_revision ? siteOrigin(project.subdomain) : null };
  if (!Number.isInteger(input.version) || input.version !== project.version) throw new SiteError('SITE_CHANGED_RELOAD', 409);
  if (project.deleting && action !== 'delete') throw new SiteError('SITE_DELETION_PENDING', 409);
  switch (action) {
    case 'source':
      return sourceExcerpt(project, text(input.revision, 40), text(input.path, 180), input.offset ?? 0);
    case 'plan':
      return { project: await updateSiteProject(project, { ...transitionSite(project, 'plan'), plan: text(input.content) }, 'plan') };
    case 'design':
      return { project: await updateSiteProject(project, { ...transitionSite(project, 'design'), design: text(input.content) }, 'design') };
    case 'reviewPages':
    case 'responsive': {
      const revision = project.draft_revision;
      if (!revision || revision !== input.revision) throw new SiteError('REVISION_MISMATCH', 409);
      const pages = (await readSiteManifest(project.id, revision)).files.filter(file => file.endsWith('.html'));
      if (action === 'reviewPages') return { pages };
      const page = text(input.page, 180);
      if (!pages.includes(page)) throw new SiteError('PAGE_NOT_FOUND', 404);
      if (!ownerAction) throw new SiteError('EXPLICIT_OWNER_ACTION_REQUIRED', 403);
      const scope = await reserveReview(ownerId);
      const started = Date.now();
      try {
        const report = await reviewPreview(project.id, revision, project.subdomain, page);
        const current = await getSiteProject(project.id, ownerId);
        if (current.version !== project.version || current.draft_revision !== revision) throw new SiteError('SITE_CHANGED_RELOAD', 409);
        await scope.recheck();
        await audit(scope, 'cloud', 'responsive', 'ok', undefined, siteOrigin(project.subdomain, true), started);
        return { report };
      } catch (error) {
        await audit(scope, 'cloud', 'responsive', 'failed', undefined, undefined, started);
        throw error;
      }
    }
    case 'annotate':
    case 'build': return withSiteStorageLock(project, async update => {
      const annotation = action === 'annotate';
      if (annotation && !ownerAction) throw new SiteError('EXPLICIT_OWNER_ACTION_REQUIRED', 403);
      assertStage(project.stage, annotation ? ['preview', 'deploy', 'maintain'] : ['build', 'preview']);
      const revision = project.draft_revision;
      if (annotation && (!revision || revision !== input.revision)) throw new SiteError('REVISION_MISMATCH', 409);
      const note = annotation ? regionNote(revision!, input) : undefined;
      const inputBuild = annotation
        ? await forkSource(project.id, revision!, input.page)
        : input.baseRevision === undefined ? input.build : await applyFileEdit(project, text(input.baseRevision, 40), input.build);
      const source = prepareHostedBuild(project.name, inputBuild);
      const build = await saveSiteBuild(project.id, source);
      try {
        initializeSiteDatabase(project.id, build.manifest, build.revision);
        return { project: await update(transitionSite(project, annotation ? 'annotate' : 'build', build.revision, ownerAction), 'build', note), next: 'Open Websites to preview and approve this revision. It is NOT live.' };
      } catch (e) { await removeSiteRevision(project.id, build.revision); throw e; }
    });
    case 'feedback':
      return { project: await updateSiteProject(project, transitionSite(project, 'feedback'), 'feedback', text(input.content, 4000)) };
    case 'revise':
      return { project: await updateSiteProject(project, transitionSite(project, 'revise'), 'revise', text(input.content, 4000)) };
  }
  // Never grant deployment or approval authority to LLM tool arguments.
  if (!ownerAction) throw new SiteError('EXPLICIT_OWNER_ACTION_REQUIRED', 403);
  switch (action) {
    case 'layout':
      return layoutSnapshot(project, text(input.revision, 40), text(input.path, 180));
    case 'preview': {
      if (!project.draft_revision) throw new SiteError('BUILD_REQUIRED', 409);
      const token = makePreviewToken(project.id, project.draft_revision);
      return { previewUrl: `${siteOrigin(project.subdomain, true)}/?__preview=${encodeURIComponent(token)}` };
    }
    case 'verify': {
      assertStage(project.stage, ['preview', 'deploy']);
      const revision = project.draft_revision;
      if (!revision || revision !== input.revision) throw new SiteError('REVISION_MISMATCH', 409);
      // Reserve before I/O. A recheck (including a crashed one) revokes approval.
      const run=randomUUID();
      const checking=await updateSiteProject(project,{stage:'preview',approved_revision:null},'smoke_not_run',project.id,
        {run,started:new Date().toISOString(),duration:0,steps:[],pending:true});
      const check=await verifyPreview(project.id,revision,project.subdomain,run);
      return { project: await updateSiteProject(checking, {}, `smoke_${check.status}`, project.id, check.evidence), check };
    }
    case 'approve':
      return { project: await updateSiteProject(project, transitionSite(project, 'approve', input.revision, ownerAction), 'approved') };
    case 'deploy': return withSiteStorageLock(project, async update => {
      if (!project.draft_revision) throw new SiteError('BUILD_REQUIRED', 409);
      const patch = transitionSite(project, 'deploy', undefined, ownerAction);
      const manifest = await readSiteManifest(project.id, project.draft_revision);
      const seed_epoch = project.version + 1;
      prepareLiveSeeds(project.id, manifest, project.seed_epoch, seed_epoch, !project.live_revision);
      return { project: await update({ ...patch, seed_epoch, paused: false }, 'deployed'), liveUrl: siteOrigin(project.subdomain) };
    });
    case 'stats': {
      // Hit analytics and disk usage are maintenance signals, not visitor data.
      const hits = project.live_revision ? readSiteHits(project.id) : [];
      return { hits, diskBytes: await siteDiskUsage(project.id), limits: { revisions: LIMITS.revisions, bytes: LIMITS.bytes } };
    }
    case 'export': return withSiteStorageLock(project, async () => {
      const revision = (typeof input.revision === 'string' ? text(input.revision, 40) : undefined) || project.live_revision || project.draft_revision;
      if (!revision) throw new SiteError('BUILD_REQUIRED', 409);
      const manifest = await readSiteManifest(project.id, revision);
      // A disposable copy so the zip contains only the front-end files plus a
      // manifest, never the SQLite databases or preview tokens.
      const staging = join(releaseDir(project.id, revision), 'export.tmp');
      await mkdir(staging, { recursive: true });
      try {
        for (const entry of await listRevisionFiles(project.id, revision)) {
          const destination = join(staging, entry.path);
          await mkdir(dirname(destination), { recursive: true });
          await writeFile(destination, await readFile(entry.absolute));
        }
        await writeFile(join(staging, 'site-manifest.json'), JSON.stringify({ name: project.name, subdomain: project.subdomain, revision, login: manifest.login, collections: manifest.collections }, null, 2));
        return { zipBase64: (await packageWebsite(staging, project.subdomain)).toString('base64'), filename: `${project.subdomain}-${revision.slice(0, 8)}.zip` };
      } finally { await rm(staging, { recursive: true, force: true }); }
    });
    case 'rollback': {
      const revision = text(input.revision, 40);
      if (!siteHistory(project).some(event => (event.action === 'deployed' || event.action === 'rolled_back') && event.revision === revision)) throw new SiteError('DEPLOYED_REVISION_REQUIRED', 409);
      await readSiteManifest(project.id, revision);
      return { project: await updateSiteProject(project, { live_revision: revision }, 'rolled_back', `Restored ${revision}`) };
    }
    case 'pause':
      return { project: await updateSiteProject(project, { paused: input.paused !== false }, input.paused === false ? 'resumed' : 'paused') };
    case 'account': {
      if (input.preview === true) {
        // Test account for the preview database so the real login flow can be
        // exercised before approval; never touches the live database.
        if (!project.draft_revision) throw new SiteError('BUILD_REQUIRED', 409);
        const manifest = await readSiteManifest(project.id, project.draft_revision);
        if (!manifest.login) throw new SiteError('SITE_LOGIN_NOT_ENABLED', 409);
        await provisionSiteUser(project.id, text(input.username, 100), text(input.password, 100), project.draft_revision);
        return { success: true, preview: true };
      }
      if (!project.live_revision) throw new SiteError('DEPLOY_FIRST', 409);
      const manifest = await readSiteManifest(project.id, project.live_revision);
      if (!manifest.login) throw new SiteError('SITE_LOGIN_NOT_ENABLED', 409);
      await provisionSiteUser(project.id, text(input.username, 100), text(input.password, 100));
      return { success: true };
    }
    case 'delete': {
      const reserved = project.deleting ? project : await updateSiteProject(project, { deleting: true }, 'delete_reserved');
      await finishSiteDeletion(reserved, () => removeSiteFiles(reserved.id));
      return { success: true };
    }
    case 'cleanup': return withSiteStorageLock(project, async update => {
      const inventory: Record<string, boolean> = JSON.parse(project.revision_inventory);
      const keep = new Set([project.draft_revision, project.live_revision, project.approved_revision]);
      const candidates = Object.keys(inventory).filter(id => inventory[id] === false && !keep.has(id));
      const witnessed = await witnessSiteCleanupBatch(project.id, candidates);
      let removed = 0;
      for (const revision of witnessed) {
        if (await removeSiteRevision(project.id, revision)) removed++;
        delete inventory[revision];
      }
      const remaining = Object.keys(inventory);
      return { project: await update(witnessed.length ? {
        revision_inventory: JSON.stringify(inventory),
        storage_checkpoint: remaining.at(-1) ?? 'cleaned',
      } : {}, 'cleanup'), removed };
    });
    default: throw new SiteError('UNKNOWN_SITE_ACTION');
  }
}
