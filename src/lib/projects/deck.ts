import {architectureFrames} from './architecture';
import engine from '../../../public/solution-engine';
import { formula, type Solution, type Metric } from './model';
import { produce, type ProductionOptions } from '../pptxgen/produce';
import type { Story, Frame } from '../pptxgen/storyboard';
import { SiteError } from '../site-hosting/policy';

export type Purpose = 'pitch' | 'review' | 'solution' | 'performance';
export function projectStory(
  s: Solution,
  source: string,
  revision: string,
  screenshot: Buffer,
  purpose: Purpose = 'pitch',
): Story {
  const api = engine(s),
    last = s.periods.at(-1)!,
    previous = s.periods.at(-2);
  const current = s.rows.filter((r) => r.period === last);
  const metrics = s.metrics.filter((m) => api.calculate(m.id) != null);
  const priority = s.actions
    .filter((a) => a.period === last && a.asOf > a.due)
    .sort((a, b) => Number(b.critical) - Number(a.critical) || a.due.localeCompare(b.due));
  const primary =
    (purpose==='performance' ? metrics.find(m=>m.fields.join('/')==='timely/expected'):undefined) ?? metrics.find(
      (m) =>
        m.threshold != null &&
        m.op === 'ratio' &&
        s.entities.some((e) => (api.calculate(m.id, e) ?? Infinity) < m.threshold!),
    ) ?? metrics[0];
  if (!primary) throw new SiteError('No complete metric for this period.');
  const gap = metrics.find(
    (m) => m.op === 'gap' && m.threshold === primary.threshold && m.fields.join() === primary.fields.join(),
  );
  const display = (v: number | null, unit: string) =>
    api.format(v == null ? null : Number(v.toFixed(2)), unit);
  const val = (m: Metric, entity = 'Sector', period = last, shock: 0 | 20 | 'fixed' = 0) =>
    display(api.calculate(m.id, entity, period, shock), m.unit);
  const ranked = s.entities
    .map((entity) => ({ entity, value: api.calculate(primary.id, entity) }))
    .filter((r): r is { entity: string; value: number } => r.value != null)
    .sort((a, b) => a.value - b.value);
  if (!ranked.length) throw new SiteError('Missing entity results.');
  const under = primary.threshold != null && ranked[0].value < primary.threshold;
  const focus = under ? ranked[0].entity : (priority[0]?.entity ?? ranked[0].entity);
  const record = current.find((r) => r.entity === focus);
  if (!record) throw new SiteError('The selected entity has no source record for this period.');
  const target = primary.threshold == null ? '' : display(primary.threshold, primary.unit);
  const aggregate = val(primary),
    result = val(primary, focus),
    ratio = primary.op === 'ratio';
  const metric = primary.name.toLowerCase();
  const note =
    primary.name +
    ' · ' +
    primary.id +
    ' · ' +
    formula(primary) +
    '\n' +
    record.evidence +
    '\nWorkbook ' +
    source +
    '\nSite revision ' +
    revision;
  const fictional = s.sources.some((x) => /synthetic|fictional/i.test(x.classification));
  const decision = purpose === 'pitch' ? 'Decide whether to pilot this workflow.' : primary.decision;
  const frames: Frame[] = [];
  const add = (frame: Frame) => {
    frames.push({
      ...frame,
      evidence: note + '\n' + (frame.evidence || ''),
      speakerNotes: frame.speakerNotes || frame.description || frame.title,
    });
  };
  const finding = under
    ? focus + ' is below the ' + target + ' target'
    : focus + ' recorded ' + result + ' for ' + metric;
  const question = gap && under ? focus + ' needs ' + val(gap, focus) + ' to reach the target' : finding;
  add({
    type: 'title',
    title: finding,
    hero: {
      value: gap && under ? val(gap, focus) : result,
      label: gap && under ? gap.name + ' at ' + focus : primary.name + ' at ' + focus,
    },
    description:
      primary.name +
      ' is ' +
      aggregate +
      ' overall and ' +
      result +
      ' at ' +
      focus +
      '.' +
      (target ? '' : ' ' + primary.decision),
    speakerNotes: s.objective + ' ' + decision + ' ' + question,
  });
  const workflow: Frame = {
    type: 'process',
    title: 'How a reported figure leads to a decision',
    replaceableIcons:true,
    description: s.objective,
    processData: {
      steps: [
        { number: 1, icon:'source', title: 'Source', description: record.evidence },
        { number: 2, icon:'measure', title: primary.name, description: focus + ' · ' + result },
        { number: 3, icon:'owner', title: primary.owner, description: primary.decision },
        { number: 4, icon:'action', title: 'Follow-up', description: primary.action },
      ],
    },
    speakerNotes: s.flows
      .map((f) =>
        [
          s.components.find((c) => c.id === f.from)?.name,
          f.interface,
          s.components.find((c) => c.id === f.to)?.name,
        ].join(' → '),
      )
      .join('\n'),
  };
  if(purpose==='solution'||purpose==='performance')
    for(const frame of architectureFrames(s,purpose,primary.id))add(frame);
  if (purpose === 'pitch') add(workflow);
  const [a, b] = primary.fields;
  const name = (field: string) => s.fields.find((f) => f.id === field)?.name ?? field;
  const amount = (field: string, v: number) =>
    display(v, s.fields.find((f) => f.id === field)?.unit ?? 'count');
  const delta = previous ? api.calculate(primary.id, focus, previous) : null;
  const detail: Frame = {
    type: 'stats',
    title: question === finding ? primary.name + ' at ' + focus : question,
    description: primary.name + ' at ' + focus + ' · ' + last,
    stats: ratio
      ? [
          { label: name(a), value: amount(a, record.values[a]) },
          { label: name(b), value: amount(b, record.values[b]) },
          { label: primary.name, value: result, caption: target ? 'Target ' + target : primary.decision },
        ]
      : [
          { label: 'Overall', value: aggregate },
          { label: focus, value: result },
          { label: 'Owner', value: primary.owner },
        ],
    speakerNotes: formula(primary) + '\n' + record.evidence,
  };
  add(detail);
  const series = ['Sector', focus].map((entity) => ({
    name: entity === 'Sector' ? 'Overall' : entity,
    values: s.periods.map((p) => api.calculate(primary.id, entity, p)),
  }));
  if (series.every((line) => line.values.every((v) => v != null)) && s.periods.length > 1) {
    add({
      type: 'chart',
      title:
        previous && delta != null
          ? focus + ' moved from ' + val(primary, focus, previous) + ' to ' + result
          : primary.name + ' over time',
      description: primary.name + ' (' + primary.unit + ') · ' + s.periods[0] + ' to ' + last,
      chartData: {
        categories: s.periods,
        chartType: 'line',
        series: series.map((x) => ({ name: x.name, values: x.values as number[] })),
      },
      evidence: s.rows
        .filter((r) => r.entity === focus)
        .map((r) => r.evidence)
        .join(', '),
    });
  }
  const compare: Frame = {
    type: 'table',
    title: primary.name + ' across ' + s.entities.length + ' entities',
    description: 'Results for ' + last + '. The overall figure uses the combined inputs.',
    tableData: {
      headers: ['Scope', ...metrics.slice(0, 4).map((m) => m.name)],
      rows: ['Sector', ...s.entities].map((e) => [
        e === 'Sector' ? 'Overall' : e,
        ...metrics.slice(0, 4).map((m) => val(m, e)),
      ]),
    },
  };
  if (purpose === 'review') add(compare);
  if (priority.length) {
    const first = priority[0],
      days = (Date.parse(first.asOf) - Date.parse(first.due)) / 86400000;
    add({
      type: 'table',
      title: first.entity + ' has an action ' + days + (days === 1 ? ' day' : ' days') + ' overdue',
      description: 'Overdue actions as of ' + first.asOf + '. Check the evidence before closing a case.',
      tableData: {
        headers: ['Action', 'Owner', 'Due date', 'Reference'],
        columnWidths: [3.5, 2, 1.8, 1.7],
        rows: priority.map((v) => [v.entity + ' · ' + v.task, v.owner, v.due, v.id.replaceAll('_', '-')]),
      },
      speakerNotes: priority.map((v) => v.id + ' · ' + v.evidence).join('\n'),
    });
  } else {
    add({
      type: 'icon-grid',
      title: 'What the team should check next',
      description: s.objective,
      iconGridData: {
        items: [
          { icon: 'owner', title: primary.owner, desc: primary.decision },
          { icon: 'action', title: focus, desc: primary.action },
        ],
      },
    });
  }
  if (gap && ratio && current.every((r) => Number.isFinite(r.values.fixedLoss))) {
    const peer = current.find((r) => r.entity !== focus);
    const scenarios = [0, 'fixed', 20] as const;
    const loss = (entity: string, mode: (typeof scenarios)[number]) => {
      const row = current.find((r) => r.entity === entity)!;
      return amount(a, mode === 'fixed' ? row.values.fixedLoss : (row.values[a] * mode) / 100);
    };
    const same = val(gap, focus, last, 20) === val(gap, focus, last, 'fixed');
    add({
      type: 'table',
      title: same
        ? 'Both scenarios leave ' + focus + ' with a ' + val(gap, focus, last, 20) + ' gap'
        : 'How losses affect ' + focus,
      description:
        'Both scenarios hold ' +
        name(b) +
        ' constant. The percentage loss applies separately to each entity.',
      tableData: {
        headers: [
          'Scenario',
          focus + ' loss',
          ...(peer ? [peer.entity + ' loss'] : []),
          'Overall ratio',
          focus + ' gap',
        ],
        rows: scenarios.map((mode) => [
          mode === 0 ? 'Baseline' : mode === 'fixed' ? 'Fixed losses' : '20% per entity',
          loss(focus, mode),
          ...(peer ? [loss(peer.entity, mode)] : []),
          val(primary, 'Sector', last, mode),
          val(gap, focus, last, mode),
        ]),
      },
      speakerNotes: formula(gap) + '\n' + current.map((r) => r.evidence).join(', '),
    });
  } else if (purpose === 'pitch') add(compare);
  const timely = metrics.find((m) => m.op === 'timely'),
    received = metrics.find((m) => m.op === 'received');
  if (purpose === 'review' && timely && received) {
    const cohort = s.filings.filter((f) => f.period === last);
    add({
      type: 'stats',
      title: 'Receipt and timeliness answer different questions',
      description: cohort.length + ' expected filings in ' + last,
      stats: [
        { label: received.name, value: val(received) },
        { label: timely.name, value: val(timely) },
      ],
    });
  }
  const demo = frames.length + 1;
  add({
    type: 'content',
    title: 'Trace the result to the underlying record',
    capture: screenshot,
    content:
      'Select ' +
      focus +
      ' in ' +
      last +
      '.\n\nCheck ' +
      metric +
      ' against ' +
      result +
      '.\n\nVerify the source record, ' +
      record.evidence +
      '.',
    speakerNotes:
      'Open the authorized Site from Projects. If offline, return to the calculation and use the recorded values.',
    jump: {
      label: 'Review the calculation',
      slide: frames.indexOf(frames.find((v) => v.type === 'stats')!) + 1,
    },
  });
  add({
    type: 'closing',
    title: purpose === 'pitch' ? 'Should we pilot this workflow?' : 'Decisions for the next review',
    description: primary.owner + ' · ' + primary.decision,
    content: [primary.action, ...s.roadmap.slice(0, 2)].join('\n'),
    speakerNotes: s.roadmap.join('\n'),
    jump: { label: 'Return to the demo', slide: demo },
  });
  frames[0].jump = { label: 'Go to the dashboard', slide: demo };
  return {
    title: s.name,
    organizationName: s.name,
    accentColor: s.accent,
    request:purpose==='solution'?'Solution design and architecture':purpose==='performance'?'Performance and KPI architecture':undefined,
    brief: { audience: s.audience, purpose, decision },
    footer: last + (fictional ? '   /   Illustrative data and targets' : ''),
    slides: frames,
  };
}
export async function produceBriefing(
  s: Solution,
  source: string,
  revision: string,
  shot: Buffer,
  purpose: Purpose,
  options: ProductionOptions = {},
) {
  const story=projectStory(s,source,revision,shot,purpose);
  story.designLibrary=await (await import('../design-library/store')).selection('project',story);
  return produce(story,options);
}
export async function briefing(s: Solution, source: string, revision: string, shot: Buffer) {
  return (await produceBriefing(s, source, revision, shot, 'pitch')).buffer;
}
