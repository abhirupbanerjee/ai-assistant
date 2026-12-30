import { fingerprint } from './disposition';
import { permitsCaption, substitution } from './alternatives';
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
      s.chartLinks?.length ||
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
  const chart = (data: NonNullable<Frame['chartData']>, title?: string) => {
    for (const [i, category] of data.categories.entries())
      result.push([title, category, ...data.series.map((series) =>
        series.name + ' — ' + [series.values[i], data.yAxisLabel].filter(v => v != null).join(' '),
      )].filter(Boolean).join(' | '));
  };
  if (s.tableData) table(s.tableData);
  if (s.chartData) chart(s.chartData);
  for (const b of s.exhibit?.blocks ?? []) {
    result.push(b.title);
    if (b.kind === 'statement') result.push(b.text, b.detail);
    else if (b.kind === 'table') table(b);
    else if (b.kind === 'chart') chart(b, b.title);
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

type Grid = Pick<NonNullable<Frame['tableData']>, 'headers' | 'rows'>;
type Chart = NonNullable<Frame['chartData']>;

function subject(s?: Frame) {
  const blocks = s?.exhibit?.blocks ?? [];
  if (s?.chartData || blocks.some(b => b.kind === 'chart')) return 'Chart';
  if (s?.tableData || blocks.some(b => b.kind === 'table')) return 'Table';
  if (s?.processData || s?.swimlaneData || blocks.some(b => b.kind === 'graph')) return 'Workflow';
  if (blocks.some(b => b.kind === 'layers')) return 'Architecture';
  if (s?.type === 'image') return 'Illustration';
  if (s?.timelineData) return 'Timeline';
  if (s?.leftContent || s?.rightContent) return 'Comparison';
  return 'Slide';
}

// These counts describe the omitted visual, never the truth of its claims.
// A disputed page cannot contribute a title, label, number, URL or free text.
function structure(s?: Frame) {
  if (!s) return '';
  const blocks = s.exhibit?.blocks ?? [];
  const graphs = blocks.filter(b => b.kind === 'graph');
  const flow = s.processData ?? s.swimlaneData;
  if (graphs.length || flow) {
    const nodes = flow?.steps?.length ?? graphs.reduce((n, g) => n + (g.nodes?.length ?? 0), 0);
    const edges = flow ? flow.edges?.length ?? (flow.showArrows === false ? 0 : Math.max(0, nodes - 1))
      : graphs.reduce((n, g) => n + (g.edges?.length ?? 0), 0);
    return 'The diagram contains ' + nodes + (nodes === 1 ? ' node' : ' nodes') + ', ' +
      edges + (edges === 1 ? ' connection.' : ' connections.');
  }
  const charts = s.chartData ? [s.chartData] : blocks.filter(b => b.kind === 'chart');
  if (charts.length) {
    const count = charts.reduce((n, c) => n + (c.series?.length ?? 0), 0);
    const categories = charts[0].categories?.length ?? 0;
    return charts.length > 1 ? 'The comparison covers ' + count + ' data series in ' + charts.length + ' charts.' :
      'The chart contains ' + count + ' data series across ' + categories + (categories === 1 ? ' category.' : ' categories.');
  }
  const table = s.tableData ?? blocks.find(b => b.kind === 'table');
  if (table) return 'The table contains ' + table.rows.length + ' data rows and ' + table.headers.length + ' columns.';
  if (s.timelineData?.gantt) return 'The schedule covers ' + s.timelineData.gantt.periods + ' ' + s.timelineData.gantt.unit + ' periods.';
  if (s.timelineData) return 'The timeline contains ' + s.timelineData.events.length + ' milestones.';
  return '';
}

export function verificationGuide(_story: Story, advice = '', source?: Frame) {
  const reason =
    /workflow|branch|lane/i.test(advice) ? 'The sequence of handoffs and branch outcomes could not be confirmed.' :
    /country|jurisdiction/i.test(advice) ? 'The country comparison lacks a supporting record for each jurisdiction.' :
    /licen[cs]e/i.test(advice) ? 'The licensing terms could not be confirmed against the publisher’s record.' :
    /target or a reported result/i.test(advice) ? 'The source does not establish whether the figure is a target or an observed result.' :
    /unavailable citation|full URL/i.test(advice) ? 'The citation was unavailable or did not match the retrieved source.' :
    /reconcile the displayed/i.test(advice) ? 'The displayed figures could not be reconciled with the cited record.' :
    'The supporting evidence did not establish the claim.';
  return {
    revisionGuide: true,
    description: subject(source) + ' content withheld pending verification.',
    content: [reason, structure(source)].filter(Boolean).join('\n'),
  };
}

function chartGrid(charts: (Chart & {title?: string})[]): Grid | undefined {
  const categories = charts[0].categories;
  if (!categories.length || charts.some(c =>
    c.categories.length !== categories.length || c.categories.some((v, i) => v !== categories[i]) ||
    !c.series.length || c.series.some(s => s.values.length !== categories.length || !s.values.every(Number.isFinite))
  )) return;
  const series = charts.flatMap(c => c.series.map(s => ({
    name: [c.title, s.name, c.yAxisLabel].filter(Boolean).join(' · '),
    values: s.values,
  })));
  if (new Set(series.map(s => s.name)).size !== series.length) return;
  return {
    headers: ['Category', ...series.map(s => s.name)],
    rows: categories.map((value, i) => [value, ...series.map(s => String(s.values[i]))]),
  };
}

function connections(s: Frame) {
  const graph = relationships(s);
  if ((s.swimlaneData ?? s.processData)?.showArrows === false) graph.links = [];
  return graph;
}

export function gridFor(s: Frame): Grid | undefined {
  if (s.chartData) return chartGrid([s.chartData]);
  if (s.tableData) return { headers: s.tableData.headers, rows: s.tableData.rows.map(row => row.map(String)) };
  const blocks = s.exhibit?.blocks ?? [];
  const charts = blocks.filter(b => b.kind === 'chart');
  if (charts.length && charts.length === blocks.length) return chartGrid(charts);
  if (blocks.length > 1) return;
  const b = blocks[0];
  if (b?.kind === 'table') return b;
  if (b?.kind === 'layers') return {
    headers: ['Layer', 'Components'], rows: b.rows.map(r => [r.label, r.items.join(' · ')]),
  };
  if (s.timelineData?.gantt) return {
    headers: [s.timelineData.gantt.unit === 'week' ? 'Week' : 'Month', 'Phase', 'Type', 'Activity'],
    rows: s.timelineData.events.map(e => [e.date, e.phase || '', e.kind || '', [e.title, e.description].filter(Boolean).join(' · ')]),
  };
  if (s.timelineData) return {
    headers: ['Date', 'Milestone'], rows: s.timelineData.events.map(e => [e.date, [e.title, e.description].filter(Boolean).join(' · ')]),
  };
  const flow = s.swimlaneData ?? s.processData;
  if (!flow && b?.kind !== 'graph') return;
  const {labels, links} = connections(s);
  const owner = flow?.steps.some(step => step.lane);
  const rows = labels.map((label, i) => {
    const step = flow?.steps.find(v => v.number === i + 1);
    const detail = step?.description ?? (b?.kind === 'graph' ? b.nodes[i].detail : undefined);
    const next = links.filter(link => link.from === i + 1)
      .map(link => [link.label, String(link.to)].filter(Boolean).join(' → ')).join('\n');
    return [String(i+1), ...(owner ? [step?.lane ?? ''] : []), [label, detail].filter(Boolean).join(' · '),
      ...(links.length ? [next] : [])];
  });
  return {
    headers: ['ID', ...(owner ? ['Owner'] : []), flow ? 'Activity' : 'Component',
      ...(links.length ? [flow ? 'Next ID' : 'Linked ID'] : [])],
    rows,
  };
}

const presentable = (v: string) => !/https?:|__preview=|Bearer |file:\/\/|\{\{|data:image|image prompt/i.test(v);
const concise = (v: string) => v.replace(/\s+/g, ' ').trim();

// Only reproduce a complete, verbatim passage or grid in protected research
// mode. A citation match alone never authorizes a claim or a value.
function matchSource(excerpts: readonly string[]) {
  const records = excerpts.map(source => '\n' + source.split(/\r?\n/).map(line =>
    line.replace(/^\s*\|(.*)\|\s*$/, '$1').split(/[|\t]/).map(concise).join(' | '),
  ).filter(line => !/^[ |:-]+$/.test(line)).join('\n') + '\n');
  return (rows: string[][]) => {
    const expected = rows.map(row => row.map(concise).join(' | ')).join('\n');
    return expected.length > 0 && records.some(source => source.includes('\n' + expected + '\n'));
  };
}

function gridChoices(grid: Grid) {
  const {headers, rows} = grid;
  const choices = [grid];
  // Repeat column headings and put consecutive ranges next to each other.
  // No averaging, rounding, category dropping or new totals.
  if (rows.length > 7 && rows.length <= 14 && headers.length <= 6) {
    const half = Math.ceil(rows.length / 2);
    choices.push({
      headers: [...headers, ...headers],
      rows: rows.slice(0, half).map((row, i) => [...row, ...(rows[i+half] ?? headers.map(() => ''))]),
    });
  }
  return choices;
}

type TableFit = (frame: Frame) => Frame | undefined;
export function textHint(s: Frame, font: string, story: Story, fitTable?: TableFit): Frame {
  const kind = subject(s);
  const protectedPage = !!story.protectHintNotes;
  const excerpts = story.fallbackSources?.get(s.sourceIndex ?? -1) ?? [];
  const supported = matchSource(excerpts);
  const title = presentable(s.title) && (!protectedPage || supported([[s.title]])) &&
    fit(s.title, font, 9, 0.86, 26, 19, true) ? s.title : kind + ' summary';
  const lines = protectedPage ? [] : detailLines(s);
  const base: Frame = {
    type: 'content', revisionGuide: true, title, sourceIndex: s.sourceIndex, jump: s.jump,
    ...(!protectedPage ? {
      guideId: s.exhibit?.id, claims: s.claims, evidence: s.evidence,
      speakerNotes: [s.speakerNotes, 'Original material retained in speaker notes.', ...lines].filter(Boolean).join('\n'),
    } : {}),
  };
  const grid = gridFor(s);
  const request = story.request ?? '';
  const reference = story.fallbackReferences?.get(s.sourceIndex ?? -1);
  const citationOnly = (v?: string) => !v || v.trim().replace(/^sources?:\s*/i,'').replace(/\/$/, '') === reference;
  const matched = protectedPage && !!reference && excerpts.length === 1 && !s.claims?.length &&
    citationOnly(s.evidence) && citationOnly(s.speakerNotes) && !!(s.evidence || s.speakerNotes) &&
    !s.exhibit && !!(s.chartData || s.tableData);
  const complete = story.assessAlternatives && (!protectedPage || matched) && title === s.title &&
    !s.leftContent && !s.rightContent && !s.chartLinks?.length && !s.exhibit?.required?.length;
  const reason = s.type === 'image' ? 'The illustration was unavailable.' :
    'The original ' + (kind === 'Slide' ? 'layout' : kind.toLowerCase()) + ' did not fit.';
  if (grid && fitTable && [grid.headers, ...grid.rows].every(row => row.every(presentable)) &&
      (!protectedPage || supported([grid.headers, ...grid.rows]))) {
    const from = kind === 'Chart' ? 'chart' : kind === 'Table' ? 'table' : kind === 'Workflow' ? 'workflow' : undefined;
    // Keep the complete interpretation visible. If it cannot fit alongside
    // the grid, retain the original draft path and its explicit warning.
    const context = [...new Set([s.takeaway, s.description, s.content, s.exhibit?.callout,
      ...(s.exhibit?.blocks ?? []).filter(b => b.kind !== 'chart').map(b => b.title)]
      .filter((v): v is string => !!v && v !== title))].join(' · ');
    const eligible = complete && from && (!protectedPage || !context || supported([[context]])) && (!context || (presentable(context) && fit(context, font, 8.95, 0.47, 14, 12)));
    for (const candidate of gridChoices(grid)) {
      const table = fitTable({
        ...base, type: 'table', description: eligible ? context || undefined : reason + ' The details are shown in an editable table.',
        tableData: {
          headers: candidate.headers, rows: candidate.rows,
          ...(candidate.headers[0] === 'ID' && (kind === 'Workflow') && {
            columnWidths: candidate.headers.map(h => h === 'ID' ? 1 : h === 'Owner' ? 3 : / ID$/.test(h) ? 3 : 5),
          }),
        },
      });
      if (table) {
        if (eligible && from) {
          if (matched) table.evidence = reference;
          table.substitution = substitution(from, table, request, grid);
          if (matched) table.substitution.sourceDigest = fingerprint(excerpts);
          if (from === 'workflow') table.substitution.workflow = connections(s);
        }
        return table;
      }
    }
  }

  const flow = s.swimlaneData ?? s.processData;
  const graph = connections(s);
  // Present alternate outcomes together. Never drop just one side of a decision.
  const paths = graph.labels.flatMap((name, i) => {
    const outgoing = graph.links.filter(link => link.from === i + 1);
    if (!outgoing.length) return [];
    const owner = flow?.steps.find(step => step.number === i + 1)?.lane;
    const start = [owner, name].filter(Boolean).join(' · ');
    const branches = outgoing.map(link =>
      [link.label, graph.labels[link.to - 1]].filter(Boolean).join(' → '));
    return [{ count: outgoing.length, text: start + (outgoing.length > 1 ? ' — ' : ' → ') + branches.join(' | ') }];
  }).sort((a, b) => b.count - a.count);
  const captions = [s.takeaway, s.description, s.exhibit?.callout, s.content, s.leftContent, s.rightContent];
  // A lone matched label or number cannot authorize part of a disputed grid.
  const values = protectedPage ? captions : [
    ...captions, ...paths.map(path => path.text), ...(paths.length ? [] : lines),
  ];
  const selected: string[] = [];
  for (const value of values) {
    if (selected.length >= 6) break;
    if (!value || !presentable(value) || value === s.title) continue;
    const row = concise(value);
    if (!row || selected.includes(row) || (protectedPage && (row.split(/\s+/).length < 3 || !supported([[row]])))) continue;
    if (fit([...selected, row].join('\n'), font, 8.95, 2.92, 17, 14)) selected.push(row);
  }
  if (complete && s.type === 'image' && permitsCaption(request) && selected.length &&
      captions.every(v => !v || v === title || selected.includes(concise(v)))) {
    const text: Frame = { ...base, content: selected.join('\n') };
    text.substitution = substitution('image', text, request);
    return text;
  }
  if (selected.length) return {
    ...base,
    description: reason + (protectedPage ? ' Only source-matched excerpts are shown.' :
      s.type === 'image' ? ' The accompanying text is shown below.' :
      flow || paths.length ? ' Selected steps are shown. Full paths are in the speaker notes.' :
      ' Selected details are shown. Full content is in the speaker notes.'),
    content: selected.join('\n'),
  };
  return {
    ...base, title: kind + ' unavailable', description: reason,
    content: [
      protectedPage ? 'Unverified details were withheld.' :
        s.type === 'image' ? 'No accompanying description was available.' :
        'The full content is preserved in the speaker notes.',
      structure(s),
    ].filter(Boolean).join('\n'),
  };
}

export function missingVisual(story: Story, s: Frame) {
  return textHint(s, fontFor(story.font), story);
}
