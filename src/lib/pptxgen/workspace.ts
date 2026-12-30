import { positiveCues, storyNeeds, type Pattern } from '../design-library/story-guidance';
import { layoutGuidance } from './layout-guidance';
import { blocks, SectionStore, offerRecord } from '../agent-registry/section-workspace';
import type { TeamWorkspace } from '../agent-registry/workspace';
import type { Intent } from './intent';
import { matches, requestedDiagrams, type Topic } from '../agent-registry/requirements';
import type { Frame } from './storyboard';

// The request workspace and encrypted history use the same projection.
// Never derive a new claim from the wording of a disputed slide.
export function recoveryIntents(
  intent: Intent[],
  guides: Frame[],
  holds: ReadonlyMap<number, string>,
  protectedNotes: boolean,
) {
  const scenes = structuredClone(intent);
  if (!guides.length) return scenes;
  for (const [i, scene] of scenes.entries()) {
    // Default transitions copy the next title, which may have been withheld.
    if (guides.some((g) => g.sourceIndex === i + 1) || protectedNotes) delete scene.transition;
    const parts = guides.filter((g) => g.sourceIndex === i);
    const guide = parts[0];
    if (!guide?.content && !guide?.tableData) continue;
    const title = parts.length > 1 ? 'Verification required' : guide.title;
    const reason =
      title !== 'Verification required'
        ? 'layout'
        : /workflow|lane|branch/i.test(holds.get(i) ?? '') || scenes[i].recovery?.reason === 'workflow'
          ? 'workflow'
          : 'evidence';
    const rows = guide.content?.split('\n') ?? [];
    const legacy = !guide.description && !guide.substitution;
    const table = guide.tableData;
    const detail = table
      ? [table.headers, ...table.rows].map(row => row.join(' | ')).join('\n')
      : guide.content;
    const previous = scenes[i];
    scenes[i] = {
      id: previous.id,
      topic: previous.topic,
      derived: true,
      refs: [],
      ...(!protectedNotes && reason === 'layout' ? { visible: previous.visible, links: previous.links } : {}),
      question:
        reason === 'workflow'
          ? 'Which handoffs and outcomes need confirmation?'
          : reason === 'evidence'
            ? 'Which source verifies this claim?'
            : protectedNotes
              ? 'How should the verified material fit on this page?'
              : previous.question,
      takeaway: legacy ? rows[1] ?? title : title,
      visual: legacy ? rows[2] ?? 'content' : table ? 'Editable table' : 'Editable text',
      detail: legacy ? rows[3] : detail,
      sourceLabel: legacy ? rows[4] : guide.description,
      recovery: { reason, count: parts.length, guideId: guide.guideId, substitution: guide.substitution },
    };
  }
  return scenes;
}

type RecordPart = { key: string; version: number; body: string };
// Per-output scratch state. No file path, live team handle or application-wide cache.
export class DeckWorkspace {
  private order: string[] = [];
  private store = new SectionStore<RecordPart>();
  private put(key: string, body: string) {
    this.store.write({ key, body, version: (this.store.current.get(key)?.version ?? 0) + 1 });
  }
  constructor(
    brief: string,
    private topics: Topic[],
    team?: Pick<TeamWorkspace, 'presentationSections'>,
  ) {
    for (const [i, b] of blocks(brief).entries()) this.put('brief.md/' + i, b.body);
    for (const s of team?.presentationSections() ?? []) {
      if (topics.some((t) => matches(t, s.title))) this.put('research.md/' + s.owner + '/' + s.id, s.body);
    }
  }
  bind(rows: Intent[]) {
    this.order = rows.map((row) => row.id);
    for (const row of rows) {
      this.put(
        'storyboard.md/' + row.id,
        JSON.stringify({
          id: row.id,
          recovery: row.recovery,
          figureIds: row.figureIds,
          question: row.question,
          narrative: row.narrative,
          detail: row.detail,
          sourceLabel: row.sourceLabel,
          takeaway: row.takeaway,
          transition: row.transition,
          derived: row.derived,
          topic: row.topic,
        }),
      );
      this.put(
        'visual-plan.md/' + row.id,
        JSON.stringify({
          visual: row.visual,
          visible: row.visible,
          links: row.links,
          templateId: row.templateId,
          familyTag: row.familyTag,
        }),
      );
      this.put('references.md/' + row.id, JSON.stringify(row.refs));
    }
  }
  // Project only the bound plan. Never forward raw handovers to a reviewer.
  intents(): Intent[] {
    const read = (key: string) => JSON.parse(this.store.current.get(key)!.body);
    return this.order.map((id) => ({
      ...read('storyboard.md/' + id),
      ...read('visual-plan.md/' + id),
      refs: read('references.md/' + id),
    }));
  }
  review(issues: string[]) {
    this.put('review.md', JSON.stringify(issues));
  }
  packet(limit: number) {
    const selected: RecordPart[] = [],
      omitted: string[] = [];
    let room = limit - 64;
    for (const entry of this.store.current.values()) {
      const cost = offerRecord(selected, entry, room, 0);
      if (cost) room -= cost;
      else omitted.push(entry.key);
    }
    const result = { selected, omitted: [] as string[], count: omitted.length };
    for (const key of omitted) {
      const cost = offerRecord(result.omitted, key, room);
      if (!cost) break;
      room -= cost;
    }
    return JSON.stringify(result);
  }
  close() {
    this.order = [];
    this.store.close();
  }
}

const goals: Record<Topic, string> = {
  architecture: 'Which systems exchange what data? Connect the components and label the interfaces.',
  deployment: 'Where does each component run? Name hosting zones and show boundary crossings.',
  onboarding: 'Who makes each service ready? Show owners, gates, decisions and exceptions.',
  workflow: 'What happens at each decision? Label outcomes and handoffs.',
  timeline: 'What happens when? Position dated milestones on one time axis.',
};
// A bounded pre-author pass. No provider call or second copy of the team packet.
export async function chatAuthorBrief(brief: string, team?: Pick<TeamWorkspace, 'presentationSections'>) {
  let patterns: Pattern[] = [];
  let board = '';
  if (process.env.DATABASE_URL) {
    try {
      const { publishedPatterns, storyboardAdvice } = await import('../design-library/store');
      const db = await (await import('../db/kysely')).getReadyDb();
      if (storyNeeds(positiveCues(brief)).length) patterns = await publishedPatterns(db);
      board = await storyboardAdvice(db, brief);
    } catch {
      /* Optional research must not block creation. */
    }
  }
  return [authorBrief(brief, team, patterns), board].filter(Boolean).join('\n');
}
export function authorBrief(
  brief: string,
  team?: Pick<TeamWorkspace, 'presentationSections'>,
  patterns: Pattern[] = [],
) {
  const sections = team?.presentationSections() ?? [];
  const questions = requestedDiagrams(brief).map((topic) => {
    const evidence = sections.filter((s) => matches(topic, s.title)).length;
    return (
      topic +
      ' — ' +
      goals[topic] +
      (evidence ? ' Check ' + evidence + ' matching team section(s) for evidence.' : '')
    );
  });
  const suggestions = layoutGuidance(brief, patterns);
  if (!questions.length) return suggestions;
  return (
    '\nBefore drafting, map each requested diagram to its own question within the user’s slide count and order. Follow explicit constraints and never invent unprovided links.\n' +
    questions.join('\n') +
    suggestions
  );
}
