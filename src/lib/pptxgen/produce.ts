import { flagged, warningIssue } from './data-warning';
import { initialDraft } from './private-draft';
import { alternatives, visualGaps } from './alternatives';
import { eligible, requiresNative } from './workflow-fallback';
import { retryWorkflow, graphOf } from './workflow-pages';
import { spacingConcerns } from './flow-shapes';
import { drawingKey, renderMermaidSlides, type DiagramArt } from './mermaid-art';
import { preflight, layoutTargets, recoverLayout, simplifyLayout } from './preflight';
import { addHints, missingVisual, pageLayoutProblem } from './text-hint';
import { SlideProblem } from './problem';
import { capabilities } from './features';
import { routeQuality, sharedExchanges, unclearBranches } from './routing';
import { manifest } from './manifest';
import { conclude, designPending } from './policy';
import { canvas, compose, mastersFor } from './exhibits';
import { createHash } from 'node:crypto';
import Pptx from 'pptxgenjs';
import { storyboard, type Story, type Frame } from './storyboard';
import { renderFrame, type Asset } from './composition';
import { finishNative } from './native';
import { reviewExport } from './critic';

import { reviewCandidate, type ReviewOptions } from './review-agent';

export interface ProductionOptions {
  allowTextHints?: boolean;
  reviewer?: ReviewOptions;
  signal?: AbortSignal;
  convert?: (b: Buffer) => Promise<Buffer>;
  image?: (slide: Frame) => Promise<Buffer | undefined>;
}
export type Candidate = {
  revisedSlides?: Frame[];
  resolvedFigures?: Story['figures'];
  buffer: Buffer;
  pdf?: Buffer;
  review: import('@/types/pptx-gen').PresentationReview;
  plan: ReturnType<typeof storyboard>;
};

export async function produce(story: Story, options: ProductionOptions = {}): Promise<Candidate> {
  if (story.designLibrary && !story.accentColor && !story.palette?.length)
    story={...story,accentColor:story.designLibrary.pack.tokens.accent};
  // Reuse slide images across correction cycles. Register only the final candidate.
  const drawings = new Map<string, DiagramArt>();
  const images = new Map<number, Buffer | undefined>();
  const build = async (input: Story, revisionSignal?:AbortSignal):Promise<Candidate> => {
    revisionSignal?.throwIfAborted();
    options.signal?.throwIfAborted();
    const prepared = preflight({ ...input, assessAlternatives: !!options.reviewer },
      options.reviewer?.autoCorrect, options.allowTextHints);
    const { hints, splits } = prepared;
    let result: Candidate;
    const summaryOnly = new Set<number>();
    const reflowed = new Set<number>();
    const rerouted = new Set<number>();
    let plan: Candidate['plan'] | undefined = prepared.plan;
    for (;;) {
      try {
        plan ??= storyboard(prepared.story, false, hints, splits);
        result = await buildCandidate(prepared.story, {...options,signal:revisionSignal??options.signal}, images, drawings, plan, hints, splits);
        if (options.allowTextHints && capabilities.repair) {
          const problem = pageLayoutProblem(result.review.issues, result.plan.pages);
          if (problem) throw problem;
          for (const p of result.plan.pages) {
            const n = p.sourceIndex! + 1;
            if (!p.diagram || p.workflowPart || p.workflowFallback || prepared.story.alternates?.has(n) ||
                (prepared.story.alternates?.size ?? 0) >= 8 ||
                requiresNative(input.request ?? '') || input.brief?.canvas === 'standard') continue;
            const graph = graphOf(p);
            if (graph && eligible(prepared.story,p,graph) && sharedExchanges(p.diagram.wires) >= 2)
              throw new SlideProblem('SLIDE_LAYOUT', n, 'geometry', 'Separate two-way exchange paths.');
          }
        }
        break;
      } catch (error) {
        options.signal?.throwIfAborted();
        revisionSignal?.throwIfAborted();
        const targets = layoutTargets(error);
        if (targets.some(n => input.diagramTrials?.has(n))) throw error;
        if (!capabilities.repair || !targets.length) throw error;
        if (splits.size && error instanceof SlideProblem && error.field === 'pagination' &&
            retryWorkflow(prepared.story, targets, splits, hints, error)) {
          plan = undefined;
          continue;
        }
        if (error instanceof SlideProblem && error.field === 'geometry') {
          const tables = targets.filter(n => hints.has(n) && !summaryOnly.has(n) &&
            plan?.pages.some(p => p.sourceIndex === n - 1 && p.revisionGuide && p.type === 'table'));
          if (tables.length) {
            for (const n of tables) {
              summaryOnly.add(n);
              prepared.repairs.push('Slide ' + n + ' · Replaced a crowded fallback table with editable text.');
            }
            prepared.story = { ...prepared.story, summaryOnly };
            plan = undefined;
            continue;
          }
          const slides = prepared.story.slides.slice();
          let changed = false;
          for (const n of targets) {
            const slide = slides[n-1];
            if (!slide || splits.has(n) || rerouted.has(n)) continue;
            const graph = slide.exhibit?.blocks.flatMap((b,i) => b.kind === 'graph' && b.nodes.length >= 4 ? [i] : []);
            if (graph?.length) {
              slides[n-1] = { ...slide, reviewStyle: { ...slide.reviewStyle, foldGraph: graph } };
            } else if (slide.processData && !slide.processData.orientation) {
              slides[n-1] = { ...slide, processData: { ...slide.processData, orientation: 'vertical' } };
            } else continue;
            rerouted.add(n);
            changed = true;
            prepared.repairs.push('Slide ' + n + ' · Rerouted diagram after rendered geometry check.');
          }
          if (changed) {
            prepared.story = {...prepared.story, slides};
            plan = undefined;
            continue;
          }
        }
        if (targets.some(n => prepared.story.alternates?.has(n)) &&
          retryWorkflow(prepared.story,targets,splits,hints,error)) {
          plan = undefined;
          continue;
        }
        const fresh = targets.filter(n => !reflowed.has(n));
        fresh.forEach(n => reflowed.add(n));
        const recovered = (fresh.length && recoverLayout(prepared.story, fresh, prepared.repairs)) ||
          (options.allowTextHints && simplifyLayout(prepared.story, targets, prepared.simplified, prepared.repairs));
        if (recovered) {
          prepared.story = recovered;
        } else if (!options.allowTextHints ||
          (!retryWorkflow(prepared.story,targets,splits,hints,error) && !addHints(prepared.story, hints, targets))) throw error;
        plan = undefined;
      }
    }
    for (const n of hints) prepared.repairs.push('Slide ' + n + ' · Used an editable fallback after layout retries.');
    result.review.correctedIssues = prepared.correctedIssues;
    result.review.repairs.unshift(...prepared.repairs);
    result.revisedSlides=prepared.story.slides;
    result.resolvedFigures=prepared.story.figures;
    return result;
  };
  const original = await initialDraft(story, options.reviewer?.privateDraft, () => build(story), {drawings, images});
  options.signal?.throwIfAborted();
  const preparedStory = {...story,figures:original.resolvedFigures,slides:original.revisedSlides!};
  if (!options.reviewer) return original;
  // Reuse the selected physical layout. Never restart a remote converter or
  // image generator to add a review warning or isolate a disputed statement.
  const recoverHeld: NonNullable<ReviewOptions['recoverHeld']> = async (input, selected, ids, signal) => {
    const parts = new Map<number,number>();
    const issues = selected.plan.issues.filter(issue => {
      const n = Number(/^Page (\d+)/.exec(issue)?.[1]);
      return !n || !ids.includes((selected.plan.pages[n-1]?.sourceIndex ?? n-1) + 1);
    });
    const pages = selected.plan.pages.map((frame, i) => {
      const sourceIndex = frame.sourceIndex ?? i;
      const id = sourceIndex + 1;
      if (!ids.includes(id)) return structuredClone(frame);
      const held = input.slides[sourceIndex];
      if (held.unverifiedData) return flagged(structuredClone(frame));
      const count = input.heldPageCounts?.get(id);
      if (!count || held.title !== 'Verification required' || !held.revisionGuide || held.speakerNotes)
        throw Error('Invalid evidence hold.');
      const part = (parts.get(id) ?? 0) + 1;
      parts.set(id, part);
      issues.push('Page ' + (i+1) + ' uses a fallback. Unverified details were withheld.');
      return { ...held, sourceIndex, title: held.title + (count > 1 ? '  ('+part+'/'+count+')' : '') };
    });
    const plan = { ...selected.plan, pages, issues, repairs: [...selected.plan.repairs],
      warnings: [...selected.plan.warnings] };
    const result = await buildCandidate(input, { signal }, images, drawings, plan, new Set(), new Map(), true);
    return {...result, revisedSlides:input.slides};
  };
  return reviewCandidate(preparedStory, original, { ...options.reviewer, recoverHeld }, build,
    options.signal ?? new AbortController().signal);
}

async function buildCandidate(story: Story, options: ProductionOptions, images: Map<number, Buffer | undefined>, drawings: Map<string, DiagramArt>, initial:Candidate["plan"], hints: ReadonlySet<number>, splits: ReadonlyMap<number,number>, structureOnly = false) {
  const started = Date.now();
  const signal = options.signal ?? new AbortController().signal;
  const repairs: string[] = [];
  const attempts: NonNullable<import('@/types/pptx-gen').PresentationReview['attempts']> = [];
  let affected: Set<number> | undefined;
  async function attempt(compact: boolean) {
    signal.throwIfAborted();
    const plan = compact ? storyboard(story, true, hints, splits) : initial;
    const hasExhibits = plan.pages.some((page) => page.exhibit);
    if (hasExhibits && !capabilities.regions) throw Error('Exhibit rendering is disabled.');
    if (hasExhibits && plan.pages.some((page) => page.type === 'image'))
      throw Error('Use local editable blocks for exhibit decks.');
    for (const page of plan.pages) {
      if (
        !capabilities.icons &&
        !page.replaceableIcons &&
        (page.swimlaneData ?? page.processData)?.steps.some((step) => step.icon)
      )
        throw Error('Native icons are disabled.');
      for (const block of page.exhibit?.blocks ?? []) {
        if (!capabilities.graphs && block.kind === 'graph')
          throw Error('Exhibit graph rendering is disabled.');
        if (
          !capabilities.icons &&
          (block.kind === 'graph'
            ? block.nodes.some((n) => n.icon)
            : 'items' in block && block.items.some((v) => v.icon))
        )
          throw Error('Native icons are disabled.');
      }
    }
    try {
      await renderMermaidSlides(plan.pages, drawings, signal, story);
    } catch (error) {
      signal.throwIfAborted();
      const failed = plan.pages.find(p => p.workflowFallback === 'vector' &&
        (error instanceof SlideProblem ? p.sourceIndex! + 1 === error.slide : !drawings.has(drawingKey(p))));
      if (!failed) throw error;
      throw new SlideProblem('SLIDE_LAYOUT',failed.sourceIndex! + 1,'workflow','Choose a compact native workflow.');
    }
    const deck = new Pptx();
    deck.layout = canvas(story).layout;
    if (plan.pages.some((p) => p.exhibit)) mastersFor(deck, story, plan.font);
    deck.title = story.title;
    deck.author = story.organizationName || 'AI Assistant';
    deck.subject = story.brief?.decision || story.title;
    deck.theme = { headFontFace: plan.font, bodyFontFace: plan.font };
    const assets: Asset[][] = [];
    for (let [i, frame] of plan.pages.entries()) {
      signal.throwIfAborted();
      assets.push([]);
      const key = frame.sourceIndex ?? i;
      if (frame.type === 'image' && !images.has(key)) images.set(key, await options.image?.(frame));
      if (frame.type === 'image' && !images.get(key)) {
        if(options.allowTextHints){
          const replacement=missingVisual(story,frame);
          plan.pages[i]=replacement;
          frame=replacement;
          if (!replacement.substitution)
            plan.issues.push('Page '+(i+1)+' uses a fallback. The illustration was unavailable.');
        }else{
          frame.type = 'content';
          frame.content = frame.content || (!frame.description ? frame.title : '');
        }
        plan.warnings.push('Slide ' + (i + 1) + ' used text because no image was available.');
      }
      try {
        if (frame.exhibit)
          await compose(
            deck,
            story,
            frame,
            plan.font,
            i + 1,
            plan.pages.length,
            compact && (!affected || affected.has(key)),
            signal,
          );
        else {
          const flowPoints = await renderFrame(
            deck,
            story,
            frame,
            plan.font,
            i + 1,
            plan.pages.length,
            assets[i],
            compact,
            images.get(key),
            frame.type === 'mermaid' ? drawings.get(drawingKey(frame)) : undefined,
          );
          if (flowPoints !== undefined && flowPoints < 10)
            plan.issues.push('Page '+(i+1)+' · Flowchart labels are too small. Split the workflow or use editable decision paths.');
        }
        if (frame.workflowFallback === 'vector') {
          const plotted = drawings.get(drawingKey(frame))?.plottedSource;
          if (plotted) plan.pages[i] = {...frame, mermaid:plotted};
        }
      } catch (e) {
        if (e instanceof SlideProblem) throw e;
        if (e instanceof Error) {
          // Composition uses physical page numbers, repairs address authored slides.
          const message = e.message.replace(/^Slide \d+ (?:· )?/, '');
          throw Error('Slide ' + (key + 1) + ' · ' + message);
        }
        throw e;
      }
    }
    const buffer = finishNative(
      Buffer.from((await deck.write({ outputType: 'nodebuffer' })) as ArrayBuffer),
      assets,
      plan.pages,
      story,
    );
    const digest = createHash('sha256').update(buffer).digest('hex');
    const { review, pdf, structure, renderer } = await reviewExport(buffer, plan.pages, signal, options.convert, structureOnly);
    if (structureOnly && (structure.length || renderer?.failure !== 'SAFETY_REBUILD'))
      throw Error('Unsafe hold mapping.');
    signal.throwIfAborted();
    review.digest = digest;
    review.manifest = manifest(buffer, plan.pages, story.designLibrary?.pack);
    const changes = alternatives(story, plan.pages, review);
    if (changes.length) review.alternatives = changes;
    if (changes.length || plan.pages.some(p => p.revisionGuide))
      plan.issues.push(...visualGaps(story.request ?? '',plan.pages,review));
    for (const change of changes) {
      if (change.blocked) plan.issues.push('Page ' + change.page + ' · ' + change.blocked);
      if (!options.reviewer || change.blocked)
        plan.issues.push('Page ' + change.page + ' uses a fallback. Review the alternative before publication.');
    }
    review.production = {
      version: 1,
      mode: story.brief?.mode ?? (story.brief?.purpose === 'training' ? 'workshop' : 'reading'),
      pages: plan.pages.length,
      components: review.manifest!.reduce((a, v) => a + v.regions.length, 0),
      elapsedMs: Date.now() - started,
      renderer,
      pdfDigest: pdf ? createHash('sha256').update(pdf).digest('hex') : undefined,
    };
    for (const [i, f] of plan.pages.entries())
      if (f.placement?.rejected.length)
        plan.repairs.push(
          'Slide ' + (i + 1) + ' · Selected ' + f.placement.layout + ' after measuring alternatives.',
        );
    if (
      plan.pages.length >= 5 &&
      plan.pages.every(
        (f) =>
          f.exhibit?.role !== 'comparison' &&
          f.placement?.layout &&
          f.placement.layout === plan.pages[0].placement?.layout,
      ) &&
      new Set(plan.pages.map((f) => f.exhibit?.blocks[0].kind)).size > 2
    )
      plan.warnings.push('Check repeated layout across different topics.');

    plan.pages.forEach((p,i) => {
      if (!p.diagram?.wires.length) return;
      for (const warning of spacingConcerns(p.diagram)) plan.warnings.push('Page ' + (i + 1) + ' · ' + warning);
      const score = routeQuality(p.diagram.wires);
      if (score.ambiguous) plan.issues.push('Page ' + (i+1) + ' · ' + unclearBranches);
      if (score.crossings) plan.warnings.push('Page '+(i+1)+' · Inspect crossing paths for ambiguous branches and arrow endpoints.');
    });
    if (!options.reviewer) plan.issues.push(...plan.dataChecks);
    const flaggedPages = plan.pages.flatMap((frame, i) => frame.unverifiedData ? [i+1] : []);
    if (flaggedPages.length) {
      review.dataWarnings = flaggedPages;
      for (const page of flaggedPages)
        plan.issues.push(warningIssue(page));
    }
    if (plan.issues.length) {
      review.passed = false;
      review.verified = 'draft';
      review.issues.push(...plan.issues);
    }

    review.brief = plan.brief;
    conclude(review, structure, !!pdf, plan.issues);
    review.outline = plan.pages.map((p) => ({
      title: p.title,
      type: p.type,
      sourceSlide: (p.sourceIndex ?? 0) + 1,
    }));
    review.warnings.push(...plan.warnings);
    review.repairs = [...new Set([...repairs, ...plan.repairs])];
    attempts.push({
      digest: review.digest,
      passed: review.passed,
      issues: [...review.issues],
      verified: review.verified,
    });
    review.attempts = attempts;
    return { buffer, review, pdf, plan };
  }
  // Never retry a generative image operation or a write to the document store.

  if (structureOnly) return attempt(false);
  let first;
  try {
    first = await attempt(false);
  } catch (error) {
    if (!capabilities.repair || !(error instanceof Error && (error.message.includes('needs more room') ||
        (error instanceof SlideProblem && error.phase === 'render' && error.code === 'SLIDE_LAYOUT'))))
      throw error;
    repairs.push('Reflowed crowded text.');
    try {
      return await attempt(true);
    } catch (retry) {
      signal.throwIfAborted();
      // Extra pages can exceed the cap. Preserve the original slide and object.
      if (retry instanceof Error && retry.message.includes('pagination exceeds')) throw error;
      if (error instanceof SlideProblem && retry instanceof SlideProblem &&
          error.code === 'SLIDE_LAYOUT' && retry.code === error.code && error.slide !== retry.slide) {
        throw new SlideProblem(error.code, error.slide, error.field,
          error.advice + ' Also check slide ' + retry.slide + ' ' + retry.field + '.',
          'render', [...new Set([...error.affected, ...retry.affected])]);
      }
      throw retry;
    }
  }
  const fixable = first.review.issues.filter((v) =>
    /overlap|outside|clipped|placement|intersects|beyond|spillover|boundary|missing rendered text/i.test(v),
  );
  if (
    capabilities.repair &&
    !first.review.passed &&
    fixable.length &&
    first.review.issues.every(issue => fixable.includes(issue) || first.plan.issues.includes(issue) || issue === designPending)
  ) {
    affected = new Set(
      fixable.map((v) => first.plan.pages[Number(/^Slide (\d+)/.exec(v)?.[1]) - 1]?.sourceIndex ?? -1),
    );
    repairs.push('Re-rendered with additional spacing after review.');
    const next = await attempt(true).catch((err) => {
      signal.throwIfAborted();
      if (err instanceof Error && err.message.includes('pagination exceeds')) return first;
      throw err;
    });
    if (next.review.digest === first.review.digest) return first;
    if (
      next.review.passed ||
      (next.review.issues.length < first.review.issues.length &&
        next.review.issues.every((issue) => first.review.issues.includes(issue)))
    )
      return next;
  }
  return first;
}
