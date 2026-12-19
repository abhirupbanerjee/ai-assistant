/* global model, solutionEngine */
const api = solutionEngine(model);
const el = (id) => document.getElementById(id);
const esc = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const { metrics, entities, periods } = model;
const primary = metrics.slice(0, 4);
const bank = metrics[0].fields[0] === 'capital';
const views = [
  ...new Set([
    'Overview',
    ...metrics.map((m) => m.view).filter((x) => x !== 'Catalogue'),
    'Peers',
    ...(bank ? ['Stress'] : []),
    'Evidence',
    'Catalogue',
  ]),
];
el('name').textContent = model.name;
el('source').textContent = 'Source · ' + model.source + ' · All records and thresholds are illustrative.';
for (const entity of ['Sector', ...entities]) el('entity').add(new Option(entity, entity));
for (const period of periods) el('period').add(new Option(period, period));
el('period').value = periods.at(-1);
let view = 'Overview',
  previous,
  selected = metrics[0],
  loss = 20;
const table = (labels, rows) =>
  '<div class="scroll"><table><thead><tr>' +
  labels.map((x) => '<th>' + esc(x) + '</th>').join('') +
  '</tr></thead><tbody>' +
  rows.map((row) => '<tr>' + row.map((x) => '<td>' + esc(x) + '</td>').join('') + '</tr>').join('') +
  '</tbody></table></div>';
function render() {
  const p = el('period').value,
    e = el('entity').value;
  const calc = (m, scope = e, period = p) => api.calculate(m.id, scope, period);
  const show = (m, scope = e, period = p) => api.format(calc(m, scope, period), m.unit);
  const records = api.select(model.rows, e, p);
  const tasks = api.select(model.actions, e, p).filter((a) => view !== 'AML' || a.kind === 'AML');
  const filings = api.select(model.filings, e, p);
  const group = metrics.filter((m) => m.view === view);
  const m = group.includes(selected) ? selected : group[0] || selected;
  el('views').innerHTML = views
    .map(
      (x, i) => '<button data-view="' + i + '" aria-pressed="' + (x === view) + '">' + esc(x) + '</button>',
    )
    .join('');
  const trend = (metric) => {
    const values = periods.map((t) => calc(metric, e, t));
    const points = values.filter((v) => v != null);
    if (!points.length) return '<p>Awaiting observations</p>';
    const low = Math.min(...points),
      high = Math.max(...points);
    const coords = values.map((v, i) => [
      38 + (494 * i) / Math.max(1, values.length - 1),
      145 - (110 * (v - low)) / (high - low || 1),
    ]);
    return (
      '<h3>' +
      esc(metric.name) +
      ' · ' +
      esc(e) +
      '</h3><svg role="img" aria-label="Historical trend" viewBox="0 0 570 198">' +
      values
        .map((v, i) => {
          const [x, y] = coords[i];
          return (
            (v == null
              ? ''
              : (i && values[i - 1] != null
                  ? '<line x1="' +
                    coords[i - 1][0] +
                    '" y1="' +
                    coords[i - 1][1] +
                    '" x2="' +
                    x +
                    '" y2="' +
                    y +
                    '" stroke="#058581" stroke-width="4"/>'
                  : '') +
                '<circle cx="' +
                x +
                '" cy="' +
                y +
                '" r="5" fill="#004955"/><text x="' +
                x +
                '" y="' +
                (y - 13) +
                '" text-anchor="middle" font-size="14">' +
                esc(v) +
                '</text>') +
            '<text x="' +
            x +
            '" y="180" text-anchor="middle" font-size="12">' +
            esc(periods[i]) +
            '</text>'
          );
        })
        .join('') +
      '</svg><small>' +
      esc(metric.unit) +
      ' · ' +
      esc(metric.formula) +
      '</small>'
    );
  };
  const tiles = (list) =>
    '<div class="grid">' +
    list
      .map((metric) => {
        const idx = periods.indexOf(p),
          prev = idx ? calc(metric, e, periods[idx - 1]) : null;
        return (
          '<button class="tile" data-metric="' +
          metric.id +
          '">' +
          esc(metric.name) +
          '<strong>' +
          esc(show(metric)) +
          '</strong><small>' +
          esc(metric.id) +
          (prev == null ? '' : ' · Prior ' + esc(api.format(prev, metric.unit))) +
          '</small></button>'
        );
      })
      .join('') +
    '</div>';
  const actionList = () =>
    tasks.length
      ? tasks
          .map(
            (a) =>
              '<aside><b>' +
              esc(a.entity) +
              ' · ' +
              esc(a.task) +
              '</b><p>' +
              esc(a.owner) +
              ' · ' +
              api.days(a) +
              ' days overdue</p><small>' +
              esc(a.id.replaceAll('_', '-')) +
              ' · ' +
              esc(a.due) +
              ' · ' +
              esc(a.evidence) +
              '</small></aside>',
          )
          .join('')
      : '<p>No action records for this selection.</p>';
  let html = '<h2>' + esc(view) + ' · ' + esc(p) + '</h2>';
  if (view === 'Overview') {
    html +=
      '<p>' +
      esc(model.objective) +
      '</p>' +
      tiles(primary) +
      '<div class="split"><article>' +
      trend(primary[0]) +
      '</article><article><h3>Priorities</h3>' +
      actionList() +
      '</article></div>';
  } else if (view === 'Peers') {
    html +=
      '<article>' +
      table(
        ['Entity', ...primary.map((x) => x.name)],
        ['Sector', ...entities].map((x) => [x, ...primary.map((metric) => show(metric, x))]),
      ) +
      '</article>';
  } else if (view === 'Stress') {
    html +=
      '<article><h3>Eligible capital loss</h3><label>Equal loss <input id="loss" type="range" min="0" max="100" value="' +
      loss +
      '"> <span id="pct"></span></label><div id="scenario"></div><small>Fixed scenario deducts the recorded loss at each institution. Gaps are summed without netting.</small></article>';
  } else if (view === 'Catalogue') {
    html +=
      '<article><input aria-label="Filter catalogue" id="search" placeholder="Filter by name, field or ID"><p>' +
      (metrics.length+(model.plannedMetrics?.length||0)) +
      ' definitions</p><div id="list"></div></article>';
  } else if (view === 'Evidence') {
    html +=
      '<article>' +
      table(
        ['Entity', 'Reference', 'Input', 'Observation'],
        records.flatMap((r) => Object.entries(r.values).map(([k, v]) => [r.entity, r.evidence, k, v])),
      ) +
      '</article>';
  } else {
    html += tiles(group);
    if (view === 'AML' || view === 'Actions') html += actionList();
    else if (view === 'Reporting')
      html +=
        '<article>' +
        table(
          ['Entity', 'Return', 'Due', 'Received', 'Status'],
          filings.map((f) => [
            f.entity,
            f.name,
            f.due,
            f.received,
            f.disputed ? 'Disputed' : !f.received ? 'Missing' : f.received > f.due ? 'Late' : 'On time',
          ]),
        ) +
        '</article>';
    else
      html +=
        '<article>' +
        trend(m) +
        table(
          ['Entity', ...m.fields, m.name, 'Evidence'],
          records.map((r) => [r.entity, ...m.fields.map((k) => r.values[k]), show(m, r.entity), r.evidence]),
        ) +
        '<p>' +
        esc(m.decision) +
        ' · ' +
        esc(m.owner) +
        ' · ' +
        esc(m.action) +
        '</p></article>';
  }
  if (view === 'Peers' || view === 'Overview') {
    const heat = metrics.filter((x) => x.view !== 'Catalogue' && calc(x) != null);
    html +=
      '<article><h3>Exception review</h3><div class="scroll"><table><thead><tr><th>Measure</th>' +
      entities.map((x) => '<th>' + esc(x) + '</th>').join('') +
      '</tr></thead><tbody>' +
      heat
        .map(
          (x) =>
            '<tr><td>' +
            esc(x.name) +
            '</td>' +
            entities
              .map((y) => {
                const n = calc(x, y),
                  bad =
                    n != null &&
                    (x.op === 'gap' || x.op === 'reviews' || x.op === 'overdue' || x.op === 'age'
                      ? n > 0
                      : x.op === 'timely'
                        ? n < 100
                        : x.threshold != null
                          ? n < x.threshold
                          : null);
                return (
                  '<td class="' +
                  (bad ? 'warn' : bad === false && n != null ? 'ok' : '') +
                  '">' +
                  esc(show(x, y)) +
                  (bad ? ' · Review' : '') +
                  '</td>'
                );
              })
              .join('') +
            '</tr>',
        )
        .join('') +
      '</tbody></table></div></article>';
  }
  el('content').innerHTML = html;
  if (el('loss')) {
    const update = () => {
      loss = Number(el('loss').value);
      el('pct').textContent = loss + '%';
      el('scenario').innerHTML = table(
        ['Entity', 'Baseline', 'Stressed', 'Gap', 'Fixed loss ratio'],
        ['Sector', ...entities].map((x) => [
          x,
          ...[0, loss].map((l) => api.format(api.calculate('K021', x, p, l))),
          api.format(api.calculate('K024', x, p, loss), 'B$m'),
          api.format(api.calculate('K021', x, p, 'fixed')),
        ]),
      );
    };
    el('loss').oninput = update;
    update();
  }
  if (el('list')) {
    const filter = () => {
      el('list').innerHTML = table(
        ['KPI', 'Name', 'Value', 'Calculation', 'View', 'Owner'],
        [...metrics,...(model.plannedMetrics||[]).map(m=>({...m,planned:true,formula:'No observations',view:'Planned'}))]
          .sort((a,b)=>a.id.localeCompare(b.id))
          .filter((x) => JSON.stringify(x).toLowerCase().includes(el('search').value.toLowerCase()))
          .map((x) => [x.id, x.name, x.planned?'Unavailable':show(x), x.formula, x.view, x.owner]),
      );
    };
    el('search').oninput = filter;
    filter();
  }
}
function reset() {
  previous = undefined;
  el('answer').textContent = '';
  el('evidence').textContent = '';
  render();
}
el('entity').onchange = el('period').onchange = reset;
el('views').onclick = (event) => {
  if (event.target.dataset.view != null) {
    view = views[event.target.dataset.view];
    render();
  }
};
el('content').onclick = (event) => {
  const button = event.target.closest('[data-metric]');
  if (button) {
    selected = metrics.find((x) => x.id === button.dataset.metric);
    view = selected.view;
    render();
  }
};
el('ask').onsubmit = (event) => {
  event.preventDefault();
  const result = api.ask(el('question').value, el('entity').value, el('period').value, previous);
  if (result.status === 'answered') {
    previous = result.key;
    el('entity').value = result.entity;
    el('period').value = result.period;
    selected = metrics.find((m) => m.id === result.key) || selected;
    if (views.includes(result.view)) view = result.view;
    render();
  }
  el('answer').textContent = result.text;
  el('evidence').textContent = result.status === 'answered' ? result.evidence.join(' · ') : '';
};
render();
