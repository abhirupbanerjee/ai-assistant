import { sql } from 'kysely';
import { actorScope, authorize, missing, type Project, type Store } from './context';
import { change } from './store';

export type SiteContext = { project?: Project; thread: string; db: Store; owner: number };
export async function siteContext(
  db: Store,
  owner: number,
  thread: string,
  expected?: string,
): Promise<SiteContext> {
  const a = await actorScope(db, owner);
  const {
    rows: [row],
  } = await sql<{ project: string | null; restricted: boolean }>`SELECT c.project,
 EXISTS(SELECT 1 FROM thread_source_policies sp WHERE sp.thread_id=t.id AND sp.policy::jsonb->>'mode' IS DISTINCT FROM 'auto') AS restricted
 FROM threads t LEFT JOIN project_chats c ON c.thread=t.id WHERE t.id=${thread} AND t.user_id=${owner}
 AND t.organization_id IS NOT DISTINCT FROM ${a.org}::int`.execute(db);
  if (!row || row.restricted || (expected && expected !== row.project)) throw missing();
  return { db, thread, owner, project: row.project ? await authorize(db, a, row.project) : undefined };
}
export async function allowedSites(ctx: SiteContext) {
  const { rows } = await sql<{
    id: string;
  }>`SELECT s.id FROM site_projects s LEFT JOIN project_sites x ON x.site=s.id
 WHERE s.owner_id=${ctx.owner} AND NOT s.deleting AND x.project IS NOT DISTINCT FROM ${ctx.project?.id ?? null}::uuid`.execute(
    ctx.db,
  );
  return new Set(rows.map((r) => r.id));
}

export async function createLinkedSite<T extends { id: string }>(
  ctx: SiteContext,
  create: (tx: Store) => Promise<T>,
) {
  const p = ctx.project;
  if (!p) throw missing();
  return change(ctx.db, p, p.id, p.version, 'Created linked Site', async (tx) => {
    const fresh = await siteContext(tx, p.owner, ctx.thread, p.id);
    if (fresh.project?.id !== p.id) throw missing();
    const site = await create(tx);
    const r = await sql`INSERT INTO project_sites(site,project) SELECT id,${p.id}::uuid FROM site_projects
 WHERE owner_id=${p.owner} AND id=${site.id} AND NOT deleting RETURNING site`.execute(tx);
    if (!r.rows.length) throw missing();
    return site;
  });
}
