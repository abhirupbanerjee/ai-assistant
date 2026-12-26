import { relationships } from './intent';
import type { Frame, Story } from './storyboard';
import { fit, fontFor } from './measure';
import { SlideProblem } from './problem';

// Only the chat exporter opts in. Never substitute for invalid data, a missing
// required phrase, a capture, or a slide whose links would be lost.
export function addHints(story: Story, hints: Set<number>, targets: number[]) {
  if (!targets.length || hints.size + targets.length > 8) return false;
  for (const n of targets) {
    const s = story.slides[n - 1];
    if (
      !s ||
      hints.has(n) ||
      s.revisionGuide ||
      s.capture ||
      s.type === 'image' ||
      s.type === 'mermaid' ||
      s.exhibit?.required?.length ||
      s.agendaData?.items.some((i) => i.slide != null) ||
      s.exhibit?.blocks.some((b) => 'items' in b && b.items.some((i) => i.slide != null))
    )
      return false;
  }
  targets.forEach((n) => hints.add(n));
  return true;
}

// The critic numbers physical pages. Map only known geometry failures back
// to authored slides. The builder also reports missing visible content to
// the author, but that alone is never grounds for replacing a slide.
export function pageLayoutProblem(issues: string[], pages: Frame[], includeMissing = false) {
  if (issues.some((i) => /count changed|Inactive or missing/.test(i))) return;
  const pageIssues = issues.filter((i) => /^Slide \d+ · /.test(i));
  const missing = pageIssues.some((i) => /^Slide \d+ · Missing or clipped content/i.test(i));
  if (
    (!includeMissing && missing) ||
    !pageIssues.length ||
    !pageIssues.every((i) =>
      /^Slide \d+ · (?:Missing or clipped content|Object outside the canvas|Overlapping text|Text extends beyond|Text crosses|Line or underline|Cannot verify text placement|Diagram spillover|Overlapping diagram groups)/i.test(
        i,
      ),
    )
  )
    return;
  const affected = new Set<number>();
  for (const issue of pageIssues) {
    const page = pages[Number(issue.split(' ')[1]) - 1];
    if (page?.sourceIndex == null) return;
    affected.add(page.sourceIndex + 1);
  }
  const targets = [...affected];
  return new SlideProblem(
    'SLIDE_LAYOUT',
    targets[0],
    missing ? 'visible content' : 'geometry',
    'Check authored slides ' +
      targets.join(', ') +
      '. ' +
      (missing
        ? 'Keep required phrases verbatim in editable visible objects. Check wrapped labels and clipping.'
        : 'Separate text and connectors. Use full-width tables or graphs and shorten labels.'),
    'render',
    targets,
  );
}

// Read only authored content fields. Do not copy tool arguments, prompts,
// renderer objects or binary data into a presentation.
function detailLines(s: Frame) {
  const result = [
    s.title,
    s.takeaway,
    s.description,
    s.content,
    s.leftContent,
    s.rightContent,
    s.exhibit?.section,
    s.exhibit?.question,
    s.exhibit?.callout,
  ];
  const table = (data: NonNullable<Frame['tableData']>) => {
    for (const row of data.rows) result.push(row.map((v, j) => data.headers[j] + ' — ' + v).join(' | '));
  };
  const chart = (data: NonNullable<Frame['chartData']>) => {
    result.push(data.yAxisLabel);
    for (const [i, category] of data.categories.entries())
      result.push(
        [category, ...data.series.map((series) => series.name + ' — ' + series.values[i])].join(' | '),
      );
  };
  if (s.tableData) table(s.tableData);
  if (s.chartData) chart(s.chartData);
  for (const b of s.exhibit?.blocks ?? []) {
    result.push(b.title);
    if (b.kind === 'statement') result.push(b.text, b.detail);
    else if (b.kind === 'table') table(b);
    else if (b.kind === 'chart') chart(b);
    else if (b.kind === 'layers') for (const r of b.rows) result.push([r.label, ...r.items].join(' · '));
    else if (b.kind === 'graph') {
      const labels = new Map(b.nodes.map((n) => [n.id, n.label]));
      for (const n of b.nodes) result.push([n.label, n.detail].filter(Boolean).join(' — '));
      for (const e of b.edges)
        result.push([labels.get(e.from), e.label, labels.get(e.to)].filter(Boolean).join(' → '));
    } else
      for (const item of b.items)
        result.push(
          [item.label, item.value, item.detail, item.progress].filter((v) => v != null).join(' · '),
        );
  }
  const flow = s.processData ?? s.swimlaneData;
  for (const step of flow?.steps ?? [])
    result.push([step.number, step.lane, step.title, step.description].filter((v) => v != null).join(' · '));
  for (const edge of flow?.edges ?? [])
    result.push([edge.from, edge.label, edge.to].filter((v) => v != null).join(' → '));
  for (const item of s.stats ?? [])
    result.push([item.label, item.value, item.caption].filter(Boolean).join(' · '));
  for (const event of s.timelineData?.events ?? [])
    result.push([event.date, event.title, event.description].filter(Boolean).join(' · '));
  for (const item of s.iconGridData?.items ?? [])
    result.push([item.title, item.desc].filter(Boolean).join(' · '));
  for (const item of s.agendaData?.items ?? [])
    result.push([item.title, item.description].filter(Boolean).join(' · '));
  for (const col of s.kanbanData?.columns ?? []) result.push([col.header, ...col.cards].join(' · '));
  for (const card of s.metricCardsData?.cards ?? [])
    result.push([card.label, card.value, card.trend, card.trendValue].filter(Boolean).join(' · '));
  for (const level of s.pyramidData?.levels ?? [])
    result.push([level.label, level.description].filter(Boolean).join(' · '));
  for (const item of s.radialProgressData?.items ?? []) result.push(item.label + ' — ' + item.value + '%');
  for (const stage of s.funnelData?.stages ?? [])
    result.push(
      stage.label +
        ' — ' +
        (s.funnelData?.valuePrefix ?? '') +
        stage.value +
        (s.funnelData?.valueSuffix ?? ''),
    );
  for (const person of s.teamData?.members ?? [])
    result.push([person.name, person.role, person.bio].filter(Boolean).join(' · '));
  for (const spot of s.geoData?.markers ?? []) result.push([spot.label, spot.lat, spot.lng].join(' · '));
  if (s.quoteData) result.push(s.quoteData.quote, s.quoteData.attribution, s.quoteData.role);
  if (s.beforeAfterData)
    for (const panel of [s.beforeAfterData.left, s.beforeAfterData.right])
      result.push(panel.label, panel.content);
  if (s.swotData)
    for (const key of ['strengths', 'weaknesses', 'opportunities', 'threats'] as const)
      result.push(key, ...s.swotData[key]);
  const matrix = s.comparisonMatrixData;
  if (matrix)
    for (const row of matrix.rows)
      result.push(
        [
          row.criteria,
          ...matrix.headers.slice(1).map((h) => h + ' — ' + (row[h] ?? '')),
          row.winner && 'Preferred — ' + row.winner,
        ]
          .filter(Boolean)
          .join(' | '),
      );
  return result.filter((v): v is string => !!v);
}

// Content briefs are native, editable text. Prefer the agreed decision and
// slide intent. Protected holds use fixed instructions and no rejected prose.
function briefRows(purpose: string, goal: string, proof: string): Pick<Frame, 'content' | 'revisionGuide'> {
  return { revisionGuide: true, content: [purpose, goal, proof].join('\n') };
}
// Keep complete sentences. A longer handover belongs in the slide notes.
function paragraph(font: string, choices: (string | undefined)[], fallback: string, bold = false) {
  for (const value of choices) {
    const copy = value?.replace(/\s+/g, ' ').trim();
    if (copy && !/https?:|\{\{|__preview=/.test(copy) && fit(copy, font, 7.02, 1.05, 17, 14, bold))
      return copy;
  }
  return fallback;
}
function purpose(story: Story, protectedContent = false) {
  const topic = [story.title, story.request, story.brief?.purpose].join(' ');
  const decision = protectedContent ? undefined : story.brief?.decision;
  const audience = protectedContent ? undefined : story.brief?.audience;
  const choose = (copy: string) =>
    paragraph(
      fontFor(story.font),
      [audience && decision ? 'For ' + audience + ' — ' + decision : undefined, decision, copy],
      'Identify the decision, the evidence behind it and who should act next.',
      true,
    );
  if (/citizen|one.stop|digital government|public services/i.test(topic))
    return choose(
      'Explain how citizens could use one portal for several services. Identify what agencies must change before the first launch.',
    );
  if (/pilot|trial/i.test(topic))
    return choose(
      'Define the pilot’s scope and who will run it. Explain which results would justify extending it to more users.',
    );
  if (/proposal|pitch|business case/i.test(topic))
    return choose(
      'Describe the problem, compare the proposed change with the current approach and state what the sponsor must approve.',
    );
  if (/training|walkthrough/i.test(topic))
    return choose(
      'Teach the audience to complete the task independently. Show how to recognize a correct result and recover from a common mistake.',
    );
  if (!protectedContent && story.title)
    return choose(
      'Explain why “' +
        story.title +
        '” matters to the audience. Connect the evidence to the decision or action it supports.',
    );
  return choose(
    'Identify the problem the audience needs to resolve. Connect the recommended action to the strongest available evidence.',
  );
}

// Describe only the shape of a protected draft. Counts are editing instructions,
// never claims about the underlying service or system.
function structure(s?: Frame) {
  if (!s) return;
  const block = s.exhibit?.blocks.find((b) => b.kind === 'graph');
  const flow = s.processData ?? s.swimlaneData;
  if (block || flow) {
    const count = block?.nodes.length ?? flow!.steps.length;
    const edges = block?.edges.length ?? flow?.edges?.length ?? Math.max(0, count - 1);
    return (
      'Check the draft diagram (' +
      count +
      (count === 1 ? ' node, ' : ' nodes, ') +
      edges +
      (edges === 1 ? ' connection' : ' connections') +
      '). Confirm each direction, owner and exception against the source.'
    );
  }
  const table = s.tableData ?? s.exhibit?.blocks.find((b) => b.kind === 'table');
  if (table)
    return (
      'Verify each of the ' +
      table.rows.length +
      ' draft rows against the source. Confirm the units and period for each column.'
    );
  const chart = s.chartData ?? s.exhibit?.blocks.find((b) => b.kind === 'chart');
  if (chart)
    return (
      'Verify the ' +
      chart.series.length +
      ' draft series across ' +
      chart.categories.length +
      ' categories. Check units and the time period.'
    );
  if (s.timelineData)
    return (
      'Check each of the ' + s.timelineData.events.length + ' milestone dates against the approved schedule.'
    );
  if (s.leftContent && s.rightContent)
    return 'Check both sides of the comparison against the same period, population and source.';
  if (s.content) {
    const count = s.content.split(/\n+/).filter(Boolean).length;
    return count > 1
      ? 'Check the sources for all ' + count + ' draft paragraphs. Separate proposals from confirmed facts.'
      : 'Verify the main claim against the original source. Separate the proposed action from any reported outcome.';
  }
}

export function verificationGuide(story: Story, advice = '', source?: Frame) {
  const diagram = /workflow|branch|lane/i.test(advice);
  const country = /country|jurisdiction/i.test(advice);
  const licence = /licen[cs]e/i.test(advice);
  const copy = briefRows(
    purpose(story, true),
    diagram
      ? 'Explain who starts the process, where responsibility changes and who approves it.'
      : country
        ? 'Compare how each country delivers the service and which practices could transfer.'
        : licence
          ? 'Distinguish the permitted uses, costs and obligations for each software option.'
          : 'State the claim this decision depends on. Separate confirmed facts from assumptions.',
    diagram
      ? 'Draw the owner lanes and decision points. Label both branch outcomes and any return path.'
      : country
        ? 'Use a table with the service, result, date and primary source for each country.'
        : licence
          ? 'Compare licence terms by version and cite each publisher’s official record.'
          : 'Include a primary source, date and scope for each claim. Mark any remaining gaps explicitly.',
  );
  const detail = diagram
    ? 'Confirm where each branch leads, who handles exceptions and whether a return path is required.'
    : country
      ? 'For each example, separate the current service from the proposed adaptation. Leave unconfirmed results blank.'
      : licence
        ? 'List the product, version, licence and redistribution conditions. Flag any term the publisher has not confirmed.'
        : 'Separate what is known from what still needs confirmation. Identify the decision that depends on the missing evidence.';
  return {
    ...copy,
    content: [
      copy.content,
      /target or a reported result/i.test(advice)
        ? 'Check the dated source to establish whether the figure is a target or an observed result.'
        : /unavailable citation|full URL/i.test(advice)
          ? 'Locate the original publication and confirm the complete address and passage supporting the claim.'
          : /reconcile the displayed/i.test(advice)
            ? 'Find the cited record and match the exact statement or figure to its source before restoring the exhibit.'
            : country || licence
              ? detail
              : (structure(source) ?? detail),
      'Illustrative structure only. The disputed content is withheld pending verification.',
    ].join('\n'),
  };
}

function contentBrief(story: Story, s: Frame, font: string, protectedContent: boolean) {
  const scene = story.intent?.[s.sourceIndex ?? -1];
  const block = s.exhibit?.blocks[0];
  const kind = block?.kind ?? s.type;
  const topic = scene?.topic;
  const service = /service|citizen|agency|agencies/i.test(
    [story.title, story.request, protectedContent ? '' : s.title].join(' '),
  );
  const diagram = ['graph', 'process', 'swimlane', 'timeline', 'layers'].includes(kind);
  const data = ['table', 'chart', 'comparison', 'two-column', 'stats'].includes(kind);
  function instructions(): [string, string] {
    if (topic === 'architecture')
      return [
        'Trace a request from the user through the application to the system of record. Explain what each component owns and how the result returns.',
        'Label each interface with the data it carries. Use separate arrows for requests and responses and mark any trust boundary the data crosses.',
      ];
    if (topic === 'deployment')
      return [
        'Explain where the application, integrations and data run. Identify who operates each environment and which services depend on it.',
        'Group components by hosting zone. Trace inbound traffic, mark access controls and distinguish the normal route from any confirmed backup route.',
      ];
    if (topic === 'onboarding')
      return [
        'Follow one service from selection to launch. Explain who maps the current process, agrees on eligibility rules and signs off the pilot.',
        'Draw a lane for each owner. Show the integration test, the approval decision and where a failed check sends the service for correction.',
      ];
    if (topic === 'timeline' || kind === 'timeline')
      return [
        'Explain which milestones determine when the next phase can begin. Name the deliverable and the person who accepts it at each stage.',
        'Place milestones on one time axis. Label dependencies, distinguish proposed dates from commitments and show what would delay the next phase.',
      ];
    if (diagram || topic === 'workflow')
      return [
        'Walk through one case from intake to completion. Identify what each participant receives, the decision they make and who acts next.',
        'Give each owner a lane. Label the inputs and branch outcomes. Trace one successful case and show where an exception returns for correction.',
      ];
    if (data)
      return [
        'Explain the main difference between the options and why it matters to the decision. Separate measured results from assumptions.',
        'Compare like measures side by side. Identify the period, units and source for each value. Highlight the difference that changes the recommendation.',
      ];
    if (kind === 'image')
      return [
        'Describe the activity the illustration should depict, who is involved and the detail that helps the audience understand the main point.',
        'Use a labelled example or editable diagram. Identify the subject and its surroundings, then caption the feature that supports the conclusion.',
      ];
    if (service)
      return [
        'Trace one application from submission to decision. Explain which agency checks each document, what it shares and who approves the result.',
        'Show the applicant and each agency in separate lanes. Follow a complete case to approval, then trace a missing document back for correction.',
      ];
    return [
      'Explain the main finding and why it changes the audience’s next decision. Identify the owner, the proposed action and its intended result.',
      'Give one concrete example. Pair the claim with its source, flag the main assumption and explain what evidence would change the recommendation.',
    ];
  }
  const [goal, proof] = instructions();
  const pick = (items: (string | undefined)[], fallback: string) =>
    paragraph(
      font,
      items.filter((v) => v !== s.title),
      fallback,
    );
  const slideGoal = pick([goal], 'Explain the main finding, why it matters and what happens next.');
  const visualGoal = pick(
    [proof],
    'Show the supporting evidence, where it came from and how it affects the decision.',
  );
  const authored = !protectedContent && scene && !scene.derived ? scene : undefined;
  const serviceExample = !protectedContent && service && !diagram && !data && !topic && kind !== 'image';
  // Use only complete units that will fit. Never promote protected material
  // or emit the author prompt as audience-facing copy.
  const row = (items: (string | undefined)[], fallback: string, bold = false) => {
    for (const item of items) {
      const copy = item?.replace(/\s+/g, ' ').trim();
      if (
        copy &&
        copy !== s.title &&
        !/https?:|\{\{|__preview=|Bearer |file:\/\//i.test(copy) &&
        fit(copy, font, 7.28, 0.69, 15, 13, bold)
      )
        return copy;
    }
    return fallback;
  };
  const first = row(
    [
      purpose(story, protectedContent),
      !protectedContent ? story.brief?.decision : undefined,
      serviceExample
        ? 'Show how citizens could apply once while each agency remains responsible for its own decision.'
        : undefined,
    ],
    'Explain the proposed approach, who owns each step and the decision the audience needs to make.',
  );
  const point = row(
    [
      protectedContent && !diagram && !data && !topic && s.content
        ? 'The original text exceeded the available space. Recover one verified point and put supporting detail in speaker notes.'
        : undefined,
      authored?.narrative,
      authored?.takeaway,
      ...(protectedContent
        ? []
        : [s.takeaway, s.exhibit?.callout, s.exhibit?.question, s.description, s.content, block?.title]),
      serviceExample
        ? 'One application could follow the citizen through intake, review and a decision without re-entering the same information.'
        : undefined,
      slideGoal,
    ],
    serviceExample ? 'A citizen could submit one form and track the decision across agencies.' : slideGoal,
  );
  const labels =
    !protectedContent && scene?.visible?.length ? new Intl.ListFormat('en').format(scene.visible) : undefined;
  const explicitLayout = authored?.visual && authored.visual.length >= 30 ? authored.visual : undefined;
  const visual = row(
    [
      explicitLayout,
      protectedContent && !diagram && !data && !topic && s.content
        ? 'Use one editable text box for the conclusion and a short supporting example. Keep the source and any qualifications visible.'
        : undefined,
      serviceExample
        ? 'Draw three lanes from left to right. Citizen submits a form and documents. Intake checks them. The reviewer decides.'
        : undefined,
      labels ? 'Show ' + labels + '.' : undefined,
      visualGoal,
    ],
    visualGoal,
  );
  const facts = protectedContent
    ? []
    : detailLines(s).filter((v) => v !== s.title && v !== point && v !== visual);
  const paths: string[] = [];
  if (!protectedContent) {
    const graph = relationships(s);
    for (const link of graph.links) {
      const from = graph.labels[link.from - 1],
        to = graph.labels[link.to - 1];
      if (from && to) paths.push([from, link.label, to].filter(Boolean).join(' → '));
    }
  }
  const examplePath =
    'Complete → send to reviewer → notify citizen. Missing document → request correction → return to intake.';
  const detail = row(
    [
      protectedContent ? structure(s) : undefined,
      paths.join('. '),
      authored?.detail,
      data ? facts.filter((f) => /\d/.test(f)).join(' · ') : undefined,
      labels,
      ...facts.filter((f) => /\d/.test(f)),
      serviceExample ? examplePath : undefined,
      ...facts,
      authored?.question,
    ],
    diagram
      ? 'Show the starting input, owner and outcome. Label each decision path and connect exceptions to the step that resolves them.'
      : data
        ? 'Use one column per option. Mark unavailable values as unknown and separate estimates from observed results.'
        : 'Identify the proposed action, who makes the decision and what the audience should do next.',
  );
  const source = row(
    [
      authored?.sourceLabel,
      protectedContent ? undefined : s.evidence,
      protectedContent
        ? undefined
        : s.speakerNotes?.split('\n').find((v) => /^(?:source|reference|evidence)\b/i.test(v)),
    ],
    protectedContent
      ? 'Illustrative outline only. No verified claim or figure is supplied. Confirm the process before publication.'
      : serviceExample
        ? 'Illustrative pilot design. Confirm the proposed roles and document requirements with both agencies.'
        : 'Draft content. Source not confirmed. Label any proposed figures as estimates pending verification.',
  );
  const rows = [first, point, visual, detail, source];
  // Do not drop the data or evidence rows to make text fit. Use the
  // measured full-width fallback in composition for unusual fonts.
  return { revisionGuide: true, content: rows.join('\n') };
}

export function missingVisual(story: Story, s: Frame): Frame {
  const protect = !!story.protectHintNotes;
  const title = 'Revision needed · ' + s.title;
  return {
    type: 'content',
    title:
      protect || !fit(title, fontFor(story.font), 8.5, 0.85, 26, 19, true)
        ? 'Illustration needs review'
        : title,
    sourceIndex: s.sourceIndex,
    jump: s.jump,
    ...contentBrief(story, s, fontFor(story.font), protect),
    ...(!protect
      ? {
          speakerNotes: [
            s.speakerNotes,
            s.description,
            s.content,
            'If the illustration remains unavailable, use a labelled diagram or a captioned example.',
          ]
            .filter(Boolean)
            .join('\n'),
          evidence: s.evidence,
          claims: s.claims,
        }
      : {}),
  };
}

export function textHint(s: Frame, font: string, story: Story): Frame {
  const lines = detailLines(s);
  const title = fit('Revision needed · ' + s.title, font, 8.5, 0.85, 26, 19, true)
    ? 'Revision needed · ' + s.title
    : 'Revision needed';
  const guide = contentBrief(story, s, font, !!story.protectHintNotes);
  if (story.protectHintNotes)
    return {
      type: 'content',
      title: 'Slide needs review',
      sourceIndex: s.sourceIndex,
      jump: s.jump,
      ...guide,
    };
  const intent = story.intent?.[s.sourceIndex ?? -1];
  const notes = [
    'Rebuild this slide around one supported point. Use the material below and preserve the sources.',
    intent?.question,
    intent?.takeaway,
    intent?.narrative,
    intent?.detail,
    intent?.sourceLabel,
    intent && !intent.derived ? 'Visual direction — ' + intent.visual : undefined,
    intent?.visible?.length ? 'Keep visible — ' + intent.visible.join(', ') : undefined,
    ...(intent?.links ?? []).map((e) => e.from + ' → ' + e.to + (e.label ? ' (' + e.label + ')' : '')),
    intent?.transition ? 'Lead into the next slide — ' + intent.transition : undefined,
    'If space is still limited, keep one example visible and retain supporting detail in the speaker notes.',
    s.speakerNotes,
    ...lines,
  ];
  const hint: Frame = {
    type: 'content',
    title,
    ...guide,
    sourceIndex: s.sourceIndex,
    jump: s.jump,
    claims: s.claims,
    evidence: s.evidence,
    speakerNotes: notes.filter(Boolean).join('\n'),
  };
  // Keep the original exhibit identity while using the same native
  // instruction rows for charts, tables and graph exhibits.
  if (s.exhibit?.id) hint.guideId = s.exhibit.id;
  return hint;
}
