import { bind, matchBoard, directions, type Entry } from './definitions';
import { sql } from 'kysely';
import { positiveCues, storyNeeds, validPattern, type Pattern } from './story-guidance';
import { createHash } from 'node:crypto';
import { alternative, choose, starters, volume, type Design, type Selection } from './catalog';
import type { Database } from './schedule';
import type { Story, Frame } from '../pptxgen/storyboard';
import type { Base } from '../pptxgen/revisions';
import type { PresentationReview } from '@/types/pptx-gen';

export type Settings = {
  approved_at: Date | null;
  paused: boolean;
  weekly: boolean;
  story_weekly: boolean;
  catalogue_weekly: boolean;
  catalogue_author: string;
  catalogue_reviewer: string;
  stage: number;
  budget: number;
  hour: number;
  search_micros: number;
  author: string;
  reviewer: string;
  pilot: Record<string, unknown> | null;
  answers: Record<string, boolean> | null;
};
export async function control(db: Database, lock = false) {
  return (
    await sql<Settings>`SELECT * FROM design_control WHERE id=1 ${lock ? sql`FOR UPDATE` : sql``}`.execute(db)
  ).rows[0];
}
export async function audit(db: Database, actor: string, action: string, detail: unknown) {
  await sql`INSERT INTO design_history(actor,action,detail) VALUES(${actor},${action},${JSON.stringify(detail)}::jsonb)`.execute(
    db,
  );
}
export type Version = {
  layout: string;
  version: number;
  definition: unknown;
  status: string;
  evidence: unknown;
};
export async function builtins(db: Database) {
  const rows = (
    await sql<Version>`SELECT layout,version,definition,status FROM design_versions
    WHERE status IN ('published','disabled')`.execute(db)
  ).rows;
  return starters.flatMap((d) => {
    const row = rows.find((v) => v.layout === d.id);
    if (!row) return [d];
    if (row.status !== 'published') return [];
    return [row.version === 1 ? d : alternative(d, row.definition, row.version)];
  });
}
export async function catalogue(db: Database) {
  const pool = await builtins(db);
  const rows = await sql<Entry>`SELECT id,version,definition FROM design_catalogue
    WHERE status='published' ORDER BY created_at DESC,id`.execute(db);
  const entries: Entry[] = [];
  const layouts = [...pool];
  for (const entry of rows.rows) {
    try {
      layouts.push(bind(entry, pool).design);
      entries.push(entry);
    } catch {
      // Disabled or superseded dependencies must not affect unrelated designs.
    }
  }
  return { entries, layouts };
}
export async function active(db: Database) {
  return (await catalogue(db)).layouts;
}
export async function storyboardAdvice(db: Database, brief: string) {
  const cfg = await control(db);
  if (!cfg.approved_at || cfg.paused || cfg.stage < 1) return '';
  const entry = matchBoard((await catalogue(db)).entries, brief);
  return entry ? directions(entry) : '';
}
export async function setVersion(db: Database, id: string, version: number, disable: boolean, actor: string) {
  const base = starters.find((d) => d.id === id);
  if (!base) throw Error('Unknown template');
  if (version === 1)
    await sql`INSERT INTO design_versions(layout,version,status,definition)
    VALUES(${id},1,'retired','{}') ON CONFLICT DO NOTHING`.execute(db);
  await sql`UPDATE design_versions SET status='retired' WHERE layout=${id} AND status IN ('published','disabled')`.execute(
    db,
  );
  const changed = await sql`UPDATE design_versions SET status=${disable ? 'disabled' : 'published'}
    WHERE layout=${id} AND version=${version} AND status='retired' RETURNING version`.execute(db);
  if (!changed.rows.length) throw Error('Uncertified or missing version');
  await audit(db, actor, disable ? 'disable' : 'activate', { id, version });
}
export type Surface = 'chat' | 'bot' | 'champ' | 'project';
export async function selection(
  surface: Surface,
  story: Story,
  base?: Base,
  ids?: string[],
): Promise<Selection | undefined> {
  const redesign = base && /\b(redesign|reformat|restyle|change (the )?layout|new layout)\b/i.test(base.task);
  const prior = base?.data.designLibrary;
  if (base && !redesign) {
    if (!prior) return;
    if (base.structural && ids) {
      return {
        ...prior,
        pinned: [],
        bySource: ids.map(
          (id) =>
            prior.bySource?.[base.data.scenes.findIndex((s) => s.id === id)] ?? [
              prior.pinned?.[base.data.pages.indexOf(id)] ?? null,
            ],
        ),
      };
    }
    return prior;
  }
  const scoped = base?.indices.length && !base.structural;
  try {
    if (!process.env.DATABASE_URL) return prior;
    const db = await (await import('../db/kysely')).getReadyDb();
    const cfg = await control(db);
    if (
      !cfg.approved_at ||
      cfg.paused ||
      cfg.stage < ['chat', 'bot', 'champ', 'project'].indexOf(surface) + 1
    )
      return prior;
    const { layouts, entries } = await catalogue(db);
    if (scoped && base) {
      // Never change deck-wide tokens when editing selected pages.
      return prior ? { ...prior, layouts, redesign: base.indices } : undefined;
    }
    const chosen = choose(story, layouts);
    if (chosen) {
      const board = entries.find(e => story.intent?.some(s => s?.templateId === e.id))
        ?? matchBoard(entries, story.request ?? '');
      if (board) chosen.storyboard = board;
    }
    return chosen;
  } catch {
    return prior;
  }
}
export function freeze(selection: Selection, review: PresentationReview): Selection {
  const bySource: NonNullable<Selection['bySource']> = [];
  for (const page of review.manifest ?? []) (bySource[page.source - 1] ??= []).push(page.design ?? null);
  return { ...(selection.storyboard ? { storyboard: selection.storyboard } : {}), pack: selection.pack, coverInk: selection.coverInk, layouts: [], pinned: [], bySource };
}

export async function collect(
  db: Database,
  org: number,
  thread: string,
  output: number,
  deck: string,
  slides: Frame[],
  review: PresentationReview,
  redesign: boolean,
  request = '',
) {
  const signals = new Map<string, { layout: string; reason: string; density: string }>();
  for (const p of review.manifest ?? []) {
    const s = slides[p.source - 1];
    if (!s) continue;
    const layout = p.design?.baseId ?? p.design?.id ?? starters.find((d) => d.kind === s.type)?.id;
    if (!layout) continue;
    const reason = redesign
      ? 'redesign'
      : p.rejected.length || p.workflowFallback
        ? 'fallback'
        : !p.design
          ? 'unmatched'
          : review.passed
            ? 'used'
            : 'rejected';
    signals.set(layout + reason, { layout, reason, density: volume(s) });
  }
  // Collapse the latest brief to fixed topics immediately. Never persist wording,
  // counts of slides or attributed source examples. A revision shares its root deck.
  if (review.manifest?.length)
    for (const topic of storyNeeds(positiveCues(request))) {
      const layout = 'story-' + topic;
      signals.set(layout, { layout, reason: 'requested', density: 'any' });
    }
  if (!signals.size) return;
  await db.transaction().execute(async (tx) => {
    const allowed = await sql`SELECT 1 FROM design_consent WHERE org=${org}`.execute(tx);
    if (!allowed.rows.length) return;
    const locked = await sql`SELECT id FROM threads WHERE id=${thread} AND organization_id=${org}
      AND thread_kind='owned' FOR UPDATE`.execute(tx);
    if (!locked.rows.length) return;
    await sql`INSERT INTO design_signals(org,thread_id,deck,output_id,layout,reason,density)
      SELECT c.org,t.id,${createHash('sha256').update(deck).digest('hex')},o.id,x.layout,x.reason,x.density FROM threads t
      JOIN design_consent c ON c.org=t.organization_id JOIN organizations g ON g.id=c.org AND g.status='active'
      JOIN thread_outputs o ON o.thread_id=t.id AND o.id=${output} AND o.created_at>=c.since
      CROSS JOIN jsonb_to_recordset(${JSON.stringify([...signals.values()])}::jsonb) x(layout text,reason text,density text)
      WHERE t.id=${thread} AND NOT EXISTS(SELECT 1 FROM project_chats p WHERE p.thread=t.id)
      ON CONFLICT DO NOTHING`.execute(tx);
  });
}
export async function nominations(db: Database, counts = false) {
  // Thresholds apply *inside* an organisation. No tenant identifier leaves SQL.
  return (
    await sql<{ layout: string; density: string; reason: string; total: number }>`
    WITH eligible AS (SELECT s.org,s.deck,s.layout,s.density,s.reason FROM design_signals s
      JOIN design_consent c ON c.org=s.org AND s.at>=c.since
      JOIN organizations g ON g.id=s.org AND g.status='active'
      JOIN threads t ON t.id=s.thread_id AND t.organization_id=c.org AND t.thread_kind='owned'
      WHERE s.at>=now()-interval '28 days'
      AND NOT EXISTS(SELECT 1 FROM project_chats p WHERE p.thread=t.id))
    SELECT DISTINCT layout,density,reason,${counts ? sql`count(DISTINCT deck)::int` : sql`0`} AS total FROM eligible
      WHERE (${counts} OR reason<>'used') GROUP BY org,layout,density,reason
      HAVING count(DISTINCT deck)>=3 ORDER BY layout,density,reason`.execute(db)
  ).rows;
}

// Build the author brief from trusted catalogue keys only. The actual gallery
// slide and its notes can never become instructions in another user’s chat.
export async function publishedPatterns(db: Database) {
  const rows = await sql<{ structure: Pattern }>`
    SELECT DISTINCT ON (topic) structure FROM design_stories,design_control c
    WHERE c.approved_at IS NOT NULL AND NOT c.paused AND c.stage>=1 AND status='published'
    ORDER BY topic,created_at DESC,design_stories.id DESC`.execute(db);
  return rows.rows.flatMap(({ structure: p }) =>
    p && validPattern(p) ? [{ topic: p.topic, visual: p.visual, bridge: p.bridge }] : [],
  );
}
