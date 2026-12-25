import { applyReviewEdits, type Assessment } from './review-edits';
import { repairTables } from './calculated-claims';
import { claimValue } from './decision';
import { capabilities } from './features';
import { resolveFigures } from './figures';
import { SlideProblem } from './problem';
import { storyboard, type Frame, type Story } from './storyboard';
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
  if (!(error instanceof Error) || !/needs more room|no clear route|pagination exceeds|break long words/i.test(error.message))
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
    const required = story.intent?.[n-1]?.visible;
    if (required?.length) {
      const visible = (frame: typeof next) => JSON.stringify({...frame,speakerNotes:undefined}).toLowerCase();
      const before = visible(slides[n-1]), after = visible(next);
      if (required.some(value => before.includes(value.toLowerCase()) && !after.includes(value.toLowerCase()))) continue;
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

// Try each affected slide at most once, before paying for images or writing
// files. Structural errors (including missing branches) go back to the author.
export function preflight(input: Story, autoCorrect = false, allowTextHints = false) {
  const hints = new Set<number>();
  const repairs: string[] = [];
  const correctedIssues: string[] = [];
  let story = resolveFigures(input, autoCorrect ? repairs : undefined, correctedIssues);
  if (autoCorrect && !story.figures?.length && !story.evidenceMap?.length) {
    story=repairTables(story,repairs,correctedIssues);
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
  const tried = new Set<number>();
  for (;;) {
    try {
      const plan = storyboard(story, false, hints);
      return { story, plan, repairs, correctedIssues, hints };
    } catch (error) {
      const affected = layoutTargets(error);
      if (!capabilities.repair || !affected.length) throw error;
      const targets = affected.filter(n => !tried.has(n));
      if (targets.length && tried.size < 8) {
        targets.forEach(n => tried.add(n));
        const revised = recoverLayout(story, targets, repairs);
        if (revised) {
          story = revised;
          continue;
        }
      }
      if (!allowTextHints || !addHints(story, hints, affected)) throw error;
    }
  }
}
