import type { Frame, Story } from './storyboard';
import { fit } from './measure';
import { SlideProblem } from './problem';

// Only the chat exporter opts in. Never substitute for invalid data, a missing
// required phrase, a capture, or a slide whose links would be lost.
export function addHints(story: Story, hints: Set<number>, targets: number[]) {
  if (!targets.length || hints.size + targets.length > 8) return false;
  for (const n of targets) {
    const s = story.slides[n - 1];
    if (!s || hints.has(n) || s.capture || s.type === 'image' || s.type === 'mermaid' || s.exhibit?.required?.length ||
        s.agendaData?.items.some(i => i.slide != null) ||
        s.exhibit?.blocks.some(b => 'items' in b && b.items.some(i => i.slide != null))) return false;
  }
  targets.forEach(n => hints.add(n));
  return true;
}

// The critic numbers physical pages. Map only known geometry failures back
// to authored slides. The builder also reports missing visible content to
// the author, but that alone is never grounds for replacing a slide.
export function pageLayoutProblem(issues: string[], pages: Frame[], includeMissing = false) {
  if (issues.some(i => /count changed|Inactive or missing/.test(i))) return;
  const pageIssues = issues.filter(i => /^Slide \d+ · /.test(i));
  const missing = pageIssues.some(i => /^Slide \d+ · Missing or clipped content/i.test(i));
  if ((!includeMissing && missing) || !pageIssues.length || !pageIssues.every(i =>
    /^Slide \d+ · (?:Missing or clipped content|Object outside the canvas|Overlapping text|Text extends beyond|Text crosses|Line or underline|Cannot verify text placement|Diagram spillover|Overlapping diagram groups)/i.test(i))) return;
  const affected = new Set<number>();
  for (const issue of pageIssues) {
    const page = pages[Number(issue.split(' ')[1]) - 1];
    if (page?.sourceIndex == null) return;
    affected.add(page.sourceIndex + 1);
  }
  const targets = [...affected];
  return new SlideProblem('SLIDE_LAYOUT', targets[0], missing ? 'visible content' : 'geometry',
    'Check authored slides ' + targets.join(', ') + '. ' +
    (missing ? 'Keep required phrases verbatim in editable visible objects. Check wrapped labels and clipping.'
      : 'Separate text and connectors. Use full-width tables or graphs and shorten labels.'),
    'render', targets);
}

// Read only authored content fields. Do not copy tool arguments, prompts,
// renderer objects or binary data into a presentation.
function detailLines(s: Frame) {
  const result = [s.title, s.takeaway, s.description, s.content, s.leftContent, s.rightContent,
    s.exhibit?.section, s.exhibit?.question, s.exhibit?.callout];
  const table = (data: NonNullable<Frame['tableData']>) => {
    for (const row of data.rows)
      result.push(row.map((v, j) => data.headers[j] + ' — ' + v).join(' | '));
  };
  const chart = (data: NonNullable<Frame['chartData']>) => {
    result.push(data.yAxisLabel);
    for (const [i, category] of data.categories.entries())
      result.push([category, ...data.series.map(series => series.name + ' — ' + series.values[i])].join(' | '));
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
      const labels = new Map(b.nodes.map(n => [n.id, n.label]));
      for (const n of b.nodes) result.push([n.label, n.detail].filter(Boolean).join(' — '));
      for (const e of b.edges) result.push([labels.get(e.from), e.label, labels.get(e.to)].filter(Boolean).join(' → '));
    } else for (const item of b.items)
      result.push([item.label, item.value, item.detail, item.progress].filter(v => v != null).join(' · '));
  }
  const flow = s.processData ?? s.swimlaneData;
  for (const step of flow?.steps ?? [])
    result.push([step.number, step.lane, step.title, step.description].filter(v => v != null).join(' · '));
  for (const edge of flow?.edges ?? [])
    result.push([edge.from, edge.label, edge.to].filter(v => v != null).join(' → '));
  for (const item of s.stats ?? []) result.push([item.label, item.value, item.caption].filter(Boolean).join(' · '));
  for (const event of s.timelineData?.events ?? [])
    result.push([event.date, event.title, event.description].filter(Boolean).join(' · '));
  for (const item of s.iconGridData?.items ?? []) result.push([item.title, item.desc].filter(Boolean).join(' · '));
  for (const item of s.agendaData?.items ?? []) result.push([item.title, item.description].filter(Boolean).join(' · '));
  for (const col of s.kanbanData?.columns ?? []) result.push([col.header, ...col.cards].join(' · '));
  for (const card of s.metricCardsData?.cards ?? [])
    result.push([card.label, card.value, card.trend, card.trendValue].filter(Boolean).join(' · '));
  for (const level of s.pyramidData?.levels ?? []) result.push([level.label, level.description].filter(Boolean).join(' · '));
  for (const item of s.radialProgressData?.items ?? []) result.push(item.label + ' — ' + item.value + '%');
  for (const stage of s.funnelData?.stages ?? [])
    result.push(stage.label + ' — ' + (s.funnelData?.valuePrefix ?? '') + stage.value + (s.funnelData?.valueSuffix ?? ''));
  for (const person of s.teamData?.members ?? []) result.push([person.name, person.role, person.bio].filter(Boolean).join(' · '));
  for (const spot of s.geoData?.markers ?? []) result.push([spot.label, spot.lat, spot.lng].join(' · '));
  if (s.quoteData) result.push(s.quoteData.quote, s.quoteData.attribution, s.quoteData.role);
  if (s.beforeAfterData) for (const panel of [s.beforeAfterData.left, s.beforeAfterData.right])
    result.push(panel.label, panel.content);
  if (s.swotData) for (const key of ['strengths','weaknesses','opportunities','threats'] as const)
    result.push(key, ...s.swotData[key]);
  const matrix = s.comparisonMatrixData;
  if (matrix) for (const row of matrix.rows)
    result.push([row.criteria, ...matrix.headers.slice(1).map(h => h + ' — ' + (row[h] ?? '')),
      row.winner && 'Preferred — ' + row.winner].filter(Boolean).join(' | '));
  return result.filter((v): v is string => !!v);
}

// Called after prepare(), so evidence references are validated and the exact
// source records are already in the notes. No model-generated rewrite.
export function textHint(s: Frame, font: string): Frame {
  const lines = detailLines(s);
  const title = fit(s.title, font, 8.5, 0.85, 26, 19, true) ? s.title : 'Review this slide';
  const block = s.exhibit?.blocks[0];
  const summary = [s.takeaway, s.description, s.exhibit?.callout, s.content, s.exhibit?.question, block?.title,
    block?.kind === 'statement' && !block.detail ? block.text : undefined].find(v =>
    v && v !== title && !/https?:/i.test(v) && fit(v, font, 7.9, 1.1, 18, 16));
  const kind = block?.kind ?? s.type;
  const cue = kind === 'graph' || kind === 'process' || kind === 'swimlane'
    ? 'Use the steps and connections in the speaker notes to rebuild the diagram.'
    : kind === 'chart' || kind === 'table'
      ? 'Review the values in the speaker notes before rebuilding the ' + kind + '.'
      : 'Review the original details in the speaker notes before presenting.';
  const content = [summary, cue].filter(Boolean).join('\n\n');
  const hint: Frame = {
    type: 'content', title, content, sourceIndex: s.sourceIndex, jump: s.jump,
    claims: s.claims, evidence: s.evidence,
    speakerNotes: [s.speakerNotes, ...lines].filter(Boolean).join('\n'),
  };
  if (s.exhibit) {
    hint.type = 'exhibit';
    delete hint.content;
    hint.exhibit = { version: 1, id: s.exhibit.id, blocks: [
      { kind: 'statement', id: 'hint', text: summary || cue, detail: summary ? cue : undefined },
    ] };
    // A long source line may itself be the reason the exhibit did not fit.
    if (hint.evidence) {
      hint.speakerNotes += '\n' + hint.evidence;
      delete hint.evidence;
    }
    for (const c of s.claims ?? [])
      hint.speakerNotes += '\n' + [c.label, c.status, c.value, c.unit, c.period, c.source].filter(v => v != null).join(' · ');
  }
  return hint;
}
