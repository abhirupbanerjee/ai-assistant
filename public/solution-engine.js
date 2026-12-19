// Shared by generated offline dashboards and the server that verifies them.
function solutionEngine(model) {
  const { entities, periods, metrics } = model;
  const last = periods[periods.length - 1];
  const round = (n) => Math.round(n * 10000) / 10000;
  const format = (v, unit = '%') =>
    v == null
      ? 'Awaiting inputs'
      : unit === 'B$m'
        ? 'B$' + round(v) + 'm'
        : round(v) + (unit === '%' ? '%' : unit === 'count' ? '' : ' ' + unit);
  const select = (list, scope, period) =>
    list.filter((x) => x.period === period && (scope === 'Sector' || x.entity === scope));
  const days = (a) => Math.max(0, (Date.parse(a.asOf) - Date.parse(a.due)) / 86400000);
  function calculate(key, scope = 'Sector', period = last, loss = 0, precise = false) {
    const round = (n) => (precise ? n : Math.round(n * 10000) / 10000);
    const m = metrics.find((x) => x.id === key);
    if (!m || !periods.includes(period) || !(scope === 'Sector' || entities.includes(scope))) return null;
    const batch = model.batches?.find((b) => b.period === period);
    if ((m.fields.join('/') === 'timely/expected' || m.fields.join('/') === 'received/expected') && !batch)
      return null;
    if (
      model.batches &&
      (!batch?.complete ||
        !Number.isFinite(Date.parse(batch.observed)) ||
        (m.fields.includes('timely') && !batch.cutoff))
    )
      return null;
    const rows = select(model.rows, scope, period);
    if (rows.length !== (scope === 'Sector' ? entities.length : 1)) return null;
    const [a, b] = m.fields;
    if (rows.some((r) => m.fields.some((f) => !Number.isFinite(r.values[f])))) return null;
    const total = (f) => rows.reduce((n, r) => n + r.values[f], 0);
    const capital = (r) => r.values[a] - (loss === 'fixed' ? r.values.fixedLoss : (r.values[a] * loss) / 100);
    const actions = select(model.actions, scope, period);
    const filings = select(model.filings, scope, period);
    switch (m.op) {
      case 'sum':
        return round(total(a));
      case 'max':
        return Math.max(...rows.map((r) => r.values[a]));
      case 'mean':
        return round(total(a) / rows.length);
      case 'ratio':
      case 'gap': {
        if (rows.some((r) => r.values[b] <= 0 || !Number.isFinite(capital(r)))) return null;
        if (m.op === 'gap')
          return round(
            rows.reduce((n, r) => n + Math.max(0, (r.values[b] * m.threshold) / 100 - capital(r)), 0),
          );
        return round((100 * rows.reduce((n, r) => n + capital(r), 0)) / total(b));
      }
      case 'received':
      case 'timely':
        if (!filings.length || filings.some((f) => f.disputed || !f.due)) return null;
        return round(
          (100 * filings.filter((f) => f.received && (m.op === 'received' || f.received <= f.due)).length) /
            filings.length,
        );
      case 'age':
        return actions.length ? Math.max(...actions.map(days)) : null;
      case 'reviews':
        return actions.length ? actions.filter((a) => a.kind === 'AML' && days(a) > 0).length : null;
      case 'overdue':
        return actions.length ? actions.filter((a) => days(a) > 0 && a.critical).length : null;
      default:
        return null;
    }
  }
  function ask(question, scope = 'Sector', period = last, previous) {
    let q = question.toLowerCase().trim().replace(/\s+/g, ' ');
    const tokens = new Set(q.match(/\b[a-z][a-z0-9_]*\b/g) || []);
    const explicit = metrics.filter((m) => tokens.has(m.id.toLowerCase()));
    const named = explicit[0] || metrics.find((m) => q.includes(m.name.toLowerCase()));
    const mentioned = entities.filter((x) =>
      (' ' + q.replace(/[?,.!]/g, ' ') + ' ').includes(' ' + x.toLowerCase() + ' '),
    );
    const requested = periods.filter((p) => q.includes(p.toLowerCase()));
    const short = (q.match(/\bq[1-4]\b(?!\s+\d{4})/g) || []).map((x) =>
      periods.filter((p) => p.toLowerCase().startsWith(x + ' ')),
    );
    for (const choices of short)
      if (choices.length === 1 && !requested.includes(choices[0])) requested.push(choices[0]);
    const ranking =
      /highest|lowest|worst|best|largest|smallest|most |least |rank|top |weakest|strongest/.test(q);
    const compare =
      /compare (the )?(banks|institutions|peers)|side.by.side|peer comparison|compare both|both banks|across (banks|institutions)/.test(
        q,
      );
    const global =
      ranking ||
      compare ||
      mentioned.length > 1 ||
      (!mentioned.length && /sector/.test(q)) ||
      /system.wide|all (banks|returns|institutions)|which (bank|institution)/.test(q);
    const entity = global ? 'Sector' : mentioned[0] || scope;
    const p = requested.at(-1) || period;
    const rows = select(model.rows, entity, p);
    const value = (k, e = entity, t = p, l = 0) => calculate(k, e, t, l);
    const metric = (k) => metrics.find((m) => m.id === k);
    const show = (k, e = entity, t = p, l = 0) => format(value(k, e, t, l), metric(k)?.unit);
    const reply = (text, key, view = 'Overview', status = 'answered') => ({
      text,
      key,
      entity,
      period: p,
      view,
      status,
      evidence: status === 'answered' ? rows.map((r) => r.evidence) : [],
    });
    const missing = (why) => reply('Missing data. ' + why, undefined, 'Catalogue', 'missing');
    if (!entities.includes(scope) && scope !== 'Sector')
      return reply('This comparison is outside the authorized scope.', undefined, 'Overview', 'restricted');
    if (
      /\b(by (island|country|region|geography|province|city)|geographic(?:al)?|nassau|grand bahama|freeport|new providence|abaco|eleuthera|andros|exuma|bimini|cat island|long island)\b/.test(
        q,
      )
    )
      return reply(
        'Geographic breakdown is unavailable for this scope.',
        undefined,
        'Overview',
        'unsupported',
      );
    if (short.some((list) => list.length !== 1))
      return missing('Specify a unique quarter and year from the available periods.');
    if ([...tokens].some((x) => /^k\d+$/.test(x) && !metrics.some((m) => m.id.toLowerCase() === x)))
      return missing('Unknown metric ID.');
    if (explicit.length > 1) {
      if (requested.length > 1 || mentioned.length > 1)
        return missing('Select one period and population for this comparison.');
      return reply(
        explicit.map((m) => m.id + ' ' + m.name + ' ' + show(m.id)).join(' · ') + ' · ' + entity + ' · ' + p,
        explicit[0].id,
      );
    }
    const pairs = entities.map((e) => [e, e.toLowerCase()]);
    if (
      (q.match(/\bbank [a-z]\b/g) || []).some((x) => !pairs.some((a) => x === a[1])) ||
      ((ranking || compare) && entities.length < 2)
    )
      return reply('This comparison is outside the authorized scope.', undefined, 'Overview', 'restricted');
    if ((q.match(/\bq[1-4] \d{4}\b/g) || []).some((x) => !periods.some((y) => x === y.toLowerCase())))
      return missing('No observations for that period.');
    if (!named && /liquidity coverage|\blcr\b/.test(q))
      return missing(
        'High-quality liquid assets and 30-day net cash outflows are required for LCR. Liquid assets as a share of assets is a different measure.',
      );
    if (!named && /provision|reserve coverage/.test(q))
      return missing(
        'Comparable loan loss provisions and non-performing loans are required for both periods.',
      );
    const actions = select(model.actions, entity, p);
    if (!named && /aml|money laundering|reviews? backlog/.test(q)) {
      const reviews = actions.filter((a) => a.kind === 'AML' && days(a) > 0);
      return actions.length
        ? reply(
            reviews.length +
              ' overdue AML reviews. ' +
              reviews.map((a) => a.entity + ' · ' + a.task + ' · ' + a.evidence).join(' / '),
            undefined,
            'AML',
          )
        : missing('No review register for ' + p);
    }
    if (!named && /supervis|action|remediat|restoration|follow.up|doing about/.test(q)) {
      return actions.length
        ? reply(
            actions
              .map(
                (a) =>
                  a.entity +
                  ' · ' +
                  a.id.replaceAll('_', '-') +
                  ' · ' +
                  a.task +
                  ' · ' +
                  a.owner +
                  ' · due ' +
                  a.due +
                  ' · ' +
                  days(a) +
                  ' days overdue · ' +
                  a.evidence,
              )
              .join('\n'),
            undefined,
            'Actions',
          )
        : missing('No action register for ' + p);
    }
    if (!named && /filing|returns?|submiss|on.time|punctual/.test(q)) {
      const files = select(model.filings, entity, p),
        rate = value('K094');
      if (rate == null)
        return missing('Timing requires expected filings, due dates and undisputed receipt records.');
      const count = files.filter((f) => f.received && f.received <= f.due).length;
      return reply(
        count +
          ' of ' +
          files.length +
          ' on time (' +
          format(rate) +
          '). ' +
          files.filter((f) => f.received).length +
          ' received. ' +
          files
            .filter((f) => !f.received || f.received > f.due)
            .map((f) => f.entity + ' ' + f.name + (!f.received ? ' missing' : ' late'))
            .join(', '),
        'K094',
        'Reporting',
      );
    }
    const bank = metric('K021')?.fields[0] === 'capital';
    // A peer comparison changes the entity scope. Keep the preceding measure
    // unless the user explicitly names another one.
    const follow =
      compare || mentioned.length > 1 || /what about|how about|and |same for|what if/.test(q.slice(0, 13));
    const key =
      named?.id ||
      (bank &&
        (/non.perform|npl|bad loan|problem loan/.test(q)
          ? 'K052'
          : /liquid/.test(q)
            ? 'K032'
            : /roa|return on assets|profitab|earnings/.test(q)
              ? 'K033'
              : /capital|adequacy|healthy|health|car\b/.test(q)
                ? 'K021'
                : null)) ||
      (follow && previous && metric(previous)?.fields.length ? previous : null) ||
      (follow && metrics[0].id);
    if (/^(open|go to|show me) /.test(q)) {
      const view = metrics
        .map((m) => m.view)
        .concat(['Overview', 'Evidence', 'Catalogue', 'Stress', 'Peers'])
        .find((v) => q.endsWith(v.toLowerCase()));
      if (view) return reply('Opening ' + view, undefined, view);
    }
    const m = metric(key);
    if (!m)
      return reply(
        'Unsupported question. Ask for a listed KPI, period comparison or ranking.',
        undefined,
        'Catalogue',
        'unsupported',
      );
    const view = m.view;
    if (bank && key === 'K021' && /loss|lose|reduction|fall by|drop by|stress|decline by|cut by/.test(q)) {
      const pct = q.match(/(\d+(?:\.\d+)?)\s*(%|percent)/);
      const loss = q.includes('fixed') ? 'fixed' : pct ? Number(pct[1]) : null;
      if (loss == null || loss > 100 || /-\d/.test(q))
        return reply('Specify a capital loss from 0% to 100%, or fixed loss.', key, 'Stress', 'unsupported');
      if (value(key, entity, p, loss) == null || value('K024', entity, p, loss) == null)
        return missing('Capital, loss and risk-weighted assets required.');
      return reply(
        p +
          ' · ' +
          entity +
          ' capital ' +
          show(key, entity, p, loss) +
          '. Shortfall ' +
          show('K024', entity, p, loss) +
          '. ' +
          (entity === 'Sector'
            ? entities
                .map((e) => e + ' ' + show(key, e, p, loss) + ' · gap ' + show('K024', e, p, loss))
                .join(', ')
            : ''),
        key,
        'Stress',
      );
    }
    if (bank && key === 'K021' && /additional|require|shortfall|gap|need|restore/.test(q)) {
      if (value('K024') == null)
        return missing('Eligible capital, risk-weighted assets and target required.');
      return reply(
        entity +
          ' needs ' +
          show('K024') +
          ' against the illustrative ' +
          metric('K024').threshold +
          '% target. ' +
          rows.map((r) => r.evidence).join(', '),
        key,
        'Capital',
      );
    }
    if (value(key) == null)
      return missing(
        m.name + ' requires ' + (m.fields.join(', ') || 'dated records') + ' for ' + entity + ' in ' + p,
      );
    if (ranking || compare || mentioned.length > 1) {
      const desc = !/lowest|smallest|least |weakest/.test(q);
      const order = entities.slice().sort((x, y) => (value(key, x) - value(key, y)) * (desc ? -1 : 1));
      const first = order[0];
      const trend =
        /trend|quarter|perform|history/.test(q) && ranking
          ? '\n' + periods.map((t) => t + ' ' + show(key, first, t)).join(' → ')
          : '';
      return reply(
        m.name +
          ' · ' +
          p +
          ' · ' +
          order.map((e) => e + ' ' + show(key, e)).join(', ') +
          ' · Sector ' +
          show(key) +
          trend,
        key,
        'Peers',
      );
    }
    const prior =
      requested.length > 1 ? requested[0] : periods[periods.indexOf(p) - (/year|yoy/.test(q) ? 4 : 1)];
    const change =
      /why|compar|deterior|change|versus| vs |movement|yoy|previous|prior/.test(q) || requested.length > 1;
    if (change && value(key, entity, prior) == null)
      return missing('A comparable prior observation is required.');
    const delta = change
      ? ' (' +
        round(value(key) - value(key, entity, prior)) +
        (m.unit === '%' ? ' percentage points' : ' ' + m.unit) +
        ')'
      : '';
    const detail =
      bank && key === 'K021' && change
        ? ' Eligible capital ' +
          format(
            select(model.rows, entity, prior).reduce((n, r) => n + r.values.capital, 0),
            'B$m',
          ) +
          ' → ' +
          format(
            rows.reduce((n, r) => n + r.values.capital, 0),
            'B$m',
          ) +
          '.'
        : '';
    return reply(
      entity +
        ' · ' +
        m.name +
        ' · ' +
        (change ? prior + ' ' + show(key, entity, prior) + ' → ' : '') +
        p +
        ' ' +
        show(key) +
        delta +
        detail +
        ' · ' +
        m.id,
      key,
      view,
    );
  }
  return { calculate, ask, format, select, days };
}
if (typeof module !== 'undefined') module.exports = solutionEngine;
