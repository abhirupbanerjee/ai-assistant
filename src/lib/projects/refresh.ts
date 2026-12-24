import {releasable} from '../pptxgen/policy';
import { preview } from '../dev/website-storage';
import { updateOn } from '../db/compat/site-projects';
import { prepareHostedBuild } from '../site-hosting/assemble';
import { readSiteFile, readSiteManifest } from '../site-hosting/store';
import { describe } from '../dev/review';
import { sql } from 'kysely';
import { type Store, type Project } from './context';
import { current, getFile, saveFile, stale } from './store';
import { dashboard } from './dashboard';
import { SiteError } from '../site-hosting/policy';
import { configuredPresentationReviewer } from '../pptxgen/reviewer-model';
import { runWithContextAsync } from '../request-context';
import { produceBriefing, type Purpose } from './deck';
import { evaluateRender } from './render-review';

type Design = NonNullable<Awaited<ReturnType<typeof current>>>;
type DraftTarget = {
  site: string;
  siteVersion: number;
  draft: string;
  mode: 'adopt' | 'refresh';
};

// Approval refreshes only untouched, older generated drafts. An explicit
// single-site request can also update the engine on the same design or
// convert an identified, linked private preview to a managed dashboard.
export async function rebuildDrafts(
  db: Store,
  p: Project,
  d: Design,
  created: { site: string; revision: string }[],
  target?: DraftTarget,
) {
  if (!d.approved || d.stale) throw stale();
  const filter = target ? sql`site=${target.site}` : sql`required AND revision<${d.revision}`;
  const links = await sql<{
    site: string;
    head: string | null;
    required: boolean;
    revision: number | null;
  }>`SELECT site,head,required,revision FROM project_sites WHERE project=${p.id} AND ${filter} ORDER BY site FOR UPDATE`.execute(
    db,
  );
  if (target && !links.rows.length) throw stale();
  if (!links.rows.length) return;
  const html = await dashboard(d.model, d.source);
  if (describe({ path: 'index.html', head: '', base: null, current: html, previous: null }).redacted)
    throw new SiteError('Review possible credentials in the design.');
  for (const { site, head, required, revision } of links.rows) {
    const s = await db
      .selectFrom('site_projects')
      .selectAll()
      .where('id', '=', site)
      .where('owner_id', '=', p.owner)
      .where('deleting', '=', false)
      .forUpdate()
      .executeTakeFirst();
    if (target && (!s || s.version !== target.siteVersion || s.draft_revision !== target.draft))
      throw stale();
    if (!s) continue;
    if (target?.mode === 'adopt') {
      if (required || head || revision || s.stage !== 'preview' || s.live_revision || s.approved_revision)
        throw stale();
      if (process.env.PROJECT_DEFINITIONS_ENABLED==='true' && (await sql`SELECT 1 FROM project_bindings WHERE kind='site' AND target=${site}`.execute(db)).rows.length)
        throw new SiteError('A connected Site cannot be converted in place.',409);
      const manifest = await readSiteManifest(site, target.draft);
      if (manifest.login || manifest.collections.length) {
        throw new SiteError(
          'This Site uses login or stored data. Create a separate private dashboard instead.',
          409,
        );
      }
    } else if (
      !required ||
      !head ||
      s.draft_revision !== head ||
      !['preview', 'deploy', 'maintain'].includes(s.stage) ||
      (s.stage === 'maintain' && s.live_revision !== head)
    ) {
      if (target)
        throw new SiteError(
          'The draft has independent changes. Review them in Sites or create a separate dashboard.',
          409,
        );
      continue;
    }
    if (
      target?.mode === 'refresh' &&
      revision === d.revision &&
      (await readSiteFile(site, target.draft, 'index.html')).content.equals(Buffer.from(html))
    ) {
      throw new SiteError('This draft already uses the current design and dashboard code.', 409);
    }
    const patch = await preview(s, prepareHostedBuild(s.name, { files: { 'index.html': html } }), false);
    if (!patch.draft_revision) throw stale();
    created.push({ site, revision: patch.draft_revision });
    const action = required ? 'Refreshed from' : 'Converted private preview to';
    await updateOn(db, s, patch, 'build', action + ' approved project design ' + d.revision);
    await sql`UPDATE project_sites SET required=true,head=${patch.draft_revision},revision=${d.revision},report=CASE WHEN report ? 'purpose' THEN jsonb_build_object('purpose',report->'purpose','passed',false,'screens','[]'::jsonb,'answers','[]'::jsonb) ELSE NULL END WHERE project=${p.id} AND site=${site}`.execute(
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
  } = await runWithContextAsync({organizationId:p.org ?? undefined, userId:String(p.owner)}, async () =>
    produceBriefing(d.model, d.source, head, shotFile.data, purpose, {
      signal, reviewer: await configuredPresentationReviewer(),
    }));
  const origin = 'Design ' + d.revision + ' · Site ' + head;
  if (review.passed && pdf) {
    const final = await evaluateRender(d.model, bytes, pdf, d.source, head, purpose, plan.pages);
    if (!final.passed) {
      review.passed = false;
      review.verified = 'draft';
      review.issues.push(...final.issues);
      if(review.checks)review.checks.content='failed';
    }
  }
  if(review.finalReview?.checkedPages){
    const {sealReview}=await import('../pptxgen/disposition');
    sealReview(review,bytes);
  }
  const title=purpose==='solution'?'Solution design and architecture':purpose==='performance'?'Performance and KPI architecture':'Executive review';
  const deck = await saveFile(
    tx,
    p,
    title+(review.passed?'.pptx':' draft.pptx'),
    bytes,
    origin,
    d.revision,
  );
  if(deck.digest!==review.digest)throw Error('Saved presentation differs from reviewed bytes.');
  const {saveReview}=await import('./file-review');
  await saveReview(tx,deck.id,{digest:deck.digest,policy:1,head,source:d.digest,verified:releasable(review,deck.digest)&&!!pdf,results:[
    {name:'Presentation and source review',status:review.passed?'passed':'failed',detail:(review.receipt?review.receipt.disposition+' · '+(review.finalReview?.reviewedPages??0)+'/'+review.pages+' · ':'')+(review.passed?review.pages+' pages · '+review.verified:review.issues.slice(0,10).join(' · '))},
    ...review.repairs.map((detail,i)=>({name:'Repair '+(i+1),status:'passed' as const,detail}))
  ]});
  if (review.passed && pdf) await saveFile(tx, p, title+'.pdf', pdf, origin, d.revision);

  await saveFile(
    tx,
    p,
    title==='Executive review'?'Presentation review.json':title+' review.json',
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
  await sql`UPDATE project_sites SET refresh_deck=true,deck_head=CASE WHEN ${review.passed} THEN ${head} ELSE deck_head END,report=report || ${JSON.stringify({ purpose, presentation: {...review,manifest:undefined} })}::jsonb WHERE site=${site}`.execute(
    tx,
  );
  return review;
}
