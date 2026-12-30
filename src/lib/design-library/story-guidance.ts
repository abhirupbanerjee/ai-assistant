// Only host-written vocabulary enters the author prompt or a research query.
// Fictional example copy and public excerpts belong in the gallery, never in the brief.
export const visuals = {
  'chart-list': 'Place a native chart beside a list of responses. Match each action to a plotted value.',
  'chart-steps': 'Pair a chart with ordered steps. Start with the action justified by the leading value.',
  'phone-steps': 'Show a labelled illustrative phone beside the steps taken by staff on the same case.',
  'screen-steps':
    'Pair a labelled illustrative screen with ordered steps. Carry the same record through the exception.',
  'screen-list': 'Pair an illustrative screen with checks that explain its status and the next action.',
  table: 'Use an editable three-column table. Connect each case to its check and observable result.',
  'table-list': 'Pair an editable three-column evidence table with a short list of open checks.',
  'list-steps': 'Use a checklist beside ordered steps. Distinguish what is required now from later actions.',
  'steps-list': 'Pair numbered steps with a list of evidence or owners corresponding to the steps.',
  'list-list':
    'Align two labelled lists. Make each responsibility or condition traceable to its counterpart.',
} as const;

export const bridges = {
  action: 'Identify which action follows from the evidence.',
  test: 'Show how the next check would verify the same case.',
  decision: 'Link the evidence to the decision and its owner.',
  outcome: 'Specify the measure and period for assessing the result.',
  exception: 'Follow the same case through the exception and back.',
  handoff: 'Name who receives the work and what they need to accept it.',
} as const;
export type Visual = keyof typeof visuals;
export type Bridge = keyof typeof bridges;
interface Need {
  name: string;
  cue: RegExp;
  purpose: string;
  visuals: Visual[];
  bridges: Bridge[];
}
export const needs = {
  'evidence-action': {
    name: 'Evidence and response',
    cue: /\b(?:root causes?|causes? of (?:delay|failure)|evidence (?:and|to) (?:action|response)|findings and (?:actions|recommendations)|delayed renewals|drivers? of (?:costs?|delays?)|why .* delayed)\b/i,
    purpose: 'Which finding justifies a response? Preserve the denominator and period.',
    visuals: ['chart-list', 'chart-steps', 'table-list'],
    bridges: ['action', 'test', 'outcome'],
  },
  'case-walkthrough': {
    name: 'Case walkthrough',
    cue: /\b(?:case walkthrough|worked (?:example|case)|walk through (?:one|a|an) (?:case|renewal|application)|missing (?:file|document)s?|step.by.step (?:case|demo)|user walkthrough|service walkthrough)\b/i,
    purpose: 'How does one user resolve an exception? Preserve the case identifier.',
    visuals: ['phone-steps', 'screen-steps', 'screen-list'],
    bridges: ['test', 'exception', 'handoff'],
  },
  'requirement-proof': {
    name: 'Requirement and proof',
    cue: /\b(?:acceptance tests?|test cases?|pass criteria|traceability(?: matrix)?|proof of compliance|requirements? (?:to|and) (?:proof|evidence|tests?)|test evidence|verification matrix)\b/i,
    purpose: 'What would prove compliance? Separate expected results from observed ones.',
    visuals: ['table', 'table-list'],
    bridges: ['decision', 'handoff', 'test'],
  },
  'outcome-decision': {
    name: 'Outcomes and decision',
    cue: /\b(?:pilot (?:outcomes?|acceptance|expansion)|expand the pilot|before expanding|rollout decision|handover and (?:expansion|rollout)|scale.up decision|outcomes? and decision|post.launch (?:metrics?|review))\b/i,
    purpose: 'What can be approved today? Separate handover from evidence for expansion.',
    visuals: ['list-steps', 'steps-list', 'list-list', 'chart-list'],
    bridges: ['outcome', 'decision', 'handoff'],
  },
  'risk-response': {
    name: 'Risk and response',
    cue: /\b(?:risk register|rag status|risks and mitigation|risk mitigation)\b/i,
    purpose: 'Which risk needs intervention? Keep status, mitigation and owner together.',
    visuals: ['table-list', 'list-list', 'steps-list'],
    bridges: ['action', 'decision', 'handoff'],
  },
  'phase-result': {
    name: 'Delivery and results',
    cue: /\b(?:delivery (?:phases?|approach)|phase deliverables?|project handover)\b/i,
    purpose: 'How do the activities produce an accepted deliverable? Preserve the objective and outcome.',
    visuals: ['steps-list', 'list-steps', 'table-list'],
    bridges: ['handoff', 'test', 'outcome'],
  },
  'cost-decision': {
    name: 'Cost and approval',
    cue: /\b(?:financial proposal|cost breakdown|payment milestones?|cost proposal)\b/i,
    purpose: 'What does the fee buy? Match costs and payment triggers to agreed deliverables.',
    visuals: ['table-list', 'chart-list', 'chart-steps'],
    bridges: ['decision', 'test', 'handoff'],
  },
  'service-handoff': {
    name: 'Service handoff',
    cue: /\b(?:service handoffs?|case escalation|escalation path|handover checks?|operational handover)\b/i,
    purpose: 'Who takes responsibility at each step? Keep exceptions with the responsible owner.',
    visuals: ['steps-list', 'screen-steps', 'list-list'],
    bridges: ['handoff', 'exception', 'test'],
  },
  'signal-action': {
    name: 'Signal and response',
    cue: /\b(?:priority actions|signal to action|threshold breach(?:es)?)\b/i,
    purpose: 'Which threshold calls for action and who acts?',
    visuals: ['chart-steps', 'table-list'],
    bridges: ['action', 'decision'],
  },
  'inputs-meaning': {
    name: 'Measure definition',
    cue: /\b(?:(?:measure|metric|kpi) definitions?|calculation inputs|define a metric)\b/i,
    purpose: 'Which inputs give the measure its meaning?',
    visuals: ['table-list', 'steps-list'],
    bridges: ['test', 'decision'],
  },
  'gap-explanation': {
    name: 'Explaining a difference',
    cue: /\b(?:variance drivers|explain(?:ing)? (?:the |a )?(?:gap|difference|variance))\b/i,
    purpose: 'Which factors explain the difference between comparable periods?',
    visuals: ['table', 'table-list'],
    bridges: ['action', 'decision'],
  },
  'baseline-choice': {
    name: 'Baseline and choice',
    cue: /\b(?:baseline and options|baseline comparison|compare against (?:the |a )?baseline)\b/i,
    purpose: 'What changes relative to the same baseline?',
    visuals: ['list-list', 'table-list'],
    bridges: ['decision', 'test'],
  },
  'comparison-adaptation': {
    name: 'Comparison and adaptation',
    cue: /\b(?:adapt best practices|comparison and adaptation|transferable lessons)\b/i,
    purpose: 'What can be reused and what needs local adaptation?',
    visuals: ['table-list', 'steps-list'],
    bridges: ['handoff', 'decision'],
  },
  'idea-pilot': {
    name: 'Idea and pilot',
    cue: /\b(?:idea to pilot|pilot design|pilot hypothesis|experiment design)\b/i,
    purpose: 'What test would justify a larger trial?',
    visuals: ['list-steps', 'table-list'],
    bridges: ['outcome', 'decision'],
  },
} satisfies Record<string, Need>;
export type NeedId = keyof typeof needs;
export type Pattern = { topic: NeedId; visual: Visual; bridge: Bridge };
export const storyTopics = Object.keys(needs) as NeedId[];
export const proposalArc: Pattern[] = [
  { topic: 'evidence-action', visual: 'chart-list', bridge: 'action' },
  { topic: 'case-walkthrough', visual: 'phone-steps', bridge: 'test' },
  { topic: 'requirement-proof', visual: 'table', bridge: 'decision' },
  { topic: 'outcome-decision', visual: 'list-steps', bridge: 'outcome' },
];
export const seeds: Pattern[] = [
  ...proposalArc,
  { topic: 'signal-action', visual: 'chart-steps', bridge: 'action' },
  { topic: 'inputs-meaning', visual: 'table-list', bridge: 'test' },
  { topic: 'gap-explanation', visual: 'table', bridge: 'action' },
  { topic: 'baseline-choice', visual: 'list-list', bridge: 'decision' },
  { topic: 'comparison-adaptation', visual: 'table-list', bridge: 'handoff' },
  { topic: 'idea-pilot', visual: 'list-steps', bridge: 'outcome' },
];
export function validPattern(p: Pattern) {
  if (!storyTopics.includes(p.topic)) return false;
  const need: Need = needs[p.topic];
  return need.visuals.includes(p.visual) && need.bridges.includes(p.bridge);
}
export function positiveCues(text: string) {
  return text
    .split(/[!.?;\n]+/)
    .filter(
      (line) => !/\b(?:no(?![ /-]go\b)|omit|avoid|skip|exclude|without|do not|don['’]t|never)\b/i.test(line),
    );
}
export function storyNeeds(cues: string[]) {
  const matches = storyTopics.filter((id) => cues.some((s) => needs[id].cue.test(s)));
  // General proposal requests get the four-part arc. Specific requests stay scoped.
  if (
    !matches.length &&
    cues.some((s) =>
      /\b(?:government|public sector|technical and financial|service delivery) proposal\b/i.test(s),
    )
  )
    return proposalArc.map((s) => s.topic);
  return matches;
}
export function storyAdvice(brief: string, cues: string[], published: Pattern[] = []) {
  const requested = storyNeeds(cues);
  if (!requested.length) return [];
  const noScreen =
    /\b(?:no|without|avoid|exclude|do not use) (?:any |generated |ai )?(?:images?|pictures?|photos?|illustrations?|screens?|mockups?)\b/i.test(
      brief,
    );
  const available = [...published, ...seeds];
  return requested.flatMap((id) => {
    const pattern = available.find(
      (p) =>
        p.topic === id &&
        validPattern(p) &&
        !(noScreen && /^(phone|screen)/.test(p.visual)) &&
        !p.visual
          .split('-')
          .some((k) =>
            new RegExp('\\b(?:no|without|avoid|exclude|do not use) (?:any )?' + k + 's?\\b', 'i').test(brief),
          ),
    );
    if (!pattern) return [];
    const structure =
      pattern.visual === 'table' ? 'table' : 'exhibit [' + pattern.visual.split('-').join(', ') + ']';
    return [
      needs[id].purpose +
        ' Use ' +
        structure +
        '. ' +
        visuals[pattern.visual] +
        ' ' +
        bridges[pattern.bridge],
    ];
  });
}
