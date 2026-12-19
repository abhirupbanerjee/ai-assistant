import { sql } from 'kysely';
import type { RequestContext } from '../request-context';
import type { Store, Project } from './context';

// Store source coordinates, never raw excerpts, prompts or temporary URLs.
export function sourceManifest(ctx: RequestContext) {
  const ref = ctx.projectEvidence;
  if (!ref?.project || !ctx.projectOwner || !ctx.threadId) return;
  const facts = ref.workbookFacts;
  const ranges = facts && [
    ...facts.metrics.map((m) => m.range),
    ...facts.rows.map((r) => r[0]),
    ...facts.checks.map((t) => t.range),
  ];
  return {
    version: ref.project.version,
    ...(ref.definitions?.length
      ? {
          definitions: ref.definitions.map(({ term, version, alias, digest, location, source, status }) => ({
            term,
            version,
            alias,
            digest,
            location,
            source,
            status,
          })),
        }
      : {}),
    files: [
      ...ref.evidence
        .filter((x) => x.sourceVersion)
        .map((x) => ({
          id: x.documentId,
          digest: x.sourceVersion,
          page: x.page,
          ranges: facts?.documentId === x.documentId ? ranges : undefined,
        })),
      ...(ctx.projectReads ?? []),
    ],
    chats: ref.prior.map((x) => ({ thread: x.chat, id: x.id, role: x.role, at: x.created })),
  };
}
// A text reply has no thread_outputs row. Capture the exact approved versions
// supplied to this turn, in the transaction that persists the assistant reply.
export async function recordAnswer(db: Store, ctx: RequestContext, message: string, thread: string) {
  const refs = sourceManifest(ctx)?.definitions?.filter((r) => r.status === 'approved');
  const project = ctx.projectEvidence?.project;
  if (!project || !refs?.length || ctx.threadId !== thread) return;
  await sql`INSERT INTO project_bindings(project,term,version,kind,target,revision,details)
    SELECT p.id,v.term,v.version,'chat',m.id,v.digest,jsonb_build_object('thread',t.id)
    FROM private_projects p JOIN project_chats c ON c.project=p.id JOIN threads t ON t.id=c.thread
    JOIN messages m ON m.thread_id=t.id AND m.id=${message} AND m.role='assistant'
    JOIN project_term_versions v ON v.project=p.id AND v.state='approved'
    JOIN jsonb_to_recordset(${JSON.stringify(refs)}::jsonb) r(term uuid,version int) ON r.term=v.term AND r.version=v.version
    WHERE p.id=${project.id} AND p.owner=${ctx.projectOwner} AND t.user_id=p.owner AND t.id=${thread}
    AND p.org IS NOT DISTINCT FROM ${ctx.organizationId ?? null}::int AND t.organization_id IS NOT DISTINCT FROM p.org
    AND NOT EXISTS(SELECT 1 FROM thread_source_policies sp WHERE sp.thread_id=t.id AND sp.policy::jsonb->>'mode' IS DISTINCT FROM 'auto')
    ON CONFLICT DO NOTHING`.execute(db);
}

export async function recordOutput(db: Store, ctx: RequestContext, output: number, thread: string) {
  if (ctx.threadId !== thread) return;
  const manifest = sourceManifest(ctx);
  const p = ctx.projectEvidence?.project;
  if (!manifest || !p) return;
  await sql`INSERT INTO project_output_sources(output_id,project,manifest)
 SELECT ${output},p.id,${JSON.stringify(manifest)}::jsonb FROM private_projects p
 JOIN project_chats c ON c.project=p.id JOIN threads t ON t.id=c.thread
 JOIN thread_outputs o ON o.thread_id=t.id
 WHERE o.id=${output} AND t.id=${thread} AND p.id=${p.id} AND t.user_id=p.owner AND p.owner=${ctx.projectOwner}
 AND p.org IS NOT DISTINCT FROM ${ctx.organizationId ?? null}::int AND t.organization_id IS NOT DISTINCT FROM p.org
 AND NOT EXISTS(SELECT 1 FROM thread_source_policies sp WHERE sp.thread_id=t.id AND sp.policy::jsonb->>'mode' IS DISTINCT FROM 'auto')
 ON CONFLICT DO NOTHING`.execute(db);
}
export type WorkAccess = { dev: boolean; sites: boolean };
export async function linkedWork(db: Store, p: Project, access?: WorkAccess) {
  if (!access) {
    const links =
      await sql`SELECT 1 FROM project_designs WHERE project=${p.id} UNION ALL SELECT 1 FROM project_reviews WHERE project=${p.id} UNION ALL SELECT 1 FROM project_sites WHERE project=${p.id} LIMIT 1`.execute(
        db,
      );
    if (!links.rows.length) return;
    try {
      const { devAccess } = await import('../dev/service');
      const grant = await devAccess(db, p.owner);
      if (grant.org !== p.org) return;
      access = { dev: grant.features.reviews, sites: grant.sites };
    } catch {
      return;
    }
  }
  if (!access.dev && !access.sites) return;
  // Bound linked review excerpts to the same owner, organization and Dev grant. The source systems still authorize inspection,
  // editing, preview, verification and release.
  const { rows: designs } = access.dev
    ? await sql<{
        revision: number;
        digest: string;
        approved: boolean;
        name: string;
        workbook_version: number;
        stale: boolean;
      }>`SELECT d.revision,d.digest,d.approved IS NOT NULL AS approved,
 f.name,f.revision AS workbook_version,NOT EXISTS(SELECT 1 FROM current_project_files c WHERE c.id=d.workbook) AS stale
 FROM project_designs d JOIN project_files f ON f.project=d.project AND f.id=d.workbook WHERE d.project=${p.id} ORDER BY d.revision DESC LIMIT 1`.execute(
        db,
      )
    : { rows: [] };
  const { rows: sites } = access.sites
    ? await sql`SELECT s.id,s.name,s.stage,s.version,s.draft_revision,x.revision AS design_revision,
 (x.report->>'passed'='true' AND x.head=s.draft_revision AND x.revision=(SELECT max(revision) FROM project_designs WHERE project=x.project)
 AND EXISTS(SELECT 1 FROM current_project_files f JOIN project_designs d ON f.id=d.workbook WHERE d.project=x.project AND d.revision=x.revision)) AS verified
 FROM project_sites x JOIN site_projects s ON s.id=x.site WHERE x.project=${p.id} AND s.owner_id=${p.owner} AND NOT s.deleting LIMIT 10`.execute(
        db,
      )
    : { rows: [] };
  const { rows: reviews } = access.dev
    ? await sql`SELECT d.id,d.version,left(d.body->'draft'->>'title',100) AS title,
 d.body->>'revision' revision,'Review draft' as status,left(d.body->'draft'->>'scope',320) as scope,
 left(d.body->'draft'->'design'->>'target',320) as target,left(d.body->'draft'->'design'->>'decision',480) as decision,
 left(d.body->'draft'->'code'->>'tests',240) as tests FROM dev_review_projects d JOIN project_reviews x ON x.review=d.id
 WHERE x.project=${p.id} AND d.owner=${p.owner} AND d.org IS NOT DISTINCT FROM ${p.org}::int LIMIT 10`.execute(
        db,
      )
    : { rows: [] };
  return { design: designs[0], sites, reviews };
}
