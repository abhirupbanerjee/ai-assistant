import { z } from 'zod/v4';
import type { Story, Frame } from './storyboard';
import { SlideProblem } from './problem';
import { validateInventory } from './planning';

// A small expression graph, never executable model output. IDs are scoped to
// the deck. Chart links target native points, not serialized XML or JSON paths.
const id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/);
export const figureSchema = z.strictObject({
  id,
  unit: z.string().trim().min(1).max(40),
  value: z.number().finite().optional(),
  evidenceId: z.string().min(1).max(100).optional(),
  operation: z.enum(['sum', 'difference', 'product', 'ratio', 'percentOf']).optional(),
  inputs: z.array(id).min(2).max(100).optional(),
  decimals: z.number().int().min(0).max(8).optional(),
  scenario: z.string().min(1).max(100).optional(),
  period: z.string().min(1).max(100).optional(),
});
export type Figure = z.infer<typeof figureSchema>;
const position = z.number().int().min(0).max(1000);
export const chartLinkSchema = z.strictObject({
  id,
  block: position.optional(),
  series: position,
  point: position,
});
export type ChartLink = z.infer<typeof chartLinkSchema>;
function invalid(field: string, advice: string, slide?: number): never {
  throw new SlideProblem('INVALID_INPUT', slide, field, advice);
}

// Compare only unambiguous spellings. No currency conversion, time scaling,
// exchange of tickets for seats, or inference from an ID is permitted.
function unitKey(unit: string) {
  if (/^(?:percent|percentage|%)$/i.test(unit)) return '%';
  if (/^(?:mins?|minutes?)$/i.test(unit)) return 'minute';
  if (
    /^(?:seat|ticket|person|show|offer|item|unit|day|hour|second|guest|attendee|resale|count)s?$/i.test(unit)
  )
    return unit.toLowerCase().replace(/s$/, '');
  return unit;
}
function precisionFor(row: Figure, amount: number) {
  if (row.decimals !== undefined) return row.decimals;
  if (!row.operation) return undefined;
  if (
    Number.isInteger(amount) &&
    /^(?:seat|ticket|person|people|show|offer|item|unit|day|hour|minute|second|guest|attendee|resale|count|%)$/.test(
      unitKey(row.unit),
    )
  )
    return 0;
  return 2;
}

export function resolveFigures(story: Story, repairs?: string[], corrected?: string[]): Story {
  const parsed = z
    .array(figureSchema)
    .max(500)
    .safeParse(story.figures ?? []);
  if (!parsed.success) invalid('figures', 'Check IDs, units, precision and operations.');
  const rows = parsed.data;
  const evidence = rows.some((f) => f.evidenceId) ? validateInventory(story) : [];
  const ids = new Map<string, number>();
  const values = new Map<string, { amount: number; display: string }>();
  const visiting = new Set<string>();
  rows.forEach((f, i) => {
    if (ids.has(f.id)) invalid('figures[' + i + '].id', 'Duplicate figure ID.');
    ids.set(f.id, i);
  });
  function evaluate(key: string): { amount: number; display: string } {
    const cached = values.get(key);
    if (cached) return cached;
    const i = ids.get(key);
    if (i === undefined) invalid('figures.inputs', 'Unknown figure reference.');
    const row = rows[i],
      field = 'figures[' + i + ']';
    if (visiting.has(key)) invalid(field, 'Remove circular calculations.');
    visiting.add(key);
    let amount = row.value;
    if (row.evidenceId) {
      const ev = evidence.find((e) => e.id === row.evidenceId);
      // A direct evidence binding can inherit an omitted qualifier. Never
      // override an explicit conflict or change the inputs of a calculation.
      if (repairs && ev && !row.operation && (row.period == null && ev.period != null ||
          row.scenario == null && ev.scenario != null)) {
        row.period ??= ev.period;
        row.scenario ??= ev.scenario;
        repairs.push(field + ' · Restored missing qualifiers from linked evidence.');
      }
      if (
        !ev ||
        ev.status === 'unknown' ||
        ev.value === undefined ||
        row.unit !== ev.unit ||
        row.period !== ev.period ||
        row.scenario !== ev.scenario ||
        (amount != null && amount !== ev.value)
      )
        invalid(field, 'Use the matching evidence value, period, scenario and unit.');
      amount = ev.value;
    }
    if (row.operation) {
      if (!row.inputs || row.evidenceId || (row.operation !== 'sum' && row.inputs.length !== 2))
        invalid(
          field,
          'Use two inputs for a calculation or at least two for a sum. Bind evidence to its inputs.',
        );
      const args = row.inputs.map(evaluate);
      const sources = row.inputs.map((k) => rows[ids.get(k)!]);
      if (sources.some((f) => f.scenario !== row.scenario || f.period !== row.period))
        invalid(field, 'Do not mix periods or scenarios.');
      const [a, b] = args.map((v) => v.amount);
      const unit = (v: Figure) => (repairs ? unitKey(v.unit) : v.unit);
      const [x, y] = sources.map(unit);
      const output = unit(row);
      const mismatch = () =>
        invalid(
          field,
          'Incompatible units for ' +
            row.operation +
            '. Sum and difference require matching units. Ratio needs like inputs and % or ratio output. For percentOf supply [amount, percentage] and the amount unit.',
        );
      switch (row.operation) {
        case 'sum':
        case 'difference':
          if (sources.some((v) => unit(v) !== output)) mismatch();
          amount = row.operation === 'sum' ? args.reduce((n, v) => n + v.amount, 0) : a - b;
          break;
        case 'ratio':
          if (x !== y || !['%', 'ratio'].includes(output)) mismatch();
          amount = (a / b) * (output === '%' ? 100 : 1);
          break;
        case 'percentOf':
          if (repairs && x === '%' && y !== '%' && y === output) {
            row.inputs.reverse();
            repairs.push(field + ' · Put the percentage after its base amount.');
          } else if (x !== output || y !== '%') mismatch();
          amount = (a * b) / 100;
          break;
        case 'product':
          if ([x, y].includes('%') || (x !== output && y !== output && output !== x + '*' + y)) mismatch();
          amount = a * b;
          break;
      }
    } else if (row.inputs) invalid(field, 'Specify an operation for inputs.');
    if (amount === undefined || !Number.isFinite(amount) || Math.abs(amount) > Number.MAX_SAFE_INTEGER)
      invalid(field, 'Use finite inputs and nonzero divisors.');
    const digits = precisionFor(row, amount);
    const display =
      digits === undefined
        ? String(amount)
        : amount.toLocaleString('en-US', {
            useGrouping: false,
            minimumFractionDigits: digits,
            maximumFractionDigits: digits,
          });
    const result = { amount: Number(display), display };
    if (!row.operation && result.amount !== amount)
      invalid(field, 'Precision would change a supplied input.');
    if (row.operation && row.value !== undefined && row.value !== result.amount)
      corrected?.push(
        'Recalculated ' + row.id + ' from ' + row.value + ' to ' + display + ' ' + row.unit + '.',
      );
    visiting.delete(key);
    values.set(key, result);
    return result;
  }
  rows.forEach((row) => evaluate(row.id));

  function resolveSlide(source: Frame, i: number) {
    const { capture, ...raw } = source;
    const read = (name: string) => {
      if (!values.has(name)) invalid('figures', 'Unknown figure reference on slide.', i + 1);

      return values.get(name)!;
    };
    // Only interpolate visible copy and speaker notes, never IDs, references,
    // image prompts, URLs, or source metadata.
    const slide = structuredClone(raw) as Frame;
    function interpolate(key: string, value: string) {
      if (typeof value !== 'string' || !value.includes('{{fact:')) return value;
      if (
        !/^(title|text|label|content|detail|description|desc|speakerNotes|takeaway|value|callout|section|rows|headers|categories|caption|leftContent|rightContent|trendValue|items|strengths|weaknesses|opportunities|threats|yAxisLabel)$/.test(
          key,
        )
      )
        invalid('figures', 'Use references in presentation text or table cells only.', i + 1);
      const filled = value.replace(/\{\{fact:([A-Za-z][\w-]{0,47})\}\}/g, (_, name) => read(name).display);
      if (filled.includes('{{fact:') || filled.length > 50000)
        invalid('figures', 'Malformed or oversized figure reference.', i + 1);
      return filled;
    }
    function walk(obj: object, parent = '', depth = 0) {
      if (depth > 20) invalid('figures', 'Nested slide data exceeds the limit.', i + 1);
      for (const [key, value] of Object.entries(obj)) {
        const field = Array.isArray(obj) ? parent : key;
        if (typeof value === 'string' && value.includes('{{fact:')) {
          if (['refs', 'required', 'inputs'].includes(field))
            invalid('figures', 'Keep references in visible copy only.', i + 1);
          (obj as Record<string, unknown>)[key] = interpolate(field, value);
        } else if (value && typeof value === 'object') walk(value, field, depth + 1);
      }
    }
    walk(slide);
    const targets = new Set<string>();
    const links = z
      .array(chartLinkSchema)
      .max(500)
      .safeParse(slide.chartLinks ?? []);
    if (!links.success) invalid('chartLinks', 'Use a figure ID and zero-based chart indices.', i + 1);
    // Resolve a missing exhibit block only when exactly one native chart
    // exists. Never guess a series, move a point or overwrite a second link.
    const blocks =
      slide.type === 'exhibit' && Array.isArray(slide.exhibit?.blocks) ? slide.exhibit.blocks : [];
    const charts = blocks.flatMap((b, n) => (b?.kind === 'chart' ? [n] : []));
    const normalized: ChartLink[] = [];
    for (const [n, link] of links.data.entries()) {
      const field = 'chartLinks[' + n + ']';
      if (repairs && link.block === undefined && charts.length === 1) {
        link.block = charts[0];
        repairs.push('Slide ' + (i + 1) + ' · Bound the link to the sole chart block.');
      } else if (repairs && slide.type === 'chart' && link.block === 0 && slide.chartData && !slide.exhibit) {
        delete link.block;
        repairs.push('Slide ' + (i + 1) + ' · Removed an unnecessary standalone chart block index.');
      }
      const block = link.block === undefined ? undefined : blocks[link.block];
      const chart =
        link.block === undefined && slide.type === 'chart'
          ? slide.chartData
          : block?.kind === 'chart'
            ? block
            : undefined;
      if (!chart || !Array.isArray(chart.series))
        invalid(
          field + '.block',
          charts.length
            ? 'Set block to a zero-based chart block index. Available: ' + charts.join(', ') + '.'
            : 'Link only native charts. Omit block for standalone charts.',
          i + 1,
        );
      const data = chart.series[link.series]?.values;
      if (!Array.isArray(data))
        invalid(
          field + '.series',
          'Use a zero-based series index. Series count: ' + chart.series.length + '.',
          i + 1,
        );
      if (link.point >= data.length)
        invalid(field + '.point', 'Use a zero-based point index. Point count: ' + data.length + '.', i + 1);
      const key = [link.block, link.series, link.point].join('/');
      if (targets.has(key)) {
        if (
          repairs &&
          normalized.some(
            (v) =>
              v.block === link.block &&
              v.series === link.series &&
              v.point === link.point &&
              v.id === link.id,
          )
        ) {
          repairs.push('Slide ' + (i + 1) + ' · Removed an identical duplicate chart link.');
          continue;
        }
        invalid(field, 'Two figures target the same chart point. Use one link per point.', i + 1);
      }
      targets.add(key);
      const updated = read(link.id).amount;
      const before = data[link.point];
      if (typeof before === 'number' && before !== updated)
        corrected?.push(
          'Slide ' +
            (i + 1) +
            ' · chart value for ' +
            link.id +
            ' changed from ' +
            before +
            ' to ' +
            updated +
            '.',
        );
      data[link.point] = updated;
      normalized.push(link);
    }
    if (slide.chartLinks) slide.chartLinks = normalized;
    if (capture) slide.capture = capture;
    return slide;
  }
  // Report every bad slide in the one correction turn, not just the first.
  const errors: SlideProblem[] = [];
  const slides = story.slides.map((source, i) => {
    try {
      return resolveSlide(source, i);
    } catch (e) {
      if (!(e instanceof SlideProblem) || !e.slide) throw e;
      errors.push(e);
      return source;
    }
  });
  if (errors.length === 1) throw errors[0];
  if (errors.length)
    throw new SlideProblem(
      'INVALID_INPUT',
      errors[0].slide,
      errors[0].field,
      [errors[0].advice, ...errors.slice(1, 8).map((e) => e.message)].join(' '),
      'plan',
      errors.map((e) => e.slide!),
    );
  return {
    ...story,
    slides,
    figures: rows.length ? rows.map((f) => ({ ...f, value: values.get(f.id)!.amount })) : undefined,
  };
}
