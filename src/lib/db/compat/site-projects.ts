import { randomUUID, randomBytes } from 'node:crypto';
import { getReadyDb, sql } from '../kysely';
import type { Selectable, Kysely } from 'kysely';
import type { DB, SiteProjectsTable } from '../db-types';
import { LIMITS, SiteError, validateSubdomain } from '../../site-hosting/policy';

export type SiteProject = Selectable<SiteProjectsTable>;
export interface SiteEvent { at: string; action: string; revision: string | null; note?: string }
export function siteHistory(project: SiteProject): SiteEvent[] { return JSON.parse(project.history_json); }
export async function listSiteProjects(ownerId: number) {
  return (await getReadyDb()).selectFrom('site_projects').selectAll().where('owner_id', '=', ownerId).orderBy('updated_at', 'desc').execute();
}
export async function getSiteProject(id: string, ownerId: number) {
  const project = await (await getReadyDb()).selectFrom('site_projects').selectAll().where('id', '=', id).where('owner_id', '=', ownerId).executeTakeFirst();
  if (!project) throw new SiteError('SITE_NOT_FOUND', 404);
  return project;
}
export async function getSiteBySubdomain(subdomain: string) {
  validateSubdomain(subdomain);
  return (await getReadyDb()).selectFrom('site_projects').selectAll().where('subdomain', '=', subdomain).where('deleting', '=', false).executeTakeFirst();
}
export async function createSiteProject(ownerId: number, name: string, brief: string, subdomain?: string) {
  const db = await getReadyDb();
  return db.transaction().execute(async trx => {
    // Serialize reservations/quotas per owner, including concurrent chat requests.
    await sql`SELECT pg_advisory_xact_lock(72821, ${ownerId})`.execute(trx);
    const count = await trx.selectFrom('site_projects').select(({ fn }) => fn.countAll().as('n')).where('owner_id', '=', ownerId).executeTakeFirstOrThrow();
    if (Number(count.n) >= LIMITS.sites) throw new SiteError('SITE_QUOTA_EXCEEDED', 409);
    const slug = validateSubdomain(subdomain || `site-${randomBytes(8).toString('hex')}`);
    const row = await trx.insertInto('site_projects').values({ id: randomUUID(), owner_id: ownerId, subdomain: slug, name, brief, stage: 'plan', plan: '', design: '', draft_revision: null, live_revision: null, approved_revision: null,
      storage_checkpoint: 'unbuilt', history_json: JSON.stringify([{ at: new Date().toISOString(), action: 'created', revision: null }]),
    }).onConflict(oc => oc.column('subdomain').doNothing()).returningAll().executeTakeFirst();
    if (!row) throw new SiteError('SUBDOMAIN_TAKEN', 409);
    return row;
  });
}
export type SitePatch = Partial<Pick<SiteProject, 'stage' | 'plan' | 'design' | 'draft_revision' | 'live_revision' | 'approved_revision' | 'paused' | 'seed_epoch' | 'deleting' | 'storage_checkpoint'>>;
/** Compare-and-swap: approval always refers to the exact draft that was previewed. */
export async function updateSiteProject(project: SiteProject, patch: SitePatch, action: string, note?: string) {
  return updateOn(await getReadyDb(), project, patch, action, note);
}
async function updateOn(db: Kysely<DB>, project: SiteProject, patch: SitePatch, action: string, note?: string) {
  if (action === 'build') {
    if (!patch.draft_revision) throw new SiteError('BUILD_REQUIRED', 409);
    patch = { ...patch, storage_checkpoint: patch.draft_revision };
  }
  const revision = patch.live_revision ?? ('draft_revision' in patch ? patch.draft_revision ?? null : project.draft_revision);
  const history = [...siteHistory(project), { at: new Date().toISOString(), action, revision, ...(note ? { note: note.slice(0, 4000) } : {}) }].slice(-200);
  const row = await db.updateTable('site_projects').set({ ...patch, version: project.version + 1, updated_at: new Date().toISOString(), history_json: JSON.stringify(history) }).where('id', '=', project.id).where('owner_id', '=', project.owner_id).where('version', '=', project.version).where('deleting', '=', false).returningAll().executeTakeFirst();
  if (!row) throw new SiteError('SITE_CHANGED_RELOAD', 409);
  return row;
}
/** Fence file creators against delete, and serialize seed preparation against other deploys.
 * Do not hold this lock over browser verification: its completion must still CAS its reservation. */
export async function withSiteStorageLock<T>(project: SiteProject, work: (update: (patch: SitePatch, action: string) => Promise<SiteProject>) => Promise<T>) {
  return (await getReadyDb()).transaction().execute(async trx => {
    const locked = await trx.selectFrom('site_projects').select('id').where('id', '=', project.id)
      .where('owner_id', '=', project.owner_id).where('version', '=', project.version)
      .where('deleting', '=', false).forUpdate().executeTakeFirst();
    if (!locked) throw new SiteError('SITE_CHANGED_RELOAD', 409);
    return work((patch, action) => updateOn(trx, project, patch, action));
  });
}

/** Reservation must already be committed. DELETE is invisible until cleanup succeeds;
 * rollback/process exit leaves the tombstone. Concurrent retries wait and recheck. */
export async function finishSiteDeletion(project: SiteProject, cleanup: () => Promise<void>) {
  return (await getReadyDb()).transaction().execute(async trx => {
    const removed = await trx.deleteFrom('site_projects').where('id', '=', project.id)
      .where('owner_id', '=', project.owner_id).where('version', '=', project.version)
      .where('deleting', '=', true).returning('id').executeTakeFirst();
    if (!removed) throw new SiteError('SITE_CHANGED_RELOAD', 409);
    await cleanup();
  });
}
