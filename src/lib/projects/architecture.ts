import type { Frame } from '../pptxgen/storyboard';
import { formula, type Solution } from './model';
import engine from '../../../public/solution-engine';

export function architectureFrames(s: Solution, purpose: 'solution' | 'performance', primary: string) {
  const frames: Frame[] = [];
  const app = engine(s);
  const latest = s.periods.at(-1)!;
  const metric = s.metrics.find((m) => m.id === primary)!;
  const process = (
    title: string,
    description: string,
    labels: string[][],
    edges?: { from: number; to: number }[],
  ) => {
    frames.push({
      type: 'process',
      title,
      description,
      processData: {
        steps: labels.map(([title, description], i) => ({
          number: i + 1,
          title,
          description,
          kind: edges && edges.filter((e) => e.from === i + 1).length > 1 ? 'fork' : undefined,
        })),
        edges,
      },
    });
  };

  const component = (id: string) => s.components.find((x) => x.id === id)!;
  const root = s.fields.find((f) => metric.fields.includes(f.id));
  const dataset = s.datasets.find((d) => d.id === root?.dataset);
  if (purpose === 'solution') {
    // Keep every modeled interface, including feedback and multiple sources.
    // Partition at interface boundaries and repeat shared endpoints.
    const connected = new Set(s.flows.flatMap((f) => [f.from, f.to]));
    for (let start = 0; start < s.flows.length;) {
      const ids = new Set<string>();
      let end = start;
      while (end < s.flows.length) {
        const f = s.flows[end];
        if (new Set([...ids, f.from, f.to]).size > 4 || end - start >= 4) break;
        ids.add(f.from);
        ids.add(f.to);
        end++;
      }
      const nodes = s.components
        .filter((c) => ids.has(c.id))
        .map((c) => ({ id: c.id, label: c.name, detail: c.boundary }));
      const edges = s.flows.slice(start, end).map(({ from, to }) => ({ from, to }));
      frames.push({
        type: 'exhibit',
        title:
          'Solution architecture' +
          (end === s.flows.length && !start ? '' : ' · interfaces ' + (start + 1) + '–' + end),
        description: 'Component boundaries and direction of exchange. See the interface register for status.',
        exhibit: { version: 1, role: 'diagram', blocks: [{ kind: 'graph', nodes, edges }] },
      });
      start = end;
    }
    const isolated = s.components.filter((c) => !connected.has(c.id));
    if (isolated.length)
      frames.push({
        type: 'table',
        title: 'Components without modeled interfaces',
        tableData: { headers: ['Component', 'Boundary'], rows: isolated.map((c) => [c.name, c.boundary]) },
      });
    frames.push({
      type: 'table',
      title: 'Interfaces and trust boundaries',
      description: 'Confirm each target interface before implementation.',
      tableData: {
        headers: ['From', 'Interface', 'To', 'Boundary', 'State'],
        rows: s.flows.map((f) => [
          component(f.from).name,
          f.interface,
          component(f.to).name,
          component(f.to).boundary,
          f.state,
        ]),
      },
    });
    if (s.risks.length)
      frames.push({
        type: 'table',
        title: 'Questions before operational use',
        description: 'Review open items with the responsible owner.',
        tableData: { headers: ['Item', 'Open issue'], rows: s.risks.map((risk, i) => [String(i + 1), risk]) },
      });
    frames.push({
      type: 'table',
      title: 'Solution design decisions',
      description: s.objective,
      tableData: {
        headers: ['Decision', 'Implementation'],
        rows: s.decisions.map((d, i) => [d, s.roadmap[i] || 'Review with ' + metric.owner]),
      },
    });
  } else {
    const data = s.metrics.filter((m) => m.view !== 'Catalogue');
    const measures = [...data, ...(s.plannedMetrics ?? [])].sort((a, b) => a.id.localeCompare(b.id));
    const owners = Array.from(new Set(measures.map((m) => m.owner)));
    const labels = owners.map((owner) => [
      owner,
      measures
        .filter((m) => m.owner === owner)
        .map((m) => m.id)
        .join(', '),
    ]);
    for (let i = 0; i < labels.length; i += 4) {
      const subset = labels.slice(i, i + 4);
      const group =
        subset.length < 4
          ? subset
          : [
              [
                s.plannedMetrics ? 'Intake and controls' : 'Operating teams',
                subset
                  .slice(0, 2)
                  .map((x) => x.join(' · '))
                  .join(' / '),
              ],
              [
                s.plannedMetrics ? 'Analysis and governance' : 'Review teams',
                subset
                  .slice(2)
                  .map((x) => x.join(' · '))
                  .join(' / '),
              ],
            ];

      process(
        'Performance map' + (labels.length > 4 ? ' · ' + (i / 4 + 1) : ''),
        'Accountability from operating teams to the review audience',
        [['Measures', latest], ...group, [s.audience, 'Review exceptions']],
        group.flatMap((_, j) => [
          { from: 1, to: j + 2 },
          { from: j + 2, to: group.length + 2 },
        ]),
      );
    }
    const peer = data.find((m) => m.id !== primary && m.op === 'ratio' && m.fields[1] === metric.fields[1]);
    const base = [
      [dataset?.source || 'Source', dataset?.id || 'Inputs'],
      [
        s.fields.find((f) => f.id === metric.fields[1])?.name || 'Population',
        s.entities.length + ' entities · ' + latest,
      ],
      [metric.fields[0] || 'Observed', metric.decision.slice(0, 65)],
      [metric.id, formula(metric)],
    ];
    if (peer) base.push([peer.fields[0], peer.decision.slice(0, 65)], [peer.id, formula(peer)]);
    process(
      'KPI tree',
      'Calculation paths · ' + metric.unit + ' · ' + latest,
      base,
      peer
        ? [
            { from: 1, to: 2 },
            { from: 2, to: 3 },
            { from: 3, to: 4 },
            { from: 2, to: 5 },
            { from: 5, to: 6 },
          ]
        : undefined,
    );
    frames.push({
      type: 'table',
      title: 'Measures, decisions and accountability',
      description: 'Review period · ' + latest,
      tableData: {
        headers: ['Measure', 'Owner', 'Result', 'Decision'],
        rows: measures.map((m) => {
          const measured = data.find((v) => v.id === m.id);
          return [
            m.id + ' · ' + m.name,
            m.owner,
            measured ? app.format(app.calculate(m.id), measured.unit) : 'Unavailable',
            measured?.decision || 'No observations',
          ];
        }),
      },
    });
    const pair =
      data.find((m) => m.fields.join('/') === 'timely/expected') &&
      data.find((m) => m.fields.join('/') === 'received/expected');
    const periods = s.periods.slice(-2);
    if (
      pair &&
      periods.length === 2 &&
      s.rows.every((r) => ['expected', 'received', 'timely'].every((k) => Number.isFinite(r.values[k])))
    ) {
      const totals = periods.map((period) => {
        const sum = (field: string) =>
          s.rows.filter((r) => r.period === period).reduce((n, r) => n + Number(r.values[field]), 0);
        return [sum('timely'), sum('received') - sum('timely'), sum('expected') - sum('received')];
      });
      const change =
        Number(app.calculate(metric.id, 'Sector', periods[1])) -
        Number(app.calculate(metric.id, 'Sector', periods[0]));
      const lower = s.entities.filter(
        (e) =>
          s.rows.find((r) => r.period === periods[1] && r.entity === e)!.values.timely <
          s.rows.find((r) => r.period === periods[0] && r.entity === e)!.values.timely,
      );
      frames.push({
        type: 'chart',
        title: 'Timely, late and missing returns',
        description:
          metric.id +
          ' change of ' +
          Number(change.toFixed(2)) +
          ' percentage points.' +
          (lower.length ? ' Fewer timely returns in ' + lower.join(' and ') + '.' : ''),
        chartData: {
          categories: periods,
          chartType: 'bar',
          series: ['Timely', 'Late', 'Missing'].map((name, i) => ({ name, values: totals.map((t) => t[i]) })),
        },
      });
    }
    process('Decision workflow', 'Follow up each verified exception', [
      ['Verify evidence', 'Confirm period and cutoff'],
      [
        metric.id,
        app.format(app.calculate(metric.id), metric.unit) +
          (metric.threshold != null ? ' · flag below ' + metric.threshold + metric.unit : ''),
      ],
      [metric.owner, pair ? 'Separate late and missing' : 'Review exceptions'],
      ['Record outcome', 'Disposition and evidence'],
      [s.audience, dataset?.refresh || 'Review next period'],
    ]);
  }
  return frames;
}
