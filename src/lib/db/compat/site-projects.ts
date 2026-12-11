import { randomUUID, randomBytes } from 'node:crypto';
import { getReadyDb, sql } from '../kysely';
import type { Selectable } from 'kysely';
import type { SiteProjectsTable } from '../db-types';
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
  return (await getReadyDb()).selectFrom('site_projects').selectAll().where('subdomain', '=', subdomain).executeTakeFirst();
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
      history_json: JSON.stringify([{ at: new Date().toISOString(), action: 'created', revision: null }]),
    }).onConflict(oc => oc.column('subdomain').doNothing()).returningAll().executeTakeFirst();
    if (!row) throw new SiteError('SUBDOMAIN_TAKEN', 409);
    return row;
  });
}
export type SitePatch = Partial<Pick<SiteProject, 'stage' | 'plan' | 'design' | 'draft_revision' | 'live_revision' | 'approved_revision' | 'paused'>>;
/** Compare-and-swap: approval always refers to the exact draft that was previewed. */
export async function updateSiteProject(project: SiteProject, patch: SitePatch, action: string, note?: string) {
  const revision = patch.live_revision ?? ('draft_revision' in patch ? patch.draft_revision ?? null : project.draft_revision);
  const history = [...siteHistory(project), { at: new Date().toISOString(), action, revision, ...(note ? { note: note.slice(0, 4000) } : {}) }].slice(-200);
  const row = await (await getReadyDb()).updateTable('site_projects').set({ ...patch, version: project.version + 1, updated_at: new Date().toISOString(), history_json: JSON.stringify(history) }).where('id', '=', project.id).where('owner_id', '=', project.owner_id).where('version', '=', project.version).returningAll().executeTakeFirst();
  if (!row) throw new SiteError('SITE_CHANGED_RELOAD', 409);
  return row;
}
export async function removeSiteProject(project: SiteProject) {
  const result = await (await getReadyDb()).deleteFrom('site_projects').where('id', '=', project.id).where('owner_id', '=', project.owner_id).where('version', '=', project.version).executeTakeFirst();
  if (!result.numDeletedRows) throw new SiteError('SITE_CHANGED_RELOAD', 409);
}
