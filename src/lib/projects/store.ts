import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { hash } from '../artifact-preview/policy';
import { SiteError } from '../site-hosting/policy';
import { actorScope, authorize, missing, type Actor, type Project, type Store } from './context';
import { verify } from './acceptance';
import { validateSolution, impact, type Solution } from './model';
import { importWorkbook, workbook } from './workbook';

export const stale = () => new SiteError('Project changed. Reload and check the current revision.', 409);
// Only rename the project placeholder, including when a user renames the
// thread concurrently with the first send.
export async function nameProjectChat(db: Store, thread: string, owner: number, message: string) {
  const words = message.replace(/\s+/g, ' ').trim();
  if (!words) return;
  const title = Array.from(words).slice(0, 50).join('');
  await sql`UPDATE threads t SET title=p.name || ' · ' || ${title}
    FROM project_chats c JOIN private_projects p ON p.id=c.project
    WHERE c.thread=t.id AND t.id=${thread} AND t.user_id=${owner} AND p.owner=t.user_id
      AND t.organization_id IS NOT DISTINCT FROM p.org AND t.title=p.name || ' · New chat'`.execute(db);
}

export async function linkChat(db: Store, p: Project, thread: string) {
  const r =
    await sql`INSERT INTO project_chats(thread,project) SELECT id,${p.id}::uuid FROM threads WHERE id=${thread} AND user_id=${p.owner}
 AND organization_id IS NOT DISTINCT FROM ${p.org}::int ON CONFLICT DO NOTHING RETURNING thread`.execute(db);
  if (!r.rows.length) throw new SiteError('Chat unavailable or already assigned.', 409);
}
export async function create(db: Store, a: Actor, name: string, thread?: string) {
  return db.transaction().execute(async (tx) => {
    const id = randomUUID();
    const {
      rows: [p],
    } =
      await sql<Project>`INSERT INTO private_projects(id,owner,org,name) VALUES(${id},${a.owner},${a.org},${name}) RETURNING *`.execute(
        tx,
      );
    if (thread) await linkChat(tx, p, thread);
    await sql`INSERT INTO project_activity(project,revision,action) VALUES(${id},1,'Created')`.execute(tx);
    return p;
  });
}

export async function change<T>(
  db: Store,
  a: Actor,
  id: string,
  version: number,
  action: string,
  work: (tx: Store, p: Project) => Promise<T>,
) {
  return db.transaction().execute(async (tx) => {
    const p = await authorize(tx, a, id, true);
    if (p.version !== version) throw stale();
    const result = await work(tx, p);
    if ((await actorScope(tx, a.owner)).org !== a.org) throw missing();
    await sql`UPDATE private_projects SET version=version+1,updated=now() WHERE id=${id}`.execute(tx);
    await sql`INSERT INTO project_activity(project,revision,action) VALUES(${id},${version + 1},${action})`.execute(
      tx,
    );
    return result;
  });
}
export async function saveFile(
  tx: Store,
  p: Project,
  name: string,
  data: Buffer,
  origin: string,
  designRevision?: number,
) {
  if (!data.length || data.length > 16 * 1024 * 1024 || !name || /[\\/\x00-\x1f]/.test(name))
    throw new SiteError('Invalid filename or file size');
  const id = randomUUID();
  const {
    rows: [file],
  } = await sql<{
    id: string;
    name: string;
    revision: number;
    digest: string;
  }>`INSERT INTO project_files(id,project,name,data,origin,digest,design_revision,revision)
 SELECT ${id}::uuid,${p.id}::uuid,${name}::text,${data}::bytea,${origin}::text,${hash(data)}::text,${designRevision ?? null}::int,coalesce(max(revision) FILTER(WHERE name=${name}),0)+1 FROM project_files
 WHERE project=${p.id} HAVING coalesce(sum(octet_length(data)),0)+${data.length}<=134217728 RETURNING id,name,revision,digest`.execute(
    tx,
  );
  if (!file) throw new SiteError('Project storage limit reached', 413);
  return { ...file, data };
}
export async function getFile(db: Store, p: Project, id: string) {
  const {
    rows: [file],
  } = await sql<{
    id: string;
    name: string;
    revision: number;
    digest: string;
    data: Buffer;
  }>`SELECT id,name,revision,digest,data FROM project_files WHERE project=${p.id} AND id=${id}`.execute(db);
  if (!file || file.digest !== hash(file.data)) throw missing();
  return file;
}
type Design = {
  stale: boolean;
  model: Solution;
  revision: number;
  digest: string;
  approved: string | null;
  workbook: string;
  name: string;
  fileVersion: number;
};
export async function current(db: Store, p: Project, revision?: number) {
  const {
    rows: [d],
  } =
    await sql<Design>`SELECT d.*,NOT EXISTS(SELECT 1 FROM current_project_files cf WHERE cf.id=d.workbook) AS stale,f.name,f.revision AS "fileVersion" FROM project_designs d JOIN project_files f ON f.id=d.workbook AND f.project=d.project
 WHERE d.project=${p.id} ${revision ? sql`AND d.revision=${revision}` : sql``} ORDER BY d.revision DESC LIMIT 1`.execute(
      db,
    );
  if (!d) return undefined;
  d.model = validateSolution(d.model);
  return { ...d, source: d.name + ' v' + d.fileVersion + ' · ' + d.digest };
}
export async function saveDesign(tx: Store, p: Project, raw: unknown, fileId?: string) {
  const prior = await current(tx, p);
  const file = fileId
    ? await getFile(tx, p, fileId)
    : await saveFile(tx, p, 'Design.xlsx', await workbook(validateSolution(raw)), 'Dev solution');
  if (
    fileId &&
    !(await sql`SELECT 1 FROM current_project_files WHERE id=${fileId} AND project=${p.id}`.execute(tx)).rows
      .length
  )
    throw new SiteError('Select this version as the project source before importing.', 409);
  if (!fileId)
    await sql`DELETE FROM project_preferences WHERE project=${p.id} AND name=${file.name}`.execute(tx);
  const model = await importWorkbook(file.data);
  const revision = (prior?.revision ?? 0) + 1;
  await sql`INSERT INTO project_designs(project,revision,model,digest,workbook) VALUES(${p.id},${revision},${JSON.stringify(model)}::jsonb,${file.digest},${file.id})`.execute(
    tx,
  );
  await saveFile(
    tx,
    p,
    'Design.json',
    Buffer.from(JSON.stringify(model, null, 2)),
    'Design ' + revision,
    revision,
  );
  return { revision, impact: impact(prior?.model, model), report: verify(model) };
}
export async function details(db: Store, a: Actor, id: string, dev: boolean, sitesEnabled: boolean) {
  const p = await authorize(db, a, id);
  const chats = (
    await sql`SELECT t.id,t.title FROM project_chats c JOIN threads t ON t.id=c.thread WHERE c.project=${p.id} AND t.user_id=${a.owner} AND t.organization_id IS NOT DISTINCT FROM ${a.org}::int ORDER BY t.updated_at DESC`.execute(
      db,
    )
  ).rows;
  const files = (
    await sql`SELECT id,name,revision,digest,origin,created,octet_length(data) AS size,design_revision IS NOT NULL AS derived,
 EXISTS(SELECT 1 FROM project_preferences WHERE file=f.id) AS pinned,
 (SELECT state FROM project_index_jobs WHERE file_id=f.id) AS indexing,
 (SELECT jsonb_agg(r.report ORDER BY r.id DESC) FROM (SELECT id,report FROM project_file_reviews WHERE file=f.id AND digest=f.digest ORDER BY id DESC LIMIT 3) r) AS checks,
 NOT EXISTS(SELECT 1 FROM current_project_files cf WHERE cf.id=f.id) AS stale FROM project_files f WHERE project=${p.id} ORDER BY created DESC,revision DESC`.execute(
      db,
    )
  ).rows;
  const candidates = (
    await sql`WITH linked AS(SELECT c.thread FROM project_chats c JOIN threads t ON t.id=c.thread WHERE c.project=${p.id} AND t.user_id=${a.owner} AND t.organization_id IS NOT DISTINCT FROM ${a.org}::int
 AND NOT EXISTS (SELECT 1 FROM thread_source_policies sp WHERE sp.thread_id=c.thread AND (sp.policy::jsonb->>'mode') IS DISTINCT FROM 'auto'))
 SELECT 'upload' AS kind,u.id,u.filename,(SELECT state FROM project_index_jobs WHERE upload_id=u.id) indexing,null::jsonb AS manifest FROM linked l JOIN thread_uploads u ON u.thread_id=l.thread
 UNION ALL SELECT 'output',o.id,o.filename,(SELECT state FROM project_index_jobs WHERE output_id=o.id),
 (SELECT manifest FROM project_output_sources WHERE output_id=o.id AND project=${p.id}) FROM linked l JOIN thread_outputs o ON o.thread_id=l.thread WHERE o.expires_at IS NULL OR o.expires_at>now() LIMIT 200`.execute(
      db,
    )
  ).rows;
  const reviews = dev
    ? (
        await sql`SELECT d.id,d.version,d.body->'draft'->>'title' AS title,r.project IS NOT NULL AS linked FROM dev_review_projects d LEFT JOIN project_reviews r ON d.id=r.review AND r.project=${p.id}
 WHERE d.owner=${p.owner} AND d.org IS NOT DISTINCT FROM ${p.org}::int ORDER BY d.updated DESC LIMIT 100`.execute(
          db,
        )
      ).rows
    : [];
  const sites = sitesEnabled
    ? (
        await sql`SELECT s.id,s.name,s.subdomain,s.draft_revision,s.version,s.stage,
 (s.stage='preview' AND s.live_revision IS NULL AND s.approved_revision IS NULL AND s.draft_revision IS NOT NULL) AS private_preview,
 x.project IS NOT NULL AS linked,x.required,x.head,x.revision,x.report,x.refresh_deck,x.deck_head FROM site_projects s LEFT JOIN project_sites x ON s.id=x.site
 WHERE s.owner_id=${p.owner} AND NOT s.deleting AND (x.project IS NULL OR x.project=${p.id}) ORDER BY s.updated_at DESC`.execute(
          db,
        )
      ).rows
    : [];
  const activity = (
    await sql`SELECT revision,action,created FROM project_activity WHERE project=${p.id} ORDER BY revision DESC LIMIT 100`.execute(
      db,
    )
  ).rows;
  const design = dev ? await current(db, p) : undefined;
  const previous = design && design.revision > 1 ? await current(db, p, design.revision - 1) : undefined;
  return {
    p,
    chats,
    files,
    candidates,
    reviews,
    sites,
    activity,
    design,
    impact: design ? impact(previous?.model, design.model) : undefined,
    report: design ? verify(design.model) : undefined,
  };
}

// A pin selects the canonical revision even after a newer copy is retained.
// Generated derivatives follow the source and cannot be pinned independently.
export async function prefer(tx: Store, p: Project, key: string, pinned: boolean) {
  const {
    rows: [file],
  } = await sql<{
    name: string;
  }>`SELECT name FROM project_files WHERE project=${p.id} AND id=${key} AND design_revision IS NULL`.execute(
    tx,
  );
  if (!file) throw missing();
  if (pinned)
    await sql`INSERT INTO project_preferences(project,name,file) VALUES(${p.id},${file.name},${key}) ON CONFLICT(project,name) DO UPDATE SET file=excluded.file`.execute(
      tx,
    );
  else await sql`DELETE FROM project_preferences WHERE project=${p.id} AND file=${key}`.execute(tx);
}
export async function refreshDesign(tx: Store, p: Project) {
  const prior = await current(tx, p);
  if (!prior?.stale) return;
  const {
    rows: [source],
  } = await sql<{
    id: string;
  }>`SELECT id FROM current_project_files WHERE project=${p.id} AND name=${prior.name}`.execute(tx);
  if (!source) return;
  // Leave an incompatible uploaded workbook available for inspection. Never
  // discard the source or approve a replacement because an earlier one passed.
  const file = await getFile(tx, p, source.id);
  try {
    await importWorkbook(file.data);
  } catch {
    return;
  }
  const next = await saveDesign(tx, p, undefined, source.id);
  await sql`UPDATE project_designs SET refreshed_from=${prior.revision} WHERE project=${p.id} AND revision=${next.revision}`.execute(
    tx,
  );
  return next;
}
