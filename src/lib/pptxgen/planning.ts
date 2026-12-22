import { SlideProblem } from './problem';
import { capabilities } from './features';
import { z } from 'zod/v4';
import type { Frame, Story } from './storyboard';
import { icons } from './icons';

const text = z
  .string()
  .trim()
  .min(1)
  .max(900)
  .refine(
    (s) => !/__preview=|https?:\/\/preview--|[\x00-\x08\x0b\x0c\x0e-\x1f]/i.test(s),
    'Unsafe presentation text',
  );
const id = text.max(100);
const icon = z.enum(Object.keys(icons) as [keyof typeof icons, ...(keyof typeof icons)[]]).optional();
const item = z.strictObject({
  label: text,
  slide: z.number().int().positive().max(100).optional(),
  detail: text.optional(),
  value: text.optional(),
  icon,
  progress: z.number().min(0).max(1).optional(),
});
const base = { title: text.optional(), id: id.optional(), refs: z.array(id).max(40).optional() };
const table = z.strictObject({
  ...base,
  kind: z.literal('table'),
  headers: z.array(text).min(1).max(12),
  rows: z
    .array(z.array(text.or(z.literal(''))).max(12))
    .min(1)
    .max(160),
  columnWidths: z.array(z.number().positive().max(1000)).max(12).optional(),
  highlight: z.number().int().nonnegative().optional(),
});
const chart = z.strictObject({
  ...base,
  kind: z.literal('chart'),
  chartType: z.enum(['bar', 'line', 'pie', 'doughnut', 'area']),
  categories: z.array(text).min(1).max(120),
  series: z
    .array(z.strictObject({ name: text, values: z.array(z.number()).max(120) }))
    .min(1)
    .max(6),
  showLegend: z.boolean().optional(),
  showValues: z.boolean().optional(),
  yAxisLabel: text.optional(),
});
const graph = z.strictObject({
  ...base,
  kind: z.literal('graph'),
  direction: z.enum(['right', 'down']).optional(),
  nodes: z
    .array(
      z.strictObject({
        id,
        label: text,
        detail: text.optional(),
        icon,
        role: z.enum(['decision', 'input', 'output', 'task', 'join', 'fork']).optional(),
      }),
    )
    .min(2)
    .max(24),
  edges: z
    .array(z.strictObject({ from: id, to: id, label: text.optional() }))
    .min(1)
    .max(36),
});
const block = z.discriminatedUnion('kind', [
  table,
  chart,
  graph,
  z.strictObject({
    ...base,
    kind: z.literal('layers'),
    rows: z
      .array(z.strictObject({ label: text, items: z.array(text).min(1).max(6) }))
      .min(2)
      .max(7),
  }),
  z.strictObject({
    ...base,
    kind: z.enum(['list', 'steps', 'metrics', 'screen', 'phone', 'equation']),
    items: z.array(item).min(1).max(12),
  }),
  z.strictObject({ ...base, kind: z.literal('statement'), text, detail: text.optional() }),
]);
export const exhibitSchema = z.strictObject({
  version: z.literal(1),
  id: id.optional(),
  section: text.optional(),
  question: text.optional(),
  role: z.enum(['cover', 'section', 'body', 'comparison', 'diagram', 'closing']).optional(),
  layout: z.enum(['auto', 'columns', 'stack', 'grid', 'left', 'top']).optional(),
  weights: z.array(z.number().positive().max(100)).min(2).max(4).optional(),
  required: z.array(text).max(50).optional(),
  callout: text.optional(),
  blocks: z.array(block).min(1).max(4),
});
export const evidenceSchema = z.strictObject({
  id,
  source: text,
  revision: id,
  entity: id,
  period: id,
  unit: id,
  scenario: id,
  status: z.enum(['observed', 'proposed', 'illustrative', 'calculated', 'unknown']),
  locator: text,
  value: z.number().optional(),
  display: text,
  operation: z.enum(['sum', 'difference', 'ratio']).optional(),
  inputs: z.array(id).max(16).optional(),
});
export type Evidence = z.infer<typeof evidenceSchema>;
export type Exhibit = z.infer<typeof exhibitSchema>;
export type Block = Exhibit['blocks'][number];
export type Graph = z.infer<typeof graph>;
export function toolSchema(schema: z.ZodType) {
  const json = z.toJSONSchema(schema, { target: 'draft-7' });
  delete json.$schema;
  return json;
}

export function prepare(s: Frame, index: number, story: Story) {
  if (s.exhibit && s.type !== 'exhibit') throw Error('Use type exhibit for a composition.');
  if (s.type === 'exhibit' && !capabilities.planning)
    throw Error('Editable exhibits are disabled. Use single-visual slides.');
  if (
    capabilities.regions &&
    s.type !== 'exhibit' &&
    s.layout &&
    s.layout !== 'full' &&
    (s.description || s.content)
  ) {
    const t = s.tableData,
      c = s.chartData;
    const primary: Block | undefined =
      s.type === 'table' && t
        ? { kind: 'table', headers: t.headers, rows: t.rows, columnWidths: t.columnWidths }
        : s.type === 'chart' && c
          ? {
              kind: 'chart',
              chartType: c.chartType,
              series: c.series,
              categories: c.categories,
              showLegend: c.showLegend,
              showValues: c.showValues,
              yAxisLabel: c.yAxisLabel,
            }
          : undefined;
    if (primary) {
      const blocks: Block[] = [
        primary,
        {
          kind: 'statement',
          text: s.description || s.content!,
          detail: s.description ? s.content : undefined,
        },
      ];
      s.exhibit = {
        version: 1,
        layout: s.layout === 'split-top' ? 'stack' : 'columns',
        weights: s.layout === 'split-right' ? [1, 2] : [2, 1],
        blocks: s.layout === 'split-right' ? blocks.reverse() : blocks,
      };
      s.type = 'exhibit';
      delete s.description;
      delete s.content;
      delete s.chartData;
      delete s.tableData;
    }
  }
  if (s.type !== 'exhibit') return;
  if (s.chartData || s.tableData || s.content || s.capture || s.agendaData || s.stats || s.iconGridData)
    throw Error('Move exhibit content into blocks.');
  // Providers sometimes serialize the v1 literal as text or omit it.
  // Keep unknown versions invalid and still parse every block strictly.
  const raw = s.exhibit as Record<string, unknown> | undefined;
  const e = (s.exhibit = exhibitSchema.parse(raw && (raw.version === '1' || raw.version === undefined)
    ? { ...raw, version: 1 } : raw));
  e.id ??= 'slide-' + (index + 1);
  const ids = new Set<string>();
  const citations = new Set<string>();
  for (const [j, b] of e.blocks.entries()) {
    b.id ??= 'region-' + (j + 1);
    const path = 'exhibit.blocks[' + j + ']';
    const invalid = (field: string, advice: string) =>
      new SlideProblem('INVALID_INPUT', index + 1, path + '.' + field, advice);
    if (ids.has(b.id)) throw invalid('id', 'Duplicate region ID. Use unique block IDs.');
    ids.add(b.id);
    for (const [refIndex, key] of (b.refs ?? []).entries()) {
      const ev = story.evidenceMap?.find((v) => v.id === key);
      if (!ev) throw invalid('refs[' + refIndex + ']', 'Missing evidence. Reference an existing evidenceMap ID.');
      const clean = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();
      const matches = (value: string) => {
        const v = clean(value),
          token = clean(ev.display);
        for (let i = v.indexOf(token); i !== -1; i = v.indexOf(token, i + 1)) {
          const end = i + token.length;
          if (/^\d/.test(token) && /\d/.test(v[i - 1] ?? '')) continue;
          if (/\d$/.test(token) && /\d/.test(v[end] ?? '')) continue;
          if (/^\d/.test(token) && /[.,-]$/.test(v.slice(0, i))) continue;
          if (/\d$/.test(token) && /^[.,]\d/.test(v.slice(end))) continue;
          return true;
        }
        return false;
      };
      const supplied =
        b.kind === 'table'
          ? [b.title, ...b.headers, ...b.rows.flat()]
          : b.kind === 'graph'
            ? [b.title, ...b.nodes.flatMap((n) => [n.label, n.detail]), ...b.edges.map((w) => w.label)]
            : b.kind === 'layers'
              ? [b.title, ...b.rows.flatMap((r) => [r.label, ...r.items])]
              : b.kind === 'chart'
                ? [b.title, ...b.categories, ...b.series.flatMap((s) => [s.name, ...s.values.map(String)])]
                : b.kind === 'statement'
                  ? [b.title, b.text, b.detail]
                  : [b.title, ...b.items.flatMap((it) => [it.label, it.detail, it.value])];
      if (!supplied.some((value) => value && matches(value)))
        throw invalid('refs[' + refIndex + ']', 'Missing visible evidence. Put the exact display string from evidenceMap[' +
          story.evidenceMap!.indexOf(ev) + '] in this block. Check every block on every slide.');
      citations.add(
        [
          ev.source,
          ev.revision,
          ev.locator,
          ev.entity,
          ev.period,
          ev.scenario,
          ev.status,
          ev.display,
          ev.unit,
        ].join(' · '),
      );
    }
    if (
      b.kind === 'table' &&
      (b.rows.some((r) => r.length !== b.headers.length) ||
        (b.columnWidths && b.columnWidths.length !== b.headers.length) ||
        (b.highlight !== undefined && b.highlight >= b.rows.length))
    )
      throw new SlideProblem('INVALID_INPUT', index + 1, 'exhibit.blocks[' + j + '].table',
        'Invalid table dimensions. Each row must have ' + b.headers.length +
        ' cells. Match the column width count and use a valid zero-based highlight index.');
    if (
      b.kind === 'chart' &&
      (b.series.some((r) => r.values.length !== b.categories.length) ||
        (['pie', 'doughnut'].includes(b.chartType) && (b.series.length !== 1 || b.categories.length > 6)))
    )
      throw new SlideProblem('INVALID_INPUT', index + 1, 'exhibit.blocks[' + j + '].chart.series',
        'Invalid chart series or category count. Supply ' + b.categories.length +
        ' numbers per series. For pie or doughnut charts use one series with at most six categories.');
    if (b.kind === 'graph') {
      const nodes = new Set(b.nodes.map((n) => n.id));
      if (nodes.size !== b.nodes.length) throw invalid('nodes', 'Use unique node IDs.');
      for (const [k, edge] of b.edges.entries()) {
        if (!nodes.has(edge.from) || !nodes.has(edge.to) || edge.from === edge.to)
          throw invalid('edges[' + k + ']', 'Link two distinct nodes by their exact IDs.');
      }
      for (const [k, node] of b.nodes.entries()) {
        const out = b.edges.filter((w) => w.from === node.id);
        if (!out.length && !b.edges.some((w) => w.to === node.id)) throw invalid('nodes[' + k + ']', 'Detached node. Connect it with an edge.');
        if (
          node.role === 'decision' &&
          (out.length < 2 ||
            out.some((w) => !w.label) ||
            new Set(out.map((w) => w.label)).size !== out.length)
        )
          throw invalid('nodes[' + k + ']', 'Give decisions at least two distinct labeled outcomes. This node has ' + out.length +
            ' outgoing edges. Supply the missing outcomes or use role task for a non-branching step. Do not invent branches.');
      }
    }
  }
  if (citations.size) s.speakerNotes = [s.speakerNotes, ...citations].filter(Boolean).join('\n');
}
export function validateInventory(story: Story) {
  const rows = z
    .array(evidenceSchema)
    .max(500)
    .parse(story.evidenceMap ?? []);
  // Validate the dependency graph, not the serialization order. Forward
  // references are valid only after their own calculations have been checked.
  const byId = new Map<string, number>();
  for (const [index, row] of rows.entries()) {
    if (byId.has(row.id)) throw new SlideProblem('INVALID_INPUT', undefined, 'evidenceMap[' + index + '].id', 'Duplicate evidence ID.');
    byId.set(row.id, index);
  }
  const visiting = new Set<number>(), checked = new Set<number>();
  function check(index: number): Evidence {
    const row = rows[index];
    const invalid = (advice: string) => new SlideProblem('INVALID_INPUT', undefined, 'evidenceMap[' + index + ']', advice);
    if (visiting.has(index)) throw invalid('Circular evidence calculation. Use independent inputs.');
    if (checked.has(index)) return row;
    visiting.add(index);
    // A formatted currency or percentage cannot contradict its numeric input.
    const normalized = row.display
      .trim()
      .replace(/^[A-Z]{0,3}[$£€¥]/, '')
      .replaceAll(',', '')
      .replace('−', '-');
    if (row.value != null && /^-?\d+(?:\.\d+)?%?$/.test(normalized)) {
      const numeric = Number(normalized.replace('%', ''));
      const displayPrecision = normalized.split('.')[1]?.replace('%', '').length ?? 0;
      const roundedRatio = row.status === 'calculated' && row.operation === 'ratio' && normalized.endsWith('%') &&
        Math.abs(numeric - row.value * 100) <= 0.5 * 10 ** -displayPrecision + 1e-10;
      if (!roundedRatio && numeric !== row.value && !(normalized.endsWith('%') && Math.abs(numeric / 100 - row.value) < 1e-8))
        throw invalid('Display disagrees with the numeric value. Check units and percentage scaling.');
    }
    if (row.status === 'calculated') {
      const inputs = (row.inputs ?? []).map((id, i) => {
        const dependency = byId.get(id);
        if (dependency === undefined) throw invalid('Missing evidence for inputs[' + i + ']. Reference an existing evidence ID.');
        return check(dependency);
      });
      if (
        !row.operation ||
        inputs.length < 2 ||
        (row.operation !== 'sum' && inputs.length !== 2) ||
        inputs.some(
          (v) =>
            v.value == null ||
            v.entity !== row.entity ||
            v.period !== row.period ||
            v.scenario !== row.scenario ||
            v.unit !== inputs[0]?.unit ||
            (row.operation !== 'ratio' && v.unit !== row.unit),
        )
      )
        throw invalid('Missing or incomparable evidence. Use numeric inputs with identical entity, period, scenario and units. Sum needs at least two inputs. Difference and ratio need exactly two. Only ratios may change the output unit.');
      const values = inputs.map((v) => v.value!);
      const result =
        row.operation === 'sum'
          ? values.reduce((a, b) => a + b)
          : row.operation === 'difference'
            ? values[0] - values[1]
            : values[0] / values[1];
      if (!Number.isFinite(result) || row.value == null || Math.abs(result - row.value) > 1e-8)
        throw invalid('Incorrect calculation. Check the operation and input order. Use a fraction for ratio.');
    }
    visiting.delete(index);
    checked.add(index);
    return row;
  }
  rows.forEach((_, index) => check(index));
  return rows;
}
