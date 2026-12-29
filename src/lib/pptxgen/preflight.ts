import { retryWorkflow } from './workflow-pages';
import { applyReviewEdits, type Assessment } from './review-edits';
import { repairTables } from './calculated-claims';
import { claimValue } from './decision';
import { capabilities } from './features';
import { resolveFigures } from './figures';
import { SlideProblem } from './problem';
import { fitsFullBody, fontFor, storyboard, type Frame, type Story } from './storyboard';
import { addHints } from './text-hint';
import { reflowOriginal } from './turn';

function narrow(slide: Frame, allowExhibit: boolean): Frame | undefined {
  if (slide.capture || slide.imagePrompt || slide.exhibit?.required?.length) return;
  // A native full-width exhibit has more space than the legacy table.
  // Keep every cell visible, preserve the header, notes and source links.
  const t = slide.tableData;
  if (
    allowExhibit &&
    slide.type === 'table' &&
    t &&
    !slide.content &&
    !slide.jump &&
    !slide.takeaway &&
    !slide.claims?.length &&
    !slide.description &&
    t.rows.length <= 12 &&
    t.headers.length <= 12
  ) {
    const { tableData, layout, ...rest } = slide;
    return {
      ...rest,
      type: 'exhibit',
      exhibit: {
        version: 1,
        blocks: [
          {
            kind: 'table',
            headers: t.headers,
            rows: t.rows.map((row) => row.map(String)),
            columnWidths: t.columnWidths,
          },
        ],
      },
    };
  }
  return reflowOriginal(slide);
}

export function layoutTargets(error: unknown) {
  if (error instanceof SlideProblem) return error.code === 'SLIDE_LAYOUT' ? error.affected : [];
  if (
    !(error instanceof Error) ||
    !/needs more room|no clear route|pagination exceeds|break long words/i.test(error.message)
  )
    return [];
  if (/needs more room for (?:preceding content|Brand|Footer|Navigation)\./i.test(error.message)) return [];
  const n = Number(error.message.match(/^Slide (\d+)/)?.[1]);
  return n ? [n] : [];
}

export function recoverLayout(story: Story, targets: number[], repairs: string[]) {
  const slides = story.slides.slice();
  const allowExhibit = capabilities.regions && !slides.some((s) => s.type === 'image');
  let changed = false;
  for (const n of new Set(targets)) {
    if (!slides[n - 1]) continue;
    const next = narrow(slides[n - 1], allowExhibit);
    if (!next) continue;
    const required = story.intent?.[n - 1]?.visible;
    if (required?.length) {
      const visible = (frame: typeof next) =>
        JSON.stringify({ ...frame, speakerNotes: undefined }).toLowerCase();
      const before = visible(slides[n - 1]),
        after = visible(next);
      if (
        required.some((value) => before.includes(value.toLowerCase()) && !after.includes(value.toLowerCase()))
      )
        continue;
    }
    repairs.push(
      'Slide ' +
        n +
        ' · ' +
        (next.type !== slides[n - 1].type
          ? 'Expanded the native table to full width.'
          : 'Moved supporting detail into speaker notes.'),
    );
    slides[n - 1] = next;
    changed = true;
  }
  if (changed) return { ...story, slides };
}

// Reuse the existing connected graph renderer for long processes. Its folded
// layout can keep explicit paths together where the step renderer cannot.
function processGraph(s: Frame): Frame | undefined {
  const flow = s.processData;
  if (
    !flow ||
    flow.lanes ||
    flow.showArrows === false ||
    flow.steps.length < 2 ||
    flow.steps.length > 24 ||
    flow.steps.some((step) => step.lane) ||
    s.mermaid ||
    s.content ||
    s.claims?.length ||
    s.takeaway ||
    s.jump ||
    s.chartLinks?.length
  )
    return;
  const { processData, layout, ...rest } = s;
  const edges =
    flow.edges ??
    flow.steps.slice(1).map((step, i) => ({
      from: flow.steps[i].number,
      to: step.number,
      label: undefined,
    }));
  return {
    ...rest,
    numberedProcess: flow.showNumbers !== false,
    type: 'exhibit',
    exhibit: {
      version: 1,
      blocks: [
        {
          kind: 'graph',
          nodes: flow.steps.map((step) => ({
            id: 'n' + step.number,
            label: step.title,
            detail:
              [flow.showNumbers === false ? undefined : 'Step ' + step.number, step.description]
                .filter(Boolean)
                .join(' · ') || undefined,
            role:
              step.kind ??
              (edges.filter((edge) => edge.from === step.number).length > 1 ? 'decision' : undefined),
            icon: step.icon,
          })),
          edges: edges.map((edge) => ({
            from: 'n' + edge.from,
            to: 'n' + edge.to,
            label: edge.label || undefined,
          })),
        },
      ],
    },
  };
}

// Last lossless local attempt. Leave semantic checks, references, native
// connectors and speaker notes intact. Never flatten data or decision paths.
export function simplifyLayout(story: Story, targets: number[], tried: Set<number>, repairs: string[]) {
  const slides = story.slides.slice();
  const font = fontFor(story.font);
  let changed = false;
  for (const n of targets) {
    const s = slides[n - 1];
    if (!s || tried.has(n) || tried.size >= 8 || s.capture || s.imagePrompt || s.revisionGuide) continue;
    tried.add(n);
    if (
      (s.type === 'two-column' && s.leftContent && s.rightContent && !s.content && !s.exhibit) ||
      (s.type === 'content' && s.content && s.layout !== 'full')
    ) {
      const { leftContent, rightContent, ...rest } = s;
      const content = s.content ?? [leftContent, rightContent].join('\n\n');
      if (!fitsFullBody(s, content, font)) continue;
      slides[n - 1] = { ...rest, type: 'content', layout: 'full', content };
    } else if (
      s.exhibit &&
      (s.exhibit.weights ||
        (s.exhibit.layout && s.exhibit.layout !== 'auto') ||
        s.exhibit.blocks.some((b) => b.kind === 'graph' && b.direction))
    ) {
      // Let the native layout solver use all available space and both axes.
      const exhibit = structuredClone(s.exhibit);
      delete exhibit.weights;
      exhibit.layout = 'auto';
      for (const block of exhibit.blocks) if (block.kind === 'graph') delete block.direction;
      slides[n - 1] = { ...s, exhibit };
    } else if (s.type === 'process' && s.processData) {
      if (s.mermaid) continue;
      const orientation = s.processData.orientation === 'vertical' ? 'horizontal' : 'vertical';
      // Switching the entire deck to exhibit mode would change its canvas.
      const canConvert =
        capabilities.graphs &&
        !slides.some((p) => p.type === 'image') &&
        slides.some((p, i) => i !== n - 1 && p.type !== 'exhibit');
      slides[n - 1] = (canConvert && processGraph(s)) || {
        ...s,
        processData: { ...s.processData, orientation },
      };
    } else continue;
    changed = true;
    repairs.push(
      'Slide ' +
        n +
        (slides[n - 1].type === 'content'
          ? ' · Fit the complete copy in a full-width editable text box.'
          : ' · Retried the native layout with the same labels and connections.'),
    );
  }
  if (changed) return { ...story, slides };
}

// Try each affected slide at most once, before paying for images or writing
// files. Structural errors (including missing branches) go back to the author.
export function preflight(input: Story, autoCorrect = false, allowTextHints = false) {
  input = { ...input, alternates: new Map() };
  const hints = new Set<number>();
  const splits = new Map<number, number>();
  // Reuse the exported partition before checking exact page counts. A
  // replacement can switch to another slide type or become a protected hold.
  if (allowTextHints && (input.revisionPageCount || input.revisionRange || input.workflowLayouts?.length) && !input.legacyPagination && capabilities.graphs) {
    for (const [n, mode] of input.workflowLayouts ?? []) {
      const slide = input.slides[n-1];
      if (!slide || slide.revisionGuide || slide.capture || mode === 'compact') continue;
      input.alternates!.set(n, mode);
    }
    for (const [n, limit] of input.workflowLimits ?? []) {
      const s = input.slides[n - 1];
      if (!s || ![4, 5, 6].includes(limit) || s.revisionGuide || s.capture || s.exhibit?.required?.length) continue;
      if (s.processData?.edges || s.swimlaneData?.edges ||
          (Array.isArray(s.exhibit?.blocks) && s.exhibit.blocks.some(b => b.kind === 'graph')))
        splits.set(n, limit);
    }
  }
  for (const [n, mode] of input.diagramTrials ?? []) {
    input.alternates!.set(n, mode);
    splits.delete(n);
  }
  const repairs: string[] = [];
  const correctedIssues: string[] = [];
  let story = resolveFigures(input, autoCorrect ? repairs : undefined, correctedIssues);
  if (autoCorrect && !story.figures?.length && !story.evidenceMap?.length) {
    story = repairTables(story, repairs, correctedIssues);
    const edits: Assessment['edits'] = [];
    story.slides.forEach((s, i) => {
      if (s.type !== 'stats' || !Array.isArray(s.stats) || !Array.isArray(s.claims)) return;
      s.claims.forEach((c, claim) => {
        if (c?.status !== 'calculated' || c.decimals == null || c.value == null || !Array.isArray(c.inputs))
          return;
        const computed = claimValue(c);
        const stat = s.stats!.findIndex((v) => v?.label === c.label);
        if (stat >= 0 && computed != null && Math.abs(computed - c.value) > 0.5 * 10 ** -c.decimals + 1e-10)
          edits.push({ op: 'recalculate', slide: i + 1, claim, stat });
      });
    });
    for (const edit of edits) {
      try {
        const result = applyReviewEdits(story, [edit]);
        story = result.story;
        repairs.push(...result.repairs);
        correctedIssues.push(...result.repairs);
      } catch {
        /* Ambiguous changes remain visible to the content validator. */
      }
    }
  }
  const tried = new Set<number>(),
    simplified = new Set<number>();
  for (;;) {
    try {
      const plan = storyboard(story, false, hints, splits);
      return { story, plan, repairs, correctedIssues, hints, splits, simplified };
    } catch (error) {
      const affected = layoutTargets(error);
      if (affected.some(n => story.diagramTrials?.has(n))) throw error;
      if (!capabilities.repair || !affected.length) throw error;
      // Keep scoped edits native. Reflow all affected sources before the
      // correction turn, without discarding saved splits or using text hints.
      if (story.revisionPartCounts && error instanceof SlideProblem && error.field === 'pagination') {
        const targets = affected.filter(n => !tried.has(n) &&
          ['table', 'icon-grid', 'process'].includes(story.slides[n-1]?.type));
        targets.forEach(n => tried.add(n));
        const revised = (targets.length && recoverLayout(story, targets, repairs)) ||
          simplifyLayout(story, affected.filter(n => story.slides[n-1]?.type === 'content'), simplified, repairs);
        if (!revised) throw error;
        story = revised;
        continue;
      }
      if (splits.size && error instanceof SlideProblem && error.field === 'pagination' &&
          retryWorkflow(story, affected, splits, hints, error)) continue;
      const targets = affected.filter((n) => !tried.has(n));
      if (targets.length && tried.size < 8) {
        targets.forEach((n) => tried.add(n));
        const revised = recoverLayout(story, targets, repairs);
        if (revised) {
          story = revised;
          continue;
        }
      }
      const simpler = allowTextHints && simplifyLayout(story, affected, simplified, repairs);
      if (simpler) {
        story = simpler;
        continue;
      }
      if (allowTextHints && retryWorkflow(story,affected,splits,hints,error)) continue;
      if (!allowTextHints || !addHints(story, hints, affected)) throw error;
    }
  }
}
