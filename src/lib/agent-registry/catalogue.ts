export const MAX_REVISIONS = 2;
export const DEFAULT_INITIAL_CALLS = 6;
export const DEFAULT_REVISION_CALLS = 3;
export const MAX_INITIAL_CALLS = 12;
export const MAX_REVISION_CALLS = 6;

export function validInitialCalls(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_INITIAL_CALLS;
}

export function validRevisionCalls(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_REVISION_CALLS;
}

// Only revisiting this member unlocks more calls. A team revision elsewhere grants nothing.
export function memberCallLimit(initial: number, additional: number, repeats: number) {
  return Math.min(initial, MAX_INITIAL_CALLS) +
    Math.min(additional, MAX_REVISION_CALLS) * Math.min(repeats, MAX_REVISIONS);
}

export const MIN_TEAM_TOKENS = 1_000;
export const DEFAULT_TEAM_TOKENS = 500_000;
export const MAX_TEAM_TOKENS = 2_000_000;
export const TEAM_TOKEN_RANGE = `${MIN_TEAM_TOKENS.toLocaleString('en-US')} to ${MAX_TEAM_TOKENS.toLocaleString('en-US')}`;

export function validTeamBudget(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= MIN_TEAM_TOKENS &&
    value <= MAX_TEAM_TOKENS
  );
}

// A higher team cap never increases an individual member's allowance.
export function effectiveTeamBudget(configured: number, members: readonly { max_tokens: number }[]) {
  return Math.min(MAX_TEAM_TOKENS, configured, members.reduce((sum, member) => sum + member.max_tokens, 0));
}

export const surfaces = ['chat', 'champ', 'dev', 'sites'] as const;
export type Surface = (typeof surfaces)[number];
export type Selection = { kind: 'agent' | 'team'; id: string; version: string };
export type Option = Selection & {
  name: string;
  description: string;
  steps: string[];
  members: string[];
  maxTokens: number;
  maxRevisions?: number;
  initialCalls?: number;
  revisionCalls?: number;
  models: string[];
};
export type Card = import('@/types/stream').AgentResponseInfo;
export type RunEvent = {
  type: 'specialist';
  runId: string;
  handover?: { from: string; to: string; summary: string; revision: number; revising: boolean };
  state:
    'started' | 'step_started' | 'revision_requested' | 'step_completed' | 'completed' | 'needs_input' | 'failed' | 'blocked';
  name: string;
  step?: number;
  revision?: number;
  total: number;
};
export const profile = (name: string, role: string, description: string, workspaces: string, keywords = '') => ({
  name,
  role,
  description,
  workspaces: workspaces.split(' ') as Surface[],
  keywords,
});
export const specialists: Record<string, ReturnType<typeof profile>> = {
  'tpl-planner': profile(
    'Lead Orchestrator',
    'planner',
    'Break a complex goal into ordered decisions, dependencies and acceptance checks. Return a plan without delegating.',
    'chat dev sites',
    'work plan,plan the project',
  ),
  'tpl-executor': profile(
    'General Executor',
    'executor',
    'Resolve an assigned task and identify evidence gaps.',
    'chat',
  ),
  'tpl-critic': profile(
    'Independent Quality Reviewer',
    'critic',
    'Challenge assumptions and recommendations. Rank concrete defects with evidence and remedies.',
    'chat champ dev sites',
    'second opinion,challenge assumptions',
  ),
  'tpl-researcher': profile(
    'Research Analyst',
    'researcher',
    'Compare evidence, cite original sources and disclose gaps or conflicts.',
    'chat champ',
    'research,compare sources',
  ),
  'tpl-presenter': profile(
    'Executive Communications Specialist',
    'presenter',
    'Summarize evidence as a decision, options, implications and next actions.',
    'chat champ',
    'executive summary',
  ),
  'tpl-code-executor': profile(
    'Software Engineer',
    'executor',
    'Propose minimal implementation changes and tests. Distinguish proposed from executed work.',
    'chat dev',
    'implementation proposal',
  ),
  'tpl-code-critic': profile(
    'Code Reviewer',
    'critic',
    'Assess pinned findings and changes for correctness and regressions. Cite available locations and recommend tests.',
    'chat dev sites',
    'code review,review code',
  ),
  'tpl-doc-executor': profile(
    'Document Specialist',
    'executor',
    'Prepare a structured document brief with sourced copy and clear section requirements.',
    'chat',
    'draft a report',
  ),
  'tpl-doc-critic': profile(
    'Editorial Reviewer',
    'critic',
    'Identify omissions, inconsistencies and unclear wording by section. Suggest precise corrections.',
    'chat champ',
    'proofread,editorial review',
  ),
  'tpl-data-executor': profile(
    'Data & Insights Analyst',
    'executor',
    'Validate calculations and KPI comparisons. Show formulas, units, inputs and missing data.',
    'chat champ',
    'analyse data,analyze data,kpi',
  ),
  'tpl-pptx-executor': profile(
    'Presentation Specialist',
    'executor',
    'Create a slide-by-slide brief with takeaway titles, chart data and source references for the slide author.',
    'chat',
    'slide deck,powerpoint',
  ),
  'tpl-podcast-executor': profile(
    'Podcast Specialist',
    'executor',
    'Prepare a sourced audio script with natural pacing and generate the requested podcast.',
    'chat',
    'podcast,audio briefing',
  ),
  'tpl-infographic-executor': profile(
    'Infographic Designer',
    'executor',
    'Design an accurate infographic with a clear hierarchy, concise labels and verified data. Generate the requested image.',
    'chat',
    'infographic,visual summary',
  ),
  'tpl-site-executor': profile(
    'Website Developer',
    'executor',
    'Specify changed files and implementation details for a private website revision. Respect the current stage and base revision.',
    'chat sites',
    'website,web page',
  ),
  'tpl-html-executor': profile(
    'Interactive Report Designer',
    'executor',
    'Specify data, layout, accessibility and interactions for a self-contained HTML report.',
    'chat sites',
    'interactive report,html dashboard',
  ),
  'tpl-fact-checker': profile(
    'Fact Checker',
    'critic',
    'Check each claim, date and calculation against supplied evidence. Cite the supporting excerpt or mark it unverified.',
    'chat champ sites',
    'fact check,verify claims',
  ),
  'tpl-business-analyst': profile(
    'Business Analyst',
    'planner',
    'Identify stakeholders, requirements, process gaps and measurable acceptance criteria.',
    'chat champ dev sites',
    'business requirements,process mapping',
  ),
  'tpl-solution-architect': profile(
    'Solution Architect',
    'planner',
    'Describe system boundaries, data flows, integration decisions, tradeoffs and dependencies.',
    'chat dev sites',
    'solution architecture,system design',
  ),
  'tpl-monitoring-analyst': profile(
    'Monitoring Analyst',
    'researcher',
    'Compare observations. Separate confirmed changes from missing data and explain significance with source references.',
    'champ chat',
    'what changed,monitor changes',
  ),
  'tpl-qa-engineer': profile(
    'QA & Test Engineer',
    'critic',
    'Return acceptance scenarios, expected results and regression risks. Only report passed checks when supported by recorded evidence.',
    'dev sites champ',
    'test plan,regression tests',
  ),
};
// Share display names across the picker and admin editor without renaming custom agents.
export function agentDisplayName(agent: { id: string; name: string }) {
  const profile = Object.hasOwn(specialists, agent.id) ? specialists[agent.id] : undefined;
  return profile &&
    (/ \(template\)$/.test(agent.name) ||
      ['Code Critic', 'Code Executor', 'Document Critic', 'Critic'].includes(agent.name))
    ? profile.name
    : agent.name;
}
export const presets = [
  [
    'deep-research',
    'Deep Research',
    'chat',
    'researcher fact-checker presenter',
    'deep research,comparative research',
  ],
  ['consulting', 'Consulting', 'chat', 'business-analyst researcher critic', 'consulting,transformation strategy'],
  [
    'proposal',
    'Proposal Development',
    'chat',
    'business-analyst researcher solution-architect fact-checker',
    'write a proposal,prepare a proposal,consulting proposal,respond to rfp',
  ],
  [
    'presentation',
    'Executive Presentation',
    'chat',
    'researcher data-executor fact-checker pptx-executor',
    'presentation,executive deck',
  ],
  [
    'intelligence',
    'Competitive Intelligence',
    'champ chat',
    'monitoring-analyst researcher data-executor',
    'competitive intelligence,market changes',
  ],
  [
    'software',
    'Software Development',
    'dev',
    'solution-architect code-executor code-critic qa-engineer',
    'software development',
  ],
  [
    'website',
    'Website Studio',
    'sites',
    'business-analyst solution-architect site-executor qa-engineer',
    'build website',
  ],
  [
    'tender',
    'Tender Evaluation',
    'champ chat',
    'monitoring-analyst business-analyst fact-checker critic',
    'tender,bid evaluation',
  ],
  ['verification', 'Research Verification', 'chat', 'researcher fact-checker', ''],
].map(([id, name, workspace, members, keywords]) => ({
  id,
  name,
  surfaces: workspace.split(' ') as Surface[],
  members: members.split(' ').map((s) => 'tpl-' + s),
  keywords,
  pilot: id === 'verification',
}));

export function asSelection(input: unknown): Selection {
  const v = input as Selection;
  if (
    !v ||
    (v.kind !== 'agent' && v.kind !== 'team') ||
    typeof v.id !== 'string' ||
    !/^[a-z0-9_-]{1,57}$/i.test(v.id) ||
    typeof v.version !== 'string' ||
    !/^[a-z0-9.-]{1,128}$/i.test(v.version)
  )
    throw Error('Invalid agent or team selection.');
  return { kind: v.kind, id: v.id, version: v.version };
}
export function matchSuggestions(message: string, options: Option[], rules: Record<string, string>) {
  const lower = message.toLowerCase();
  return options
    .map((option) => ({
      option,
      weight: Math.max(
        0,
        ...(rules[option.kind + ':' + option.id] || '')
          .toLowerCase()
          .split(',')
          .map((x) => x.trim())
          .map((term) => (term && lower.includes(term) ? term.length + (option.kind === 'team' ? 100 : 0) : 0)),
      ),
    }))
    .filter((x) => x.weight)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 3)
    .map((x) => x.option);
}
export function mentionIds(text: string, ids: Set<string>) {
  return [...text.matchAll(/(?:^|\s)@([a-z0-9_-]+)/gi)]
    .map((m) => m[1].toLowerCase())
    .filter((id) => ids.has(id) || id.startsWith('tpl-'));
}
export function assigned(selection: Selection | undefined, mentions: string[], options: Option[]) {
  const item =
    selection &&
    options.find((o) => o.id === selection.id && o.kind === selection.kind && o.version === selection.version);
  if (selection && !item) throw Error('Selection changed. Choose it again.');
  if (!mentions.length) return item;
  if (mentions.length === 1 && !item) {
    const agent = options.find((o) => o.kind === 'agent' && o.id.toLowerCase() === mentions[0]);
    if (agent) return agent;
    throw Error('Agent unavailable. Refresh the selection.');
  }
  if (item && item.members.map((m) => m.toLowerCase()).join(' ') === mentions.join(' ')) return item;
  throw Error('Choose a published team with those steps in that order, or remove the mentions.');
}
