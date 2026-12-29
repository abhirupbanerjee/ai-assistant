import { capabilities } from './features';
import type { WorkflowLayout } from '@/types/pptx-gen';
import { alternateFrame, eligible, requiresNative, type Alternate } from './workflow-fallback';
import { graphOf, workflowPages, type WorkflowPart } from './workflow-pages';
import { resolveVisible, slideReferences } from './page-references';
import { workflowFindings } from './workflow-consistency';
import { suppliedExample } from './diagram-guidance';
import { checkMermaid, nativeEquivalent } from './mermaid';
import { MAX_SLIDES } from './budget';
import { textHint } from './text-hint';
import { illustrativeOnly } from './turn';
import { SlideProblem, planFailure } from './problem';
import { prepare, validateInventory, type Evidence } from './planning';
import { architectureIssues } from './architecture';
import { hasSources, missingReleases } from './evidence';
import { slideBounds, planAgenda } from './constraints';
import { chooseIcons, reviewDecision, type Decision } from './decision';
import { fit, fontFor, lines, headerExtra, tableWidths } from './measure';
export { fit, fontFor, lines } from './measure';
import { diagramPages, type Diagram } from './diagram';
import type { PresentationBrief, SlideDefinition } from '@/types/pptx-gen';

export type Frame = SlideDefinition & {
  // Only the trusted project path can attach verified captures. Never deserialize binary data from a tool call.
  capture?: Buffer;
  reviewStyle?: {
    hideIcons?:number[];
    foldGraph?:number[];
    compactText?:number[];
    heading?:{align:'left'|'center';size:'compact'|'standard'|'large'};
    table?:Record<number,'left'|'center'|'right'>;
  };
  hero?: { value: string; label: string };
  diagram?: Diagram;
  replaceableIcons?: boolean;
  /** A process converted by preflight can show its generated step numbers inline. */
  numberedProcess?: boolean;
  placement?: import('./regions').Placement;
  rowHeights?: number[];
  sourceIndex?: number;
  agendaColumns?: number;
  /** Server-generated content brief for a draft page. */
  guideId?: string;
  revisionGuide?: boolean;
  /** Trusted draft status, applied to every physical part of a data slide. */
  unverifiedData?: boolean;
  substitution?: import('./alternatives').Substitution;
  legacyFlow?: boolean;
  workflowPart?: WorkflowPart;
  workflowFallback?: import('@/types/pptx-gen').WorkflowFallback;
};
export interface Story {
  /** Ephemeral, reset per build. Only set for validated layout failures. */
  alternates?: Map<number, Alternate>;
  /** Trusted, per-build trials. These never enter the author input or encrypted plan. */
  diagramTrials?: ReadonlyMap<number, 'original'|'vector'|'image'|'table'>;
  diagramImages?: ReadonlyMap<number, Buffer>;
  visualRecovery?: boolean;
  assessAlternatives?: boolean;
  intent?: (import('./intent').Intent | undefined)[];
  protectHintNotes?: boolean;
  /** Host-bound excerpts for this authored slide, never a tool parameter. */
  fallbackSources?: ReadonlyMap<number, readonly string[]>;
  fallbackReferences?: ReadonlyMap<number, string>;
  /** Local to a render attempt. A rejected recovery table may fall back to text once. */
  summaryOnly?: ReadonlySet<number>;
  // Private to a correction rebuild. Never accepted from model output.
  heldPageCounts?: ReadonlyMap<number, number>;
  /** Server-selected export size for a nonstructural revision. */
  revisionPageCount?: number;
  /** Trusted physical page allocation, indexed by authored slide. */
  revisionPartCounts?: readonly number[];
  legacyFlows?: ReadonlySet<number>;
  /** Reproduce existing exports before measured table packing was introduced. */
  legacyPagination?: boolean;
  /** Authored slide number and node limit from the last successful export. */
  workflowLimits?: [number, number][];
  workflowLayouts?: WorkflowLayout[];
  figures?: import('./figures').Figure[];
  evidenceMap?: Evidence[];
  decisionData?: Decision;
  title: string;
  slides: Frame[];
  brief?: PresentationBrief;
  organizationName?: string;
  accentColor?: string;
  /** Ordered deck colors. The first is primary unless accentColor is supplied. */
  palette?: string[];
  /** Reproduce unaffected pages on scoped edits of older files. */
  legacyStyle?: boolean;
  /** Reproduce the original artwork on scoped edits of saved presentations. */
  styleVersion?: 2 | 3 | 4;
  theme?: string;
  font?: string;
  maxSlides?: number;
  request?: string;
  footer?: string;
  logo?: Buffer;
}
// Measure the same native body box and minimum size as composition.ts.
export function fitsFullBody(s: Frame, content: string, font: string) {
  const height = (s.description ? 2.97 : 3.44) - headerExtra(s.title, font);
  return !!fit(content, font, 8.38, height, 16, 14);
}

function splitBody(text: string, font: string, capacity: number) {
  const wrapped = lines(text, font, 15, 8.38);
  if (!wrapped) throw Error('Break long words or move URLs to the notes.');
  const result: string[] = [];
  for (let i = 0; i < wrapped.length;) {
    const remaining = wrapped.length - i;
    let count = Math.ceil(remaining / Math.ceil(remaining / capacity));
    if (remaining > capacity) {
      // Prefer a whole paragraph, sentence or list item without adding pages.
      const min = Math.max(2, remaining - (Math.ceil(remaining / capacity) - 1) * capacity);
      for (let distance = 0; distance < capacity; distance++) {
        const cut = [count - distance, count + distance].find(n =>
          n >= min && n <= capacity && remaining - n >= 2 &&
          (/[.!?]$/.test(wrapped[i+n-1]) || /^([•*-]|\d+[.)])\s/.test(wrapped[i+n])));
        if (cut) { count = cut; break; }
      }
    }
    result.push(wrapped.slice(i, i + count).join('\n'));
    i += count;
  }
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

function tables(slide: Frame, font: string, compact: boolean, legacy: boolean, expected = 1) {
  const table = slide.tableData!;
  if (!table.headers.length || !table.rows.length || table.rows.length > 2000 || table.headers.length > 16)
    throw Error('Provide a complete, readable table with 1–16 columns.');
  const data = [table.headers, ...table.rows];
  if (data.some(row => !Array.isArray(row) || row.length !== table.headers.length))
    throw Error('Table cells do not match the header count.');
  const budget = (slide.description ? 2.84 : 3.39) - headerExtra(slide.title, font) - (compact ? 0.32 : 0);
  const size = (i: number) => i ? 11 : 12;
  const bold = (i: number, j: number) => !i || !j;
  const measure = (col: number[]) => data.map((row, i) => Math.max(0.4, ...row.map((cell, j) => {
    const parts = lines(String(cell), font, size(i), col[j] - 0.18, bold(i, j));
    return parts ? parts.length * 0.22 + 0.17 : Infinity;
  })));
  const total = (values: number[]) => values.reduce((a, b) => a + b);
  let col = widths(slide), measured = measure(col);
  if (total(measured) > budget) {
    for (const candidate of tableWidths(data, font, 9, 0.18, size, bold)) {
      const next = measure(candidate);
      if (total(next) < total(measured)) { col = candidate; measured = next; }
      if (total(measured) <= budget) break;
    }
  }
  // Use the original spacing whenever it fits. The renderer uses 0.02"
  // top and bottom insets. Allow additional leading and a safety margin.
  // Never reduce the 11pt body or 12pt header text to force a fit.
  if (!legacy && total(measured) > budget) {
    const pageCount = (values: number[]) => {
      const [header, ...rows] = values;
      let used = header, pages = 1;
      for (const row of rows) {
        if (header + row > budget) return Infinity;
        if (used + row > budget) { used = header; pages++; }
        used += row;
      }
      return pages;
    };
    const before = pageCount(measured);
    let best = before;
    for (const candidate of [col, widths(slide), ...tableWidths(data, font, 9, 0.18, size, bold)]) {
      const heights = data.map((row, i) => Math.max(0.32, ...row.map((text, j) => {
        const parts = lines(String(text), font, size(i), candidate[j] - 0.18, bold(i, j));
        return parts ? parts.length * size(i) * 1.27 / 72 + 0.09 : Infinity;
      })));
      const count = pageCount(heights);
      if (count < best || (count === best && best < before && total(heights) < total(measured))) {
        best = count;
        col = candidate;
        measured = heights;
      }
    }
  }
  const head = measured[0];
  const pages: Frame[] = [];
  let rows: string[][] = [],
    heights = [head],
    used = head;
  function flush() {
    pages.push({
      ...slide,
      tableData: { ...table, columnWidths: col, rows },
      rowHeights: heights.map((h) => h + Math.min(0.22, Math.max(0, (budget - used) / heights.length))),
    });
    heights = [head];
    rows = [];
    used = head;
  }
  for (const [index, row] of table.rows.entries()) {
    const h = measured[index + 1];
    if (head + h > budget)
      throw new SlideProblem('SLIDE_LAYOUT', (slide.sourceIndex ?? 0) + 1, 'table.rows[' + index + ']',
        'Table has ' + col.length + ' columns and ' + budget.toFixed(2) + ' inches of height. ' +
        (Number.isFinite(head + h) ? 'Header and row need ' + (head + h).toFixed(2) + ' inches.' : 'Break long words.') +
        ' Shorten labels or move explanatory text to notes. Preserve all values.');
    if (used + h > budget) flush();
    rows.push(row.map(String));
    heights.push(h);
    used += h;
  }
  if (rows.length) flush();
  // Shorter revised wording can fit in fewer pages. Split only at row
  // boundaries, retaining the measured column widths, order and every value.
  while (pages.length < expected) {
    const largest = pages.reduce((a,b) => a.tableData!.rows.length >= b.tableData!.rows.length ? a : b);
    const body = largest.tableData!.rows;
    if (body.length < 2) break;
    const cut = Math.ceil(body.length / 2);
    const offset = pages.slice(0,pages.indexOf(largest)).reduce((n,p) => n + p.tableData!.rows.length, 1);
    const pair = [[0,cut],[cut,body.length]].map(([a,b]) => {
      const values = [head, ...measured.slice(offset+a,offset+b)];
      return {...largest, tableData: {...largest.tableData!, rows: body.slice(a,b)},
        rowHeights: values.map(h => h + Math.min(0.22, Math.max(0,(budget-total(values))/values.length)))};
    });
    pages.splice(pages.indexOf(largest), 1, ...pair);
  }
  // Balance the last pair only if the same measured rows still fit with their header.
  if (pages.length > 1) {
    const [a,b] = pages.slice(-2);
    const left = a.tableData!.rows, right = b.tableData!.rows;
    if (left.length > right.length + 1) {
      const both = [...left, ...right], body = measured.slice(-both.length);
      let cut = left.length;
      while (cut > Math.ceil(both.length / 2) && head + total(body.slice(cut-1)) <= budget) cut--;
      for (const [page, start, end] of [[a,0,cut],[b,cut,both.length]] as const) {
        page.tableData!.rows = both.slice(start,end);
        const values = [head,...body.slice(start,end)];
        page.rowHeights = values.map(h => h + Math.min(0.22, Math.max(0,(budget-total(values))/values.length)));
      }
    }
  }
  return pages;
}

export function gridGeometry(s: Frame, font: string) {
  const items = s.iconGridData?.items;
  if (!items?.length || items.length > 8) return;
  const available = 5 - (s.description ? 2.03 : 1.56) - headerExtra(s.title, font);
  const columns = Math.max(2, Math.ceil(items.length / 2));
  const pitch = 9.2 / columns;
  const height = available / Math.ceil(items.length / columns);
  const width = pitch - 0.78;
  for (const heading of [0.59, 0.43, 0.31]) {
    const detail = Math.min(1.14, height - heading - 0.05);
    if (items.every(v => fit(v.title, font, width, heading, 16, 12, true) &&
        (!v.desc || fit(v.desc, font, width, detail, 13, 11)))) {
      return { columns, pitch, height, width, heading, detail };
    }
  }
}

function paginate(s: Frame, font: string, compact: boolean, pack: number, legacy: boolean, expected = 1): Frame[] {
  if (s.type === 'mermaid' && s.mermaidMode !== 'vector') {
    const native = nativeEquivalent(s, s.legacyFlow);
    if (native) {
      try {
        const pages = paginate(native, font, compact, pack, legacy);
        if (pages.length === 1 || s.mermaidMode === 'native') return pages;
      } catch (e) {
        if (s.mermaidMode === 'native') throw e;
      }
    }
    if (s.mermaidMode === 'native')
      throw Error('This diagram needs a vector. For editable objects provide process, swimlane, kanban, timeline or chart data.');
    return [s];
  }
  if (s.exhibit) {
    const e = s.exhibit;
    const block = e.blocks[0];
    if (e.blocks.length === 1 && !e.required?.length && !block.refs?.length) {
      // On an exact-count repair, splitting a previously valid six-row
      // table creates a new page before the renderer can remeasure it.
      const tableCap = pack === 2 ? 12 : compact ? 5 : 9;
      const cap = block.kind === 'chart' ? 10 : block.kind === 'table' ? tableCap : 0;
      const length =
        block.kind === 'chart' ? block.categories.length : block.kind === 'table' ? block.rows.length : 0;
      if (cap && (length > cap || (expected > 1 && length >= expected))) {
        const parts = Math.max(Math.ceil(length / cap), Math.min(expected,length));
        return Array.from({ length: parts }, (_, i) => {
          const from = Math.ceil(i * length / parts),
            end = Math.ceil((i + 1) * length / parts);
          const part =
            block.kind === 'chart'
              ? {
                  ...block,
                  categories: block.categories.slice(from, end),
                  series: block.series.map((v) => ({ ...v, values: v.values.slice(from, end) })),
                }
              : block.kind === 'table'
                ? {
                    ...block,
                    rows: block.rows.slice(from, end),
                    highlight:
                      block.highlight !== undefined && block.highlight >= from && block.highlight < end
                        ? block.highlight - from
                        : undefined,
                  }
                : block;
          return { ...s, exhibit: { ...e, id: e.id + '-' + (i + 1), blocks: [part] } };
        });
      }
    }
    return [s];
  }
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
      legacy, expected,
    );
  }
  if (s.type === 'table' && s.tableData) {
    if (s.revisionGuide && s.rowHeights) return [s];
    return tables(s, font, s.revisionGuide ? false : compact, legacy, expected);
  }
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
      categories.some((c) => !fit(c, font, 8.5 / categories.length, 0.43, 11, 10))
    ) {
      // Preserve native chart intent. Splitting pie categories changes their denominator.
      if (['pie', 'doughnut'].includes(chartType))
        throw Error('Use one series with up to six categories for parts of a whole.');
      const size = Array.from(
        { length: Math.min(12, categories.length) },
        (_, j) => Math.min(12, categories.length) - j,
      ).find((n) => categories.every((c) => fit(c, font, 8.5 / n, 0.43, 11, 10)));
      if (!size) throw Error('Shorten chart category labels to preserve the editable chart.');
      return Array.from({ length: Math.ceil(categories.length / size) }, (_, i) => {
        const start = i * size;
        return {
          ...s,
          chartData: {
            ...s.chartData!,
            categories: categories.slice(start, start + size),
            series: series.map((v) => ({ ...v, values: v.values.slice(start, start + size) })),
          },
        };
      });
    }
  }
  if (s.revisionGuide) return [s];
  if (s.type === 'content' && s.content && !s.capture) {
    // A full-width recovery can fit slightly more than the conservative
    // paragraph paginator. Use the same measured box and font floor as export.
    if (s.layout === 'full' && fitsFullBody(s, s.content, font)) return [s];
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
    return diagramPages(s, font, compact, pack === 2);
  const items = s.type === 'icon-grid' ? s.iconGridData?.items : s.type === 'stats' ? s.stats : null;
  if (items?.length) {
    const result: Frame[] = [];
    const captionHeight = 5 - (s.description ? 2.03 : 1.56) - headerExtra(s.title, font) - 1.97;
    const four =
      pack &&
      s.stats?.length === 4 &&
      s.stats.every(
        (v) =>
          fit(v.label, font, 2.13, 0.75, 16, 12, true) &&
          fit(v.value, font, 2.13, 1.05, 35, 20, true) &&
          (!v.caption || fit(v.caption, font, 2.13, captionHeight, 14, 11)),
      );
    // Use the renderer's measured grid before expanding an exact-count deck.
    // A compact render must not turn a readable four-item grid into two pages.
    if (pack === 2 && s.type === 'icon-grid' && gridGeometry(s, font)) return [s];
    const n = s.type === 'stats' ? (four ? 4 : 3) : compact && pack !== 2 ? 2 : 4;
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

export function storyboard(story: Story, compact = false, hints?: ReadonlySet<number>, splits?: ReadonlyMap<number,number>) {
  try { story = { ...story, evidenceMap: validateInventory(story) }; } catch (e) { throw planFailure(e); }
  // Revision targets are exported page numbers, already mapped to their source
  // slides by baseFor. Only a new deck can pin a source index to a page number.
  // Keep the actual request intact for the evidence and reviewer checks.
  const bounds = slideBounds(
    story.revisionPageCount ? 'Exactly ' + story.revisionPageCount + ' slides' : story.request ?? '',
    story.maxSlides,
  );
  if (bounds.min > bounds.max)
    throw Error('Invalid slide count. The requested minimum exceeds the slide limit.');
  if (!story.slides.length || story.slides.length > bounds.max)
    throw new SlideProblem('INVALID_INPUT', undefined, 'pagination',
      'Expected 1–' + bounds.max + ' slides within the slide limit.');
  // A single corrective turn can only replace the authored pages in
  // affected. Surface all broken reference locations before that turn.
  if (story.evidenceMap?.length && story.slides.length <= MAX_SLIDES) {
    const failures: SlideProblem[] = [];
    story.slides.forEach((slide, i) => {
      if (slide?.type !== 'exhibit') return;
      try { prepare({ ...slide }, i, story); }
      catch (error) {
        if (error instanceof SlideProblem && error.field.includes('.refs[')) failures.push(error);
        else throw planFailure(error, i + 1);
      }
    });
    if (failures.length) {
      const [first, ...others] = failures;
      if (!others.length) throw first;
      const locations = others.map(f => 'slide ' + f.slide + ' ' + f.field);
      throw new SlideProblem(first.code, first.slide, first.field,
        first.advice + ' Also check ' + locations.slice(0, 8).join(', ') + '.',
        'plan', failures.map(f => f.slide!));
    }
  }
  // Do not repaginate an unrelated frame just because the renderer is
  // repairing one exhibit. Preserve page numbers and explicit slide bounds.
  const plan = buildPlan(story, compact && bounds.max > story.slides.length, 0, hints, splits);
  const displaced = (pages: Frame[]) => bounds.pinned.find((i) => pages[i - 1]?.sourceIndex !== i - 1);
  let final = plan;
  if (plan.pages.length > bounds.max || displaced(plan.pages)) {
    final = buildPlan(story, false, 2, hints, splits);
    if (final.pages.length < bounds.min) final = buildPlan(story, compact, 1, hints, splits);
  }
  if (final.pages.length > bounds.max) {
    const expanded = story.slides.flatMap((_, i) =>
      final.pages.filter(page => page.sourceIndex === i).length > 1 ? [i + 1] : []);
    const affected = expanded.map(n => n + ' (' + story.slides[n - 1].type + ')').join(', ');
    throw new SlideProblem('SLIDE_LAYOUT', expanded[0], 'pagination',
      'Readable pagination exceeds the slide limit of ' + bounds.max + ' pages. Produced ' + final.pages.length +
      ' pages.' + (affected ? ' Condense only expanded slides ' + affected + '.' : '') +
      ' Move explanations to notes, shorten labels and keep every value and source.', 'plan', expanded);
  }
  if (final.pages.length < bounds.min)
    throw new SlideProblem('INVALID_INPUT', undefined, 'pagination',
      'Invalid slide count. Supply at least ' + bounds.min + ' slides.');
  const moved = displaced(final.pages);
  if (moved && splits?.size) {
    const earlier = [...splits.keys()].filter(n => n < moved);
    if (earlier.length) throw new SlideProblem('SLIDE_LAYOUT', earlier[0], 'pagination',
      'Keep the requested slide position.', 'plan', earlier);
  }
  if (moved)
    throw Error(
      'Slide ' + moved + ' needs more room for preceding content. Preserve the requested position.',
    );
  return final;
}

function buildPlan(story: Story, compact: boolean, pack: number, hints?: ReadonlySet<number>, splits?: ReadonlyMap<number,number>) {
  const font = fontFor(story.font),
    pages: Frame[] = [],
    repairs: string[] = [],
    warnings: string[] = [],
    pageIssues: string[] = [],
    dataChecks: string[] = [];
  const starts: number[] = [],
    seen = new Set<string>();
  story.slides.forEach((raw, i) => {
    if (!raw?.title?.trim() || !raw.type) throw Error('Incomplete slide ' + (i + 1));
    if (
      ((raw.swimlaneData || raw.processData) && !['process', 'swimlane'].includes(raw.type)) ||
      (raw.kanbanData && raw.type !== 'kanban') ||
      (raw.timelineData && raw.type !== 'timeline')
    )
      throw Error('Diagram data does not match the slide layout.');
    if (raw.tableData && (!Array.isArray(raw.tableData.headers) || !Array.isArray(raw.tableData.rows) ||
        raw.tableData.headers.some(h => typeof h !== 'string') ||
        raw.tableData.rows.some(r => !Array.isArray(r) || r.length !== raw.tableData!.headers.length ||
          r.some(v => typeof v !== 'string' && !Number.isFinite(v)))))
      throw planFailure(Error('Invalid table dimensions'), i + 1);
    if (raw.chartData && (!Array.isArray(raw.chartData.categories) || !Array.isArray(raw.chartData.series) ||
        raw.chartData.categories.some(c => typeof c !== 'string') ||
        raw.chartData.series.some(r => !Array.isArray(r?.values) || r.values.length !== raw.chartData!.categories.length)))
      throw planFailure(Error('Invalid chart series'), i + 1);
    let s: Frame = { ...raw, legacyFlow: story.legacyFlows?.has(i+1), workflowPart: undefined, placement: undefined, diagram: undefined, sourceIndex: i };
    try {
      checkMermaid(s);
      prepare(s, i, story);
    } catch (e) {
      throw planFailure(e, i + 1);
    }
    delete s.workflowFallback;
    let alternate = story.alternates?.get(i+1);
    if (!alternate && story.visualRecovery && s.diagramPreference === 'mermaid' &&
        !requiresNative(story.request ?? '') && story.brief?.canvas !== 'standard' &&
        !splits?.has(i+1) && !hints?.has(i+1) && capabilities.graphs) {
      const graph = graphOf(s);
      if (graph && eligible(story, s, graph)) {
        try {
          alternateFrame(s,graph,'vector');
          alternate = 'vector';
          story.alternates?.set(i+1,'vector');
        } catch { /* Preserve the validated native graph if Mermaid cannot encode it. */ }
      }
    }
    if ((alternate === 'native' || alternate === 'vector' || alternate === 'image' || alternate === 'table') &&
        !hints?.has(i+1) && !s.revisionGuide && !s.capture) {
      const graph = graphOf(s);
      if (graph && eligible(story, s, graph)) {
        s = alternateFrame(s, graph, alternate);
        repairs.push('Slide ' + (i+1) + ' · Preserved workflow as ' +
          (alternate === 'image' ? 'a generated illustration with editable heading and source in notes.' :
           alternate === 'native' ? 'an editable graph with step owners.' : alternate === 'vector' ? 'a Mermaid vector with source in notes.' : 'an editable transition table.'));
      }
    }
    if (hints?.has(i + 1)) {
      s = textHint(s, font, story, candidate => {
        const grid = candidate.tableData!;
        if (story.summaryOnly?.has(i + 1) || grid.rows.length > 9 || !grid.rows.length || grid.headers.length > 16) return;
        try {
          const measured = tables(candidate, font, false, false);
          if (measured.length === 1) return measured[0];
        } catch (err) {
          if (!(err instanceof SlideProblem && err.code === 'SLIDE_LAYOUT')) throw err;
        }
      });
    }
    if (
      /__preview=|https?:\/\/preview--/i.test(
        [s.speakerNotes, s.title, s.content, s.description, s.evidence, s.takeaway].join(' '),
      )
    )
      throw Error('Remove private preview links before exporting.');
    if (seen.has(s.title)) warnings.push('Repeated headline on slide ' + (i + 1));
    seen.add(s.title);
    if (s.type === 'content' && !s.content && !s.description && !s.capture && s.workflowFallback !== 'image')
      throw Error('Missing content on slide ' + (i + 1));
    if (
      s.type === 'content' && !s.workflowFallback &&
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
    if (s.type === 'icon-grid' && s.iconGridData) {
      const items = chooseIcons(s);
      if (items.some((v, k) => v.icon !== s.iconGridData!.items[k].icon))
        repairs.push('Replaced or omitted redundant icons on slide ' + (i + 1));
      s.iconGridData = { ...s.iconGridData, items };
    }
    starts.push(pages.length + 1);
    let parts: Frame[];
    try {
      const expected = story.revisionPartCounts?.[i];
      const count = story.heldPageCounts?.get(i + 1);
      if (count !== undefined) {
        if (!Number.isSafeInteger(count) || count < 1 || count > MAX_SLIDES ||
            s.type !== 'content' || s.title !== 'Verification required' || s.speakerNotes)
          throw Error('Invalid evidence hold');
        // Keep page numbers stable even if the original table had continuations.
        parts = Array.from({length: count}, () => ({...s}));
      } else if (splits?.has(i+1) && !hints?.has(i+1)) {
        const split = workflowPages(s, splits.get(i+1)!, pages.length+1,
          !!story.workflowLimits?.some(([n]) => n === i+1) &&
          !story.workflowLayouts?.some(([n,mode]) => n === i+1 && mode === 'compact'));
        if (!split) throw new SlideProblem('SLIDE_LAYOUT',i+1,'workflow','Use a smaller linked diagram.');
        parts = split;
      } else {
        parts = paginate(s, font, compact, pack, !!story.legacyPagination, expected);
        // Respect each source independently. Global repacking can move other
        // exhibits even when the final slide count happens to be unchanged.
        if (expected && parts.length !== expected) {
          for (const [tight, mode] of [[false,0],[false,2],[true,0]] as const) {
            if (tight === compact && mode === pack) continue;
            const trial = paginate(s, font, tight, mode, !!story.legacyPagination, expected);
            if (trial.length === expected) { parts = trial; break; }
          }
        }
      }
      if (expected && parts.length !== expected)
        throw new SlideProblem('INVALID_INPUT', i+1, 'pagination',
          'This exhibit used ' + expected + ' page(s) and now needs ' + parts.length +
          '. Keep its complete content and original page allocation or request a structural edit.');
    } catch (err) {
      const root = s.type === 'mermaid' ? 'mermaid' : s.type === 'timeline' ? 'timelineData' : s.swimlaneData ? 'swimlaneData' : 'processData';
      throw planFailure(err, i + 1, root);
    }
    if (parts.length > 1) repairs.push('Split slide ' + (i + 1) + ' across ' + parts.length + ' pages.');
    parts.forEach((p, j) =>
      pages.push({
        ...p,
        title: p.title + (parts.length > 1 && !p.workflowPart ? '  (' + (j + 1) + '/' + parts.length + ')' : ''),
      }),
    );
    // A six-event roadmap and four metrics can each fold two pages into one.
    // Bound intermediate work even when all authored slides expand.
    if (pages.length > MAX_SLIDES * 2)
      throw Error('Readable pagination exceeds the slide limit. Reduce the scope or split the deck.');
  });
  const ids = pages.flatMap((p) => p.exhibit?.id ?? p.guideId ?? []);
  if (new Set(ids).size !== ids.length) throw Error('Duplicate exhibit ID.');
  for (const p of pages) {
    const resolveReferences = !story.legacyPagination ? slideReferences(starts, pages.length, pageIssues) : (v: string) =>
      v.replace(
        /\b(slides?\s+)(\d+)(?:(\s*(?:to|through|–|-)\s*)(\d+))?\b/gi,
        (match, word, start, sep, end) => {
          const first = starts[Number(start) - 1];
          if (!first || (end && !starts[Number(end) - 1])) {
            pageIssues.push('Invalid slide reference in notes · ' + match);
            return match;
          }
          return word + first + (end ? sep + ((starts[Number(end)] ?? pages.length + 1) - 1) : '');
        },
      );
    if (!story.legacyPagination) resolveVisible(p, resolveReferences);
    for (const block of p.exhibit?.blocks ?? [])
      if ('items' in block)
        for (const item of block.items)
          if (item.slide && !p.workflowPart) {
            const target = starts[item.slide - 1];
            if (!target) throw Error('Invalid item navigation target.');
            item.slide = target;
          }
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
    if (p.type === 'agenda') p.agendaColumns = planAgenda(p, font, repairs, (p.sourceIndex ?? 0) + 1);
    if (p.jump && !p.workflowPart?.section) {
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
  if (
    story.brief &&
    ['pitch', 'review'].includes(story.brief.purpose) &&
    !pages.some((p) => p.type === 'closing' || p.exhibit?.role === 'closing')
  )
    warnings.push('Review the closing decision against the brief.');
  if (story.font && story.font !== font) warnings.push('Font unavailable. Used ' + font + '.');
  for (const [index, p] of pages.entries()) {
    if (p.revisionGuide && p.description && !p.substitution) {
      pageIssues.push('Page ' + (index + 1) + ' uses a fallback. ' + p.description +
        (p.content?.includes('Unverified details were withheld.') ? ' Unverified details were withheld.' : ''));
    }
    if (
      (['stats', 'table', 'chart', 'comparison-matrix'].includes(p.type) ||
        (p.type === 'mermaid' && /^pie\b/i.test(p.mermaid?.trim() ?? ''))) &&
      !hasSources(p) &&
      !(p.type==='table' && /\b(propos(?:ed|al)|recommended|design choice)\b/i.test([p.title,p.speakerNotes,p.description].join(' ')) &&
        !/\b(?:country|observed|reported|historical|actual|licen[cs]e|statistics|current law)\b/i.test([p.title,JSON.stringify(p.tableData)].join(' '))) &&
      !(p.mermaid && suppliedExample(story.request ?? '', p.mermaid)) &&
      !(illustrativeOnly(story.request ?? '') && /\b(illustrative|fictional|synthetic|hypothetical|simulated)\b/i.test(
        [p.title, p.description, p.speakerNotes, p.chartData?.series.map(v => v.name).join(' ')].join(' '))) &&
      !p.claims?.length
    )
      dataChecks.push('Check the source for slide ' + (index + 1) + '.');
  }
  const review = reviewDecision(story, pages);
  review.issues.push(...pageIssues);
  dataChecks.push(...review.dataChecks);
  // A conditional or return path can span multiple detail pages.
  const workflows = pages.map(p => p.workflowFallback ? story.slides[p.sourceIndex!] : !p.workflowPart ? p :
    p.workflowPart.section && !p.workflowPart.firstDetail ? { type:'content' as const,title:p.title } : story.slides[p.sourceIndex!]);
  for (const finding of workflowFindings(workflows))
    review.issues.push('Page ' + finding.page + ' · consistency · ' + finding.message);
  review.issues.push(...architectureIssues(story.request || '', pages.map((p,i) => p.workflowFallback === 'vector' || p.workflowFallback === 'image' ? workflows[i] : p)));
  review.issues.push(...missingReleases(story.request ?? '', pages));
  warnings.push(...review.warnings);
  return { pages, font, repairs, warnings, dataChecks, issues: review.issues, brief: story.brief };
}
