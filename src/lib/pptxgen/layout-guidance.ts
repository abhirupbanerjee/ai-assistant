import { analysisAdvice, architectureAdvice } from '../design-library/views';
import { positiveCues, storyAdvice, type Pattern } from '../design-library/story-guidance';
import { diagramBrief } from '../diagram-gen/brief';
import { capabilities } from './features';
import { requiresNative } from './workflow-fallback';

// Describe the structure, never send specimen facts or example slide copy to
// the author. Renderable counterparts live in scripts/fixtures/presentation-layouts.ts.
type LayoutExample = {
  cue: RegExp;
  use: string;
  avoid: string;
  requires?: 'regions' | 'graphs' | 'mermaid' | 'illustration';
};

export const layoutExamples = {
  exchange: {
    cue: /\b(?:sequence\s*diagrams?|message (?:order|sequence|exchange)|requests?[ /-]+(?:and )?responses?|api (?:calls?|interactions?|callbacks?))\b/i,
    requires: 'mermaid',
    use: 'For message order use mermaid with sequenceDiagram. Show named participants, requests and replies in actual order.',
    avoid: 'A row of system boxes hides who replies to whom.',
  },
  journey: {
    cue: /\b(?:(?:citizen|user|customer|applicant|patient|employee) (?:experience|journey|flow)|journeys?|flowcharts?|process flows?|workflows?|decision (?:paths?|trees?))\b/i,
    use: 'For a journey use native processData.steps and edges. Separate user actions, exception paths and owner handoffs when space allows.',
    avoid: 'Connect every outcome and return. A side note alone loses the branch. Label continuations.',
  },
  owners: {
    cue: /\b(?:on[ -]?boarding (?:steps?|workflows?|flows?|process)|handoffs?|hand[ -]overs?|swimlanes?|cross[- ]team|approval (?:flows?|gates?|workflows?)|sign[- ]offs?|who (?:owns|approves))\b/i,
    use: 'For ownership use swimlaneData with one lane per known owner. Attach approvals and returns to the responsible steps.',
    avoid: 'A status board loses the handoff. Never infer owners or returns.',
  },
  comparison: {
    cue: /\b(?:compar(?:e|ing|ison)|versus|trade-?offs?|shortlist|rank(?:ed|ing)?|prioriti[sz](?:e|ation)|scor(?:e|ing|ecard)|top (?:\d+|ten)|selection (?:criteria|framework))\b/i,
    use: 'Compare like criteria in a native table. For a small matrix use exhibit columns [table, statement], weights [2,1]. Explain the selection rule.',
    avoid:
      'Keep mandatory checks separate from scores. Explain ties and deferrals. Repeat headers on wide continuations.',
    requires: 'regions',
  },
  assurance: {
    cue: /\b(?:legal requirements?|regulatory obligations?|compliance (?:checks?|review)|release (?:criteria|conditions)|risk register|data sovereignty|governance model)\b/i,
    use: 'For each release condition show the check, evidence needed and responsible owner in a native table. Mark unknowns.',
    avoid:
      'Distinguish current obligations from proposed controls. A named owner or high score does not prove approval.',
  },
  trend: {
    cue: /\b(?:trends?|over time|growth|month(?:ly| over month)|quarter(?:ly| over quarter)|performance review|time series)\b/i,
    use: 'For comparable observations pair native chartData with one supported implication using split-left. Give the period, unit and baseline.',
    avoid: 'Keep targets separate from results. A screenshot loses the editable workbook.',
    requires: 'regions',
  },
  systems: {
    cue: /\b(?:architectures?|systems? (?:map|design|interfaces?)|data (?:flow|exchange)|integrations?|deployment topology)\b/i,
    use: 'Use an editable exhibit graph for system interfaces. Name the endpoints and label directed connections. Use layers for component membership alone.',
    avoid: 'Stacked boxes cannot establish data flows. Distinguish proposed links from confirmed ones.',
    requires: 'graphs',
  },
  schedule: {
    cue: /\b(?:road[ -]?maps?|time[ -]?lines?|gantt|project schedule|milestones?|roll[ -]?out|phase[ -]?wise|phased (?:release|delivery|plan))\b/i,
    use: 'Use timelineData.gantt for schedules (weeks for 3–6 months, months for a year). Group activities, meetings, deliverables and milestones by phase. Give each phase an exit condition. Use timelineData.events for simple dates.',
    avoid: 'Do not turn a proposed phase into a dated commitment.',
  },
  lessons: {
    cue: /\b(?:best practices?|lessons (?:learned|learnt)|implementations globally|international (?:examples?|comparisons?|benchmarks?)|country examples?|case studies)\b/i,
    use: 'For transferable lessons use an editable table with one row per case and columns for source, observed practice and proposed local application.',
    avoid:
      'Keep qualifications visible. A list of logos or a ranking without comparable evidence hides the lesson.',
  },
  readiness: {
    cue: /\b(?:current state|as[ -]is|existing (?:assets?|capabilities|infrastructure|systems?|platforms?)|readiness assessment|gap analysis|due diligence)\b/i,
    use: 'For readiness use two-column with verified capabilities on the left and specific checks still required on the right.',
    avoid: 'Do not treat an existing system as proof of integration, capacity or permission to reuse data.',
  },
  measures: {
    cue: /\b(?:kpis?|outcome measures?|success metrics?|performance indicators?|measurement (?:framework|plan)|baseline metrics?)\b/i,
    use: 'For a measurement plan use a native table with outcome, metric definition and data source. Label proposed targets and missing baselines.',
    avoid: 'Avoid plotting unlike units or targets as a measured trend.',
  },
  decision: {
    cue: /\b(?:decision (?:brief|request|needed)|board (?:paper|meeting|decision)|recommendations?|approve|approval|authori[sz]ation|executive summary|go[ /-]no[ /-]go)\b/i,
    use: 'For a decision use two-column with the action and accountable owner on one side and remaining conditions on the other.',
    avoid: 'A generic closing picture can obscure what the audience may approve.',
  },
  visual: {
    cue: /\b(?:screenshots?|mock[ -]?ups?|interface demo|screen (?:design|capture)|walkthrough|photographs?|photos?|illustrations?|product demo)\b/i,
    requires: 'illustration',
    use: 'Use a photo to illustrate a setting. For a real interface use a verified capture only when available. Label a proposed phone or screen mockup as illustrative.',
    avoid:
      'Never generate a screenshot as evidence or bake instructions, figures or connectors into a picture.',
  },
} satisfies Record<string, LayoutExample>;

export type LayoutId = keyof typeof layoutExamples;

// This is a small set of suggestions, independent of required diagram coverage.
// No new slide, provider call, tool parameter or per-format quota is implied.
export function layoutGuidance(request: string, published: Pattern[] = []) {
  // Avoid drawing cues from labels in pasted diagrams. Preserve explicit layout
  // instructions even when another phrase would normally match a specimen.
  const brief = request.replace(/\r\n/g, '\n');
  if (diagramBrief(brief) !== brief) return '';
  const fixedFormat =
    /\b(?:text[ -]only|outline only|no visuals?|no diagrams?|mermaid[ -]only|only mermaid|exact (?:template|layout|mermaid)|mermaid (?:flowcharts?|workflows?|timelines?|journeys?|vector)|(?:match|follow|preserve|keep|use) (?:the |my )?(?:supplied |attached |existing |original )?(?:template|layout))\b/i;
  const fixedMermaid = /\b(?:in|as|to|using|with) (?:an? )?mermaid\b|\buse mermaid (?:diagrams?|for)\b/i;
  const content = brief.replace(
    /\b(?:no|without(?: using)?|avoid|exclude|do not use) (?:any )?mermaid\b/gi,
    '',
  );
  if (fixedFormat.test(content) || fixedMermaid.test(content)) return '';

  const native = requiresNative(brief);
  const cues = positiveCues(content);
  const selected = capabilities.regions ? storyAdvice(brief, cues, published).slice(0, 4) : [];
  for (const example of Object.values<LayoutExample>(layoutExamples)) {
    if (selected.length >= 3) break;
    if (!cues.some((line) => example.cue.test(line))) continue;
    if (example.requires === 'mermaid' && native) continue;
    if (
      example.requires === 'illustration' &&
      (native ||
        !capabilities.regions ||
        /\b(?:no|without|avoid|exclude|do not use) (?:any |generated |ai )?(?:images?|pictures?|photos?|illustrations?)\b/i.test(
          brief,
        ))
    )
      continue;
    if (example.requires === 'regions' && !capabilities.regions) continue;
    if (example.requires === 'graphs' && !capabilities.graphs) continue;
    selected.push(example.use + ' ' + example.avoid);
  }
  const advice = capabilities.regions && architectureAdvice(cues, capabilities.graphs, native, content);
  if (advice && (selected.length < 3 || /solution (?:architecture|design)/i.test(content))) {
    const systems = selected.findIndex((hint) => hint.startsWith(layoutExamples.systems.use));
    if (systems >= 0) selected[systems] += ' ' + advice;
    else if (selected.length < 3) selected.push(advice);
  }
  if (capabilities.regions && selected.length < 3)
    selected.push(...analysisAdvice(cues, content).slice(0, 3 - selected.length));
  return selected.length
    ? '\nOptional layouts for the requested content only. Follow the explicit format, edit scope and slide limit. Never copy layout instructions onto slides.\n' +
        selected.join('\n')
    : '';
}
