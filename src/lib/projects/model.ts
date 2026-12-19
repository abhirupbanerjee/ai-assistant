import { z } from 'zod';
import { SiteError } from '../site-hosting/policy';
const id = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,47}$/)
  .refine((x) => !(x in Object.prototype));
const label = z.string().trim().min(1).max(100);
const note = z.string().trim().min(1).max(1200);
const keys = z.array(id).max(40);
const num = z.number().finite().min(-1e12).max(1e12);
const unique = (values: string[]) => new Set(values.map((v) => v.toLowerCase())).size === values.length;
const metric = z.object({
  id,
  name: label,
  op: z.enum(['sum', 'ratio', 'max', 'mean', 'gap', 'timely', 'received', 'overdue', 'age', 'reviews']),
  fields: keys,
  unit: label,
  view: label,
  owner: label,
  decision: note,
  threshold: num.optional(),
  action: note,
});
const schema = z.object({
  name: label,
  objective: note,
  seed: z.number().int().positive().max(2147483647),
  audience: label,
  accent: z.string().regex(/^#[0-9a-f]{6}$/i),
  requirements: z.array(note).min(1).max(40),
  decisions: z.array(note).min(1).max(40),
  risks: z.array(note).max(40),
  roadmap: z.array(note).min(1).max(40),
  components: z
    .array(z.object({ id, name: label, boundary: label }))
    .min(2)
    .max(50),
  flows: z
    .array(z.object({ from: id, to: id, interface: label, state: z.enum(['current', 'target']) }))
    .min(1)
    .max(100),
  sources: z
    .array(
      z.object({
        id,
        origin: note,
        owner: label,
        frequency: label,
        classification: label,
        asOf: label,
        applicability: note,
        status: note,
      }),
    )
    .min(1)
    .max(80),
  datasets: z
    .array(z.object({ id, name: label, source: id, grain: label, keys, related: keys, refresh: label }))
    .min(1)
    .max(150),
  fields: z
    .array(z.object({ id, dataset: id, name: label, unit: label, mapping: label, validation: label }))
    .min(1)
    .max(1000),
  plannedMetrics: z
    .array(z.object({ id, name: label, owner: label }))
    .max(100)
    .optional(),
  batches: z
    .array(
      z.object({
        period: label,
        zone: label,
        observed: z.string().datetime({ offset: true }),
        cutoff: z.string().datetime({ offset: true }).optional(),
        complete: z.boolean(),
      }),
    )
    .max(40)
    .optional(),
  metrics: z.array(metric).min(1).max(400),
  entities: z.array(label).min(1).max(40),
  periods: z.array(label).min(1).max(40),
  rows: z
    .array(z.object({ entity: label, period: label, values: z.record(id, num), evidence: label }))
    .min(1)
    .max(1600),
  filings: z
    .array(
      z.object({
        entity: label,
        period: label,
        name: label,
        due: label,
        received: label.optional(),
        disputed: z.boolean().optional(),
      }),
    )
    .max(2000),
  actions: z
    .array(
      z.object({
        id,
        entity: label,
        period: label,
        kind: label,
        owner: label,
        task: note,
        due: label,
        asOf: label,
        evidence: label,
        critical: z.boolean(),
      }),
    )
    .max(1000),
  tests: z
    .array(z.object({ metric: id, entity: label, period: label, expected: num }))
    .min(1)
    .max(1000),
});
export type Solution = z.infer<typeof schema>;
export type Metric = Solution['metrics'][number];
export function orderedPeriods(periods: string[]) {
  const end = (p: string) => {
    const q = /^Q([1-4]) (\d{4})$/.exec(p);
    if (q) return Date.UTC(+q[2], +q[1] * 3, 0);
    if (/^\d{4}(-\d\d(-\d\d)?)?$/.test(p)) {
      const [year, month, day] = p.split('-').map(Number);
      const date = Date.UTC(year, (month ?? 12) - (day ? 1 : 0), day ?? 0);
      if (new Date(date).toISOString().startsWith(p)) return date;
    }
    throw new SiteError('Use dated quarters (Q3 2026), ISO dates, months or years.');
  };
  const ordered = periods.map((p) => ({ p, end: end(p) })).sort((a, b) => a.end - b.end);
  if (!unique(ordered.map((x) => String(x.end)))) throw new SiteError('Duplicate period end.');
  return ordered.map((x) => x.p);
}
export function validateSolution(raw: unknown): Solution {
  const result = schema.safeParse(raw);
  if (!result.success) throw new SiteError('Invalid design at ' + result.error.issues[0].path.join('.'));
  const s = result.data;
  s.periods = orderedPeriods(s.periods);
  const check = (ok: unknown, what: string) => {
    if (!ok) throw new SiteError('Check ' + what);
  };
  for (const items of [s.components, s.sources, s.datasets, s.fields, s.metrics, s.actions])
    check(unique(items.map((x) => x.id)), 'duplicate identities');
  check(
    unique(s.entities) && unique(s.periods) && !s.entities.some((x) => x.toLowerCase() === 'sector'),
    'entities and periods',
  );
  check(unique([...s.metrics, ...(s.plannedMetrics ?? [])].map((m) => m.id)), 'duplicate metric ID');
  if (s.batches) {
    check(
      s.batches.length === s.periods.length && unique(s.batches.map((b) => b.period)),
      'one observation batch per period',
    );
    for (const batch of s.batches) {
      check(
        s.periods.includes(batch.period) && batch.complete && Date.parse(batch.observed) <= Date.now(),
        'batch period, completeness and observation time',
      );
      check(
        !batch.cutoff || Date.parse(batch.cutoff) <= Date.parse(batch.observed),
        'cutoff after observation',
      );
      try {
        new Intl.DateTimeFormat('en', { timeZone: batch.zone });
      } catch {
        check(false, 'batch time zone');
      }
      check(
        s.rows.filter((r) => r.period === batch.period).length === s.entities.length,
        'complete sector population',
      );
    }
  }
  for (const f of s.flows)
    check(
      [f.from, f.to].every((x) => s.components.some((c) => c.id === x)),
      'component reference',
    );
  const fields = new Map(s.fields.map((f) => [f.id, f]));
  for (const d of s.datasets)
    check(
      s.sources.some((x) => x.id === d.source) &&
        d.related.every((k) => s.datasets.some((x) => x.id === k)) &&
        d.keys.length &&
        d.keys.every((k) => ['entity', 'period'].includes(k) || fields.get(k)?.dataset === d.id),
      'relationships for ' + d.id,
    );
  for (const f of s.fields)
    check(
      s.datasets.some((d) => d.id === f.dataset),
      'dataset for ' + f.id,
    );
  for (const m of s.metrics) {
    const [a, b] = m.fields.map((f) => fields.get(f));
    const pair = ['ratio', 'gap'].includes(m.op),
      single = ['sum', 'mean', 'max'].includes(m.op);
    check(
      m.fields.every((f) => fields.has(f)) && m.fields.length === (pair ? 2 : single ? 1 : 0),
      'inputs for ' + m.id,
    );
    if (pair) check(a?.unit === b?.unit && a?.unit !== undefined && a !== b, 'input units for ' + m.id);
    if (m.op === 'gap')
      check(m.threshold != null && m.threshold >= 0 && m.threshold <= 100, 'threshold for ' + m.id);
    check(
      m.unit ===
        (['ratio', 'timely', 'received'].includes(m.op)
          ? '%'
          : m.op === 'age'
            ? 'days'
            : (a?.unit ?? 'count')),
      'output units for ' + m.id,
    );
  }
  const validDate = (v: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString().startsWith(v);
  for (const r of [...s.rows, ...s.actions, ...s.filings])
    check(s.entities.includes(r.entity) && s.periods.includes(r.period), 'entity and period keys');
  for (const f of s.filings)
    check(validDate(f.due) && (!f.received || validDate(f.received)), 'filing dates');
  for (const a of s.actions) check(validDate(a.due) && validDate(a.asOf), 'action dates');
  check(unique(s.filings.map((f) => JSON.stringify([f.period, f.entity, f.name]))), 'duplicate filings');
  check(unique(s.rows.map((r) => JSON.stringify([r.period, r.entity]))), 'duplicate observations');
  for (const row of s.rows)
    check(
      Object.keys(row.values).every((k) => fields.has(k)),
      'observation fields',
    );
  for (const r of s.rows) {
    const { expected, timely, received } = r.values;
    if (['expected', 'timely', 'received'].every((k) => k in r.values))
      check(
        [expected, timely, received].every((n) => Number.isSafeInteger(n) && Number(n) >= 0) &&
          Number(timely) <= Number(received) &&
          Number(received) <= Number(expected),
        'timely, received and expected counts',
      );
  }
  for (const t of s.tests)
    check(
      s.metrics.some((m) => m.id === t.metric) &&
        [...s.entities, 'Sector'].includes(t.entity) &&
        s.periods.includes(t.period),
      'scenario references',
    );
  return s;
}

export function formula(m: Metric) {
  const [a, b] = m.fields;
  if (m.op === 'ratio') return '100 × Σ ' + a + ' / Σ ' + b;
  if (m.op === 'gap') return 'Σ max(0, ' + m.threshold + '% × ' + b + ' − ' + a + ')';
  return m.op + '(' + m.fields.join(', ') + ')';
}
export function impact(before: Solution | undefined, after: Solution) {
  // Field definitions alone miss corrections made to the underlying observations.
  const different = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  const scopeChanged =
    !before ||
    different(before.entities, after.entities) ||
    different(before.periods, after.periods) ||
    different(before.batches, after.batches);
  const filingsChanged = different(before?.filings, after.filings);
  const actionsChanged = different(before?.actions, after.actions);
  const fields = new Set<string>();
  const entries = (s: Solution) =>
    new Map(s.rows.map((r) => [JSON.stringify([r.entity, r.period]), r] as const));
  if (before) {
    const old = entries(before),
      current = entries(after);
    for (const key of new Set([...old.keys(), ...current.keys()])) {
      const a = old.get(key),
        b = current.get(key);
      for (const f of new Set([...Object.keys(a?.values ?? {}), ...Object.keys(b?.values ?? {})])) {
        if (a?.values[f] !== b?.values[f] || a?.evidence !== b?.evidence) fields.add(f);
      }
    }
  }
  const lineage = (s: Solution, id: string) => {
    const field = s.fields.find((f) => f.id === id);
    const dataset = s.datasets.find((d) => d.id === field?.dataset);
    return [field, dataset, s.sources.find((origin) => origin.id === dataset?.source)];
  };
  const changed = after.metrics.filter(
    (m) =>
      scopeChanged ||
      (filingsChanged && ['received', 'timely'].includes(m.op)) ||
      (actionsChanged && ['age', 'reviews', 'overdue'].includes(m.op)) ||
      (fields.has('fixedLoss') && ['ratio', 'gap'].includes(m.op)) ||
      m.fields.some((f) => fields.has(f)) ||
      JSON.stringify(m) !== JSON.stringify(before?.metrics.find((x) => x.id === m.id)) ||
      m.fields.some((f) => !before || different(lineage(after, f), lineage(before, f))),
  );
  const removed = before?.metrics.filter((m) => !after.metrics.some((x) => x.id === m.id)) ?? [];
  const ids = new Set([...changed, ...removed].map((m) => m.id));
  const tested = new Set([...after.tests, ...(before?.tests ?? [])].map((t) => t.metric));
  return {
    metrics: [...ids],
    views: [
      ...new Set([...changed, ...(before?.metrics ?? []).filter((m) => ids.has(m.id))].map((m) => m.view)),
    ],
    tests: [...tested].filter(
      (id) =>
        ids.has(id) ||
        different(
          before?.tests.filter((t) => t.metric === id),
          after.tests.filter((t) => t.metric === id),
        ),
    ),
  };
}
