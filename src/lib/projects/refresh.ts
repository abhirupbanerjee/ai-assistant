import { preview } from '../dev/website-storage';
import { updateOn } from '../db/compat/site-projects';
import { prepareHostedBuild } from '../site-hosting/assemble';
import { describe } from '../dev/review';
import { sql } from 'kysely';
import { type Store, type Project } from './context';
import { current, getFile, saveFile, stale } from './store';
import { dashboard } from './dashboard';
import { SiteError } from '../site-hosting/policy';
import { produceBriefing, type Purpose } from './deck';
import { evaluateRender } from './render-review';

type Design = NonNullable<Awaited<ReturnType<typeof current>>>;

// The owner explicitly approves a new design version. Only refresh untouched
// generated drafts. Edited drafts remain under the normal Sites workflow.
export async function rebuildDrafts(
  db: Store,
  p: Project,
  d: Design,
  created: { site: string; revision: string }[],
) {
  const managed = await sql<{
    site: string;
    head: string;
  }>`SELECT site,head FROM project_sites WHERE project=${p.id} AND required AND revision<${d.revision} ORDER BY site`.execute(
    db,
  );
  if (!managed.rows.length) return;
  if (!d.approved || d.stale) throw stale();
  const html = await dashboard(d.model, d.source);
  if (describe({ path: 'index.html', head: '', base: null, current: html, previous: null }).redacted)
    throw new SiteError('Review possible credentials in the design.');
  for (const { site, head } of managed.rows) {
    const s = await db
      .selectFrom('site_projects')
      .selectAll()
      .where('id', '=', site)
      .where('owner_id', '=', p.owner)
      .where('deleting', '=', false)
      .forUpdate()
      .executeTakeFirst();
    if (
      !s ||
      !['preview', 'deploy', 'maintain'].includes(s.stage) ||
      s.draft_revision !== head ||
      (s.stage === 'maintain' && s.live_revision !== head)
    )
      continue;
    const patch = await preview(s, prepareHostedBuild(s.name, { files: { 'index.html': html } }), false);
    if (!patch.draft_revision) throw stale();
    created.push({ site, revision: patch.draft_revision });
    await updateOn(db, s, patch, 'build', 'Refreshed from approved project design ' + d.revision);
    await sql`UPDATE project_sites SET head=${patch.draft_revision},revision=${d.revision},report=CASE WHEN report ? 'purpose' THEN jsonb_build_object('purpose',report->'purpose','passed',false,'screens','[]'::jsonb,'answers','[]'::jsonb) ELSE NULL END WHERE project=${p.id} AND site=${site}`.execute(
      db,
    );
  }
}

export async function buildDeck(
  tx: Store,
  p: Project,
  d: Design,
  site: string,
  head: string,
  signal: AbortSignal,
  requestedPurpose?: Purpose,
) {
  const {
    rows: [target],
  } = await sql<{
    report: {
      purpose?: Purpose;
      screens: { width: number; file: string; digest?: string; head?: string; overflow?: boolean }[];
    };
  }>`SELECT x.report FROM project_sites x JOIN site_projects s ON s.id=x.site
 WHERE x.site=${site} AND x.project=${p.id} AND x.head=${head} AND x.revision=${d.revision}
 AND s.draft_revision=x.head AND NOT s.deleting AND s.owner_id=${p.owner} AND x.report->>'passed'='true' FOR UPDATE OF s`.execute(
    tx,
  );
  const shot = target?.report.screens.find((v) => v.width === 1280);
  if (!shot || !d.approved || d.stale) throw stale();
  const purpose = requestedPurpose ?? target.report.purpose ?? 'pitch';
  const shotFile = await getFile(tx, p, shot.file);
  if (shot.overflow || (shot.head && shot.head !== head) || (shot.digest && shot.digest !== shotFile.digest))
    throw stale();
  const {
    buffer: bytes,
    pdf,
    review,
    plan,
  } = await produceBriefing(d.model, d.source, head, shotFile.data, purpose, { signal });
  const origin = 'Design ' + d.revision + ' · Site ' + head;
  if (review.passed && pdf) {
    const final = await evaluateRender(d.model, bytes, pdf, d.source, head, purpose, plan.pages);
    if (!final.passed) {
      review.passed = false;
      review.verified = 'draft';
      review.issues.push(...final.issues);
    }
  }
  const deck = await saveFile(
    tx,
    p,
    review.passed ? 'Executive review.pptx' : 'Executive review draft.pptx',
    bytes,
    origin,
    d.revision,
  );
  if (review.passed && pdf) await saveFile(tx, p, 'Executive review.pdf', pdf, origin, d.revision);

  await saveFile(
    tx,
    p,
    'Presentation review.json',
    Buffer.from(
      JSON.stringify(
        { deck: deck.digest, source: d.source, site: head, purpose, screenshot: shotFile.digest, ...review },
        null,
        2,
      ),
    ),
    origin,
    d.revision,
  );
  await sql`UPDATE project_sites SET refresh_deck=true,deck_head=CASE WHEN ${review.passed} THEN ${head} ELSE deck_head END,report=report || ${JSON.stringify({ purpose, presentation: review })}::jsonb WHERE site=${site}`.execute(
    tx,
  );
  return review;
}
