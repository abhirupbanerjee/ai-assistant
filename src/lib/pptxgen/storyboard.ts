import { chooseIcons, reviewDecision, type Decision } from './decision';
import { fit, fontFor, lines, headerExtra } from './measure';
export { fit, fontFor, lines } from './measure';
import { diagramPages, type Diagram } from './diagram';
import type { PresentationBrief, SlideDefinition } from '@/types/pptx-gen';

export type Frame = SlideDefinition & {
  // Only the trusted project path can attach verified captures. Never deserialize binary data from a tool call.
  capture?: Buffer;
  hero?: { value: string; label: string };
  diagram?: Diagram;
  rowHeights?: number[];
  sourceIndex?: number;
};
export interface Story {
  decisionData?: Decision;
  title: string;
  slides: Frame[];
  brief?: PresentationBrief;
  organizationName?: string;
  accentColor?: string;
  theme?: string;
  font?: string;
  maxSlides?: number;
  footer?: string;
  logo?: Buffer;
}
function splitBody(text: string, font: string, capacity: number) {
  const wrapped = lines(text, font, 15, 8.38);
  if (!wrapped) throw Error('Break long words or move URLs to the notes.');
  const result: string[] = [];
  for (let i = 0; i < wrapped.length; i += capacity) result.push(wrapped.slice(i, i + capacity).join('\n'));
  return result;
}
export function widths(slide: Frame) {
  const t = slide.tableData!;
  const valid =
    t.columnWidths?.length === t.headers.length && t.columnWidths.every((n) => Number.isFinite(n) && n > 0);
  const weights = valid ? t.columnWidths! : t.headers.map(() => 1);
  const sum = weights.reduce((a, b) => a + b, 0);
  return weights.map((n) => (9 * n) / sum);
}

function tables(slide: Frame, font: string, compact: boolean) {
  const table = slide.tableData!;
  if (!table.headers.length || !table.rows.length || table.rows.length > 2000 || table.headers.length > 16)
    throw Error('Provide a complete, readable table with 1–16 columns.');
  const col = widths(slide);
  const height = (row: string[], header = false) => {
    if (row.length !== col.length) throw Error('Table cells do not match the header count.');
    return Math.max(
      ...row.map((cell, i) => {
        const chunks = lines(String(cell), font, header ? 12 : 11, col[i] - 0.18, header || i === 0);
        if (!chunks) throw Error('Widen column ' + (i + 1) + ' or shorten its longest word.');
        return Math.max(0.4, chunks.length * 0.22 + 0.17);
      }),
    );
  };
  const head = height(table.headers, true);
  const budget = (slide.description ? 2.84 : 3.39) - headerExtra(slide.title, font) - (compact ? 0.32 : 0);
  const pages: Frame[] = [];
  let rows: string[][] = [],
    heights = [head],
    used = head;
  function flush() {
    pages.push({
      ...slide,
      tableData: { ...table, rows },
      rowHeights: heights.map((h) => h + Math.min(0.22, Math.max(0, (budget - used) / heights.length))),
    });
    heights = [head];
    rows = [];
    used = head;
  }
  for (const row of table.rows) {
    const h = height(row);
    if (head + h > budget)
      throw Error('One table row needs a wider layout. Split the row or reduce the number of columns.');
    if (used + h > budget) flush();
    rows.push(row.map(String));
    heights.push(h);
    used += h;
  }
  if (rows.length) flush();
  return pages;
}

function paginate(s: Frame, font: string, compact: boolean): Frame[] {
  if (s.type === 'comparison-matrix' && s.comparisonMatrixData) {
    const m = s.comparisonMatrixData;
    return tables(
      {
        ...s,
        type: 'table',
        tableData: {
          headers: m.headers,
          rows: m.rows.map((r) =>
            m.headers.map((h, i) =>
              i === 0 ? r.criteria : (r[h] ?? '') + (m.showWinner && r.winner === h ? ' (preferred)' : ''),
            ),
          ),
        },
      },
      font,
      compact,
    );
  }
  if (s.type === 'table' && s.tableData) return tables(s, font, compact);
  if (s.type === 'chart' && s.chartData) {
    const { series, categories, chartType } = s.chartData;
    if (
      !categories.length ||
      !series.length ||
      series.some((a) => a.values.length !== categories.length || !a.values.every(Number.isFinite))
    )
      throw Error('Chart series must contain one finite value per category.');
    if (
      (['pie', 'doughnut'].includes(chartType) && (series.length !== 1 || categories.length > 6)) ||
      categories.length > 14 ||
      series.length > 5 ||
      categories.some((c) => !fit(c, font, 8.5 / categories.length, 0.43, 11, 10))
    ) {
      return tables(
        {
          ...s,
          type: 'table',
          tableData: {
            headers: ['Category', ...series.map((x) => x.name)],
            rows: categories.map((c, i) => [c, ...series.map((x) => String(x.values[i]))]),
          },
        },
        font,
        compact,
      );
    }
  }
  if (s.type === 'content' && s.content && !s.capture) {
    return splitBody(
      s.content,
      font,
      (s.description ? 8 : 10) - (headerExtra(s.title, font) ? 1 : 0) - (compact ? 2 : 0),
    ).map((content) => ({
      ...s,
      content,
    }));
  }
  if (s.type === 'timeline' || s.type === 'process' || s.type === 'swimlane')
    return diagramPages(s, font, compact);
  const items = s.type === 'icon-grid' ? s.iconGridData?.items : s.type === 'stats' ? s.stats : null;
  if (items?.length) {
    const result: Frame[] = [];
    const n = s.type === 'stats' ? 3 : s.type === 'icon-grid' ? (compact ? 2 : 4) : compact ? 3 : 4;
    for (let i = 0; i < items.length; i += n) {
      if (s.type === 'stats') result.push({ ...s, stats: s.stats!.slice(i, i + n) });
      else
        result.push({
          ...s,
          iconGridData: { ...s.iconGridData!, items: s.iconGridData!.items.slice(i, i + n) },
        });
    }
    return result;
  }
  if (
    ['table', 'process', 'stats', 'icon-grid', 'comparison-matrix'].includes(s.type) ||
    (s.type === 'chart' && !s.chartData)
  )
    throw Error('Missing data for ' + s.type + ' slide.');
  return [s];
}

export function storyboard(story: Story, compact = false) {
  const font = fontFor(story.font),
    pages: Frame[] = [],
    repairs: string[] = [],
    warnings: string[] = [];
  if (!story.slides.length || story.slides.length > 50) throw Error('Expected 1–50 slides.');
  const starts: number[] = [],
    seen = new Set<string>();
  story.slides.forEach((raw, i) => {
    if (!raw?.title?.trim() || !raw.type) throw Error('Incomplete slide ' + (i + 1));
    if (
      ((raw.swimlaneData || raw.processData) && !['process', 'swimlane'].includes(raw.type)) ||
      (raw.timelineData && raw.type !== 'timeline')
    )
      throw Error('Diagram data does not match the slide layout.');
    const s = { ...raw, diagram: undefined, sourceIndex: i };
    if (
      /__preview=|https?:\/\/preview--/i.test(
        [s.speakerNotes, s.title, s.content, s.description, s.evidence, s.takeaway].join(' '),
      )
    )
      throw Error('Remove private preview links before exporting.');
    if (seen.has(s.title)) warnings.push('Repeated headline on slide ' + (i + 1));
    seen.add(s.title);
    if (s.type === 'content' && !s.content && !s.description && !s.capture)
      throw Error('Missing content on slide ' + (i + 1));
    if (
      s.type === 'content' &&
      s.takeaway &&
      s.title !== s.takeaway &&
      fit(s.takeaway, font, 9, 0.85, 25, 20, true)
    ) {
      if (!s.description) {
        s.description = s.title;
        s.title = s.takeaway;
        repairs.push('Promoted the takeaway on slide ' + (i + 1));
      }
    }
    if (
      s.type === 'chart' &&
      s.chartData &&
      s.chartData.series.length > 1 &&
      s.chartData.showLegend === false
    ) {
      s.chartData = { ...s.chartData, showLegend: true };
      repairs.push('Restored a legend for the series on slide ' + (i + 1));
    }
    if (['stats', 'table', 'chart', 'comparison-matrix'].includes(s.type) && !s.evidence?.trim())
      warnings.push('Check the source for slide ' + (i + 1) + '.');
    if (s.type === 'icon-grid' && s.iconGridData) {
      const items = chooseIcons(s);
      if (items.some((v, k) => v.icon !== s.iconGridData!.items[k].icon))
        repairs.push('Replaced or omitted redundant icons on slide ' + (i + 1));
      s.iconGridData = { ...s.iconGridData, items };
    }
    starts.push(pages.length + 1);
    let parts: Frame[];
    try {
      parts = paginate(s, font, compact);
    } catch (err) {
      throw Error('Slide ' + (i + 1) + ' · ' + (err instanceof Error ? err.message : 'Invalid slide data'));
    }
    if (parts.length > 1) repairs.push('Split slide ' + (i + 1) + ' across ' + parts.length + ' pages.');
    if (s.type === 'chart' && parts[0]?.type === 'table')
      repairs.push('Used an editable data table for dense chart ' + (i + 1));
    parts.forEach((p, j) =>
      pages.push({
        ...p,
        title: p.title + (parts.length > 1 ? '  (' + (j + 1) + '/' + parts.length + ')' : ''),
      }),
    );
    if (pages.length > (story.maxSlides ?? 50))
      throw Error('Readable pagination exceeds the slide limit. Reduce the scope or split the deck.');
  });
  for (const p of pages) {
    // References in authored notes use source slide numbers. Resolve after all
    // page splits, including ranges whose final slide has continuations.
    const resolveReferences = (v: string) =>
      v.replace(
        /\b(slides?\s+)(\d+)(?:(\s*(?:to|through|–|-)\s*)(\d+))?\b/gi,
        (match, word, start, sep, end) => {
          const first = starts[Number(start) - 1];
          if (!first || (end && !starts[Number(end) - 1])) {
            warnings.push('Check invalid reference in notes: ' + match);
            return match;
          }
          return word + first + (end ? sep + ((starts[Number(end)] ?? pages.length + 1) - 1) : '');
        },
      );
    if (p.speakerNotes) p.speakerNotes = resolveReferences(p.speakerNotes);
    if (p.agendaData)
      p.agendaData = {
        ...p.agendaData,
        items: p.agendaData.items.map((item) => {
          const slide = item.slide === undefined ? undefined : starts[item.slide - 1];
          if (item.slide !== undefined && (!Number.isInteger(item.slide) || !slide))
            throw Error('Invalid agenda navigation target.');
          return {
            ...item,
            slide,
            title: resolveReferences(item.title),
            description: item.description ? resolveReferences(item.description) : undefined,
          };
        }),
      };
    if (p.jump) {
      const dest = starts[p.jump.slide - 1];
      if (!Number.isInteger(p.jump.slide) || !dest || !p.jump.label?.trim())
        throw Error('Invalid slide navigation target.');
      p.jump = { label: resolveReferences(p.jump.label), slide: dest };
    }
  }
  if (!story.brief && pages.length >= 3)
    warnings.push('Confirm the audience and decision for this presentation.');
  if (pages.length >= 4 && pages.every((p) => ['title', 'content', 'closing'].includes(p.type)))
    warnings.push('Text-only narrative. Consider a process or data exhibit.');
  if (story.brief && !pages.some((p) => p.type === 'closing'))
    warnings.push('Review the closing decision against the brief.');
  if (story.font && story.font !== font) warnings.push('Font unavailable. Used ' + font + '.');
  const review = reviewDecision(story, pages);
  warnings.push(...review.warnings);
  return { pages, font, repairs, warnings, issues: review.issues, brief: story.brief };
}
