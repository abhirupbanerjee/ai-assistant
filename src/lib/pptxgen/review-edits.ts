import { z } from 'zod';
import { claimSchema, claimValue } from './decision';
import type { Story, Frame } from './storyboard';

const index = z.number().int().nonnegative();
const slide = index.positive();
const edit = z.discriminatedUnion('op', [
  z
    .object({
      slide,
      op: z.literal('layout'),
      layout: z.enum(['columns', 'stack', 'grid', 'left', 'top', 'auto']),
    })
    .strict(),
  z
    .object({
      slide,
      op: z.literal('typography'),
      align: z.enum(['left', 'center']),
      size: z.enum(['compact', 'standard', 'large']),
    })
    .strict(),
  z
    .object({
      slide,
      op: z.literal('alignColumn'),
      block: index.optional(),
      column: index,
      align: z.enum(['left', 'right', 'center']),
    })
    .strict(),
  z.object({ slide, op: z.literal('labels'), block: index.optional() }).strict(),
  z.object({ slide, op: z.literal('legend'), block: index.optional() }).strict(),
  z
    .object({ slide, op: z.literal('direction'), block: index, direction: z.enum(['right', 'down']) })
    .strict(),
  z
    .object({
      slide,
      op: z.literal('columns'),
      block: index.optional(),
      widths: z.array(z.number().min(0.1).max(100)).max(16),
    })
    .strict(),
  z.object({ slide, op: z.literal('heading'), title: z.string().trim().min(1).max(250) }).strict(),
  z.object({ slide, op: z.literal('recalculate'), claim: index, stat: index }).strict(),
]);
export const reviewResponse = z
  .object({
    checkedPages: z.array(slide).min(1).max(50),
    issues: z
      .array(
        z
          .object({
            page: slide,
            kind: z.enum(['format', 'consistency', 'accuracy']),
            message: z.string().trim().min(1).max(1000).transform(s => s.slice(0, 400)),
          })
          .strict(),
      )
      .max(20),
    edits: z.array(edit).max(20),
  })
  .strict();
export type Assessment = z.infer<typeof reviewResponse>;

function requireEdit(test: unknown): asserts test {
  if (!test) throw Error('Unsupported or ambiguous slide repair');
}

// Never accept a model-supplied number. Only correct a value bound to a
// unique, calculated stat. Other narrative or chart dependencies require review.
function recalculate(frame: Frame, claimIndex: number, statIndex: number) {
  const c = claimSchema.parse(frame.claims?.[claimIndex]);
  const stat = frame.stats?.[statIndex];
  const computed = claimValue(c);
  requireEdit(
    frame.type === 'stats' &&
      stat &&
      c.status === 'calculated' &&
      c.value !== undefined &&
      c.decimals !== undefined &&
      computed !== undefined &&
      Number.isFinite(computed) &&
      Math.abs(computed - c.value) > 0.5 * 10 ** -c.decimals + 1e-10 &&
      frame.claims?.filter((v) => v.label === c.label).length === 1 &&
      frame.stats?.filter((v) => v.label === c.label).length === 1 &&
      stat.label === c.label,
  );
  const match = /^([$£€]?)(-?\d+(?:\.\d+)?)(%?)$/.exec(stat.value);
  requireEdit(
    match &&
      Number(match[2]) === c.value &&
      !(match[1] && match[3]) &&
      (!match[1] || match[1] === c.unit) &&
      !!match[3] === /%|percent/i.test(c.unit),
  );
  const display = computed.toLocaleString('en-US', {
    minimumFractionDigits: c.decimals,
    maximumFractionDigits: c.decimals,
    useGrouping: false,
  });
  requireEdit(!/e/i.test(display));
  frame.claims![claimIndex] = { ...c, value: Number(display) };
  stat.value = match[1] + display + match[3];
  return Number(match[2]);
}

// The response contains no arbitrary JSON paths, replacement slides, tools,
// sources or instructions to execute. Apply the batch atomically to a copy.
export function applyReviewEdits(story: Story, edits: Assessment['edits']) {
  requireEdit(edits.length > 0 && edits.length <= 20);
  const slides = story.slides.slice();
  const replacedValues = new Set<number>();
  const changed = new Set<string>();
  const repairs: string[] = [];
  for (const e of edits) {
    const i = e.slide - 1;
    requireEdit(slides[i]);
    const key = [
      i,
      e.op,
      'column' in e ? e.column : undefined,
      'block' in e ? e.block : undefined,
      'claim' in e ? e.claim : undefined,
    ].join('/');
    requireEdit(!changed.has(key));
    changed.add(key);
    if (slides[i] === story.slides[i]) {
      const { capture, ...data } = slides[i];
      slides[i] = { ...structuredClone(data), capture };
    }
    const s = slides[i];
    const block = 'block' in e && e.block !== undefined ? s.exhibit?.blocks[e.block] : undefined;
    switch (e.op) {
      case 'layout': {
        const ex = s.exhibit;
        requireEdit(
          ex &&
            ex.blocks.length > 1 &&
            (e.layout !== 'grid' || ex.blocks.length === 4) &&
            (!['left', 'top'].includes(e.layout) || ex.blocks.length >= 3),
        );
        ex.layout = e.layout;
        delete ex.weights;
        break;
      }
      case 'typography': {
        requireEdit(s.type !== 'image');
        s.reviewStyle = { ...s.reviewStyle, heading: { align: e.align, size: e.size } };
        break;
      }
      case 'alignColumn': {
        const table = e.block === undefined ? s.tableData : block?.kind === 'table' ? block : undefined;
        requireEdit(table && e.column < table.headers.length);
        const k = (e.block ?? -1) * 16 + e.column;
        s.reviewStyle = { ...s.reviewStyle, table: { ...s.reviewStyle?.table, [k]: e.align } };
        break;
      }
      case 'labels': {
        const chart = e.block === undefined ? s.chartData : block?.kind === 'chart' ? block : undefined;
        requireEdit(chart && chart.categories.length * chart.series.length <= 24);
        chart.showValues = true;
        break;
      }
      case 'legend': {
        const chart = e.block === undefined ? s.chartData : block?.kind === 'chart' ? block : undefined;
        requireEdit(chart);
        chart.showLegend = true;
        break;
      }
      case 'columns': {
        const table = e.block === undefined ? s.tableData : block?.kind === 'table' ? block : undefined;
        requireEdit(table && table.headers.length === e.widths.length);
        table.columnWidths = e.widths;
        break;
      }
      case 'direction':
        requireEdit(block?.kind === 'graph');
        block.direction = e.direction;
        break;
      case 'heading': {
        const normalize = (v: string) => v.replace(/\s+/g, ' ').trim().toLowerCase();
        requireEdit(normalize(s.title) === normalize(e.title) && !/[\x00-\x1f]/.test(e.title));
        s.title = e.title;
        break;
      }
      case 'recalculate':
        replacedValues.add(recalculate(s, e.claim, e.stat));
        break;
    }
    repairs.push('Slide ' + e.slide + ' · ' + e.op);
  }
  const authored = (frames: Frame[]) => JSON.stringify(frames.map(({ capture, ...data }) => data));
  const after = authored(slides);
  requireEdit(authored(story.slides) !== after);
  if (replacedValues.size) {
    // A matching amount elsewhere may be a linked value in a chart,
    // narrative, note or source. Leave ambiguous dependencies for review.
    const amounts =
      (after + JSON.stringify(story.decisionData ?? {}))
        .replace(/(?<=\d),(?=\d{3}\b)/g, '')
        .match(/-?\d+(?:\.\d+)?/g) ?? [];
    requireEdit(!amounts.some((value) => replacedValues.has(Number(value))));
  }
  return { story: { ...story, slides }, repairs };
}
