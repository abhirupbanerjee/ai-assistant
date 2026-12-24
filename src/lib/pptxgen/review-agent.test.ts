import { checkTaskQuality } from '../agent/checker';
import test from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { createHash } from 'node:crypto';
import { reviewBudget, chooseReviewer, presentationReviewer, visualBackup } from './reviewer-model';
import { reviewCandidate, type ReviewOptions } from './review-agent';
import { applyReviewEdits, reviewResponse } from './review-edits';
import type { Candidate } from './produce';
import type { Story } from './storyboard';
import { designPending, releasable } from './policy';

test('presentation overrides stay fixed, fallback follows admin preference then priced order', () => {
  const list = [
    { id: 'low', priced: true },
    { id: 'preferred', priced: true },
    { id: 'unpriced', priced: false },
  ];
  assert.equal(chooseReviewer(list, '', 'preferred')?.id, 'preferred');
  assert.equal(chooseReviewer(list, '', 'preferred', 'preferred')?.id, 'low');
  assert.equal(chooseReviewer(list, 'low', 'preferred')?.id, 'low');
  assert.equal(chooseReviewer(list, 'low', 'preferred', 'low', true), undefined);
  assert.equal(chooseReviewer(list, 'gone', 'preferred'), undefined);
  assert.equal(chooseReviewer(list, '', 'preferred', 'provider/preferred', true)?.id, 'low');
  assert.equal(chooseReviewer(list, '', 'gone')?.id, 'low');
  assert.equal(chooseReviewer(list.slice(-1), '', null), undefined);
  assert.equal(chooseReviewer(list.slice(-1), '', 'unpriced')?.id, 'unpriced');
  assert.equal(chooseReviewer(list.slice(0, 1), '', null, 'low', true), undefined);
  assert.equal(presentationReviewer({ reviewEnabled: false }), undefined);
  assert.equal(presentationReviewer({})?.autoCorrect, true);
  assert.equal(presentationReviewer({ autoCorrect: false })?.autoCorrect, false);
});

const story: Story = {
  title: 'Deck',
  slides: [{ type: 'title', title: 'Trial', capture: Buffer.from('private'), imagePrompt: 'hidden' }],
};
const heading = { op: 'heading', slide: 1, title: 'TRIAL' } as const;
const clean = { checkedPages: [1], issues: [], edits: [] };
const repair = {
  checkedPages: [1],
  issues: [{ kind: 'format', message: 'Required uppercase heading missing', page: 1 }],
  edits: [heading],
};
const options = (complete: ReviewOptions['complete']): ReviewOptions => ({
  resolve: async () => ({ id: 'model-from-catalog', maxInputTokens: 64000, maxOutputTokens: 4096 }),
  complete,
  autoCorrect: true,
});
const answer = (response: unknown) => ({ content: JSON.stringify(response), tokens_used: 15 });
const signal = new AbortController().signal;
const unexpected = async (): Promise<never> => {
  throw Error('unexpected operation');
};

async function candidate(title = 'Trial', count = 1): Promise<Candidate> {
  const buffer = Buffer.from(title);
  const doc = new PDFDocument({ size: [320, 180] });
  const parts: Buffer[] = [];
  const pdf = new Promise<Buffer>((resolve, reject) => {
    doc
      .on('data', (b) => parts.push(b))
      .on('end', () => resolve(Buffer.concat(parts)))
      .on('error', reject);
  });
  for (let i = 0; i < count; i++) {
    if (i) doc.addPage();
    doc.rect(10, 10, 30, 30).fill('black');
  }
  doc.end();
  return {
    buffer,
    pdf: await pdf,
    plan: {
      pages: Array.from({ length: count }, () => ({ type: 'title', title, sourceIndex: 0 })),
    } as Candidate['plan'],
    review: {
      digest: createHash('sha256').update(buffer).digest('hex'),
      pages: count,
      passed: false,
      verified: 'draft',
      issues: [designPending],
      warnings: [],
      repairs: [],
      brief: { reviewRequired: true, purpose: 'review', decision: 'Test', audience: 'Team' },
      checks: {
        design: 'unavailable',
        layout: 'passed',
        content: 'passed',
        editability: 'passed',
        render: 'passed',
      },
    },
  };
}

test('one validated edit, complete re-render and recheck bound to released bytes', async () => {
  let rounds = 0;
  const original = await candidate();
  const result = await reviewCandidate(
    story,
    original,
    options(async (model, input) => {
      assert.equal(model.id, 'model-from-catalog');
      assert.ok(input.images[0].startsWith('/9j/'));
      assert.doesNotMatch(input.data, /capture|hidden/);
      if (++rounds === 1) return answer(repair);
      assert.match(input.system, /Verification only/);
      assert.match(input.data, /TRIAL/);
      return answer(clean);
    }),
    (s) => candidate(s.slides[0].title),
    signal,
  );
  const r = result.review;
  assert.equal(result.buffer.toString(), 'TRIAL');
  assert.equal(story.slides[0].title, 'Trial');
  assert.equal(r.finalReview?.calls, 2);
  assert.equal(r.finalReview?.tokens, 30);
  assert.equal(r.finalReview?.corrections.length, 1);
  assert.ok(releasable(r, r.digest));
  assert.ok(!releasable(r, original.review.digest));
  assert.ok(!releasable({ ...r, finalReview: undefined }, r.digest));
  assert.ok(!releasable({ ...r, finalReview: { ...r.finalReview!, pages: 2 } }, r.digest));
});

test('all image batches are covered and retain the full deck context', async () => {
  const sizes: number[] = [];
  const result = await reviewCandidate(
    story,
    await candidate('Trial', 11),
    options(async (_, input) => {
      sizes.push(input.images.length);
      assert.match(input.data, /Trial/);
      return answer({
        ...clean,
        checkedPages: Array.from({ length: input.images.length }, (_, i) => (sizes.length - 1) * 5 + i + 1),
      });
    }),
    unexpected,
    signal,
  );
  assert.deepEqual(sizes, [5, 5, 1]);
  assert.equal(result.review.finalReview?.pages, 11);
  assert.ok(result.review.passed);
});

test('unavailable, malformed, incomplete or unsafe reviews always keep the original draft', async () => {
  for (const reviewer of [
    { ...options(unexpected), resolve: async () => undefined },
    options(async () => ({ content: 'invalid', tokens_used: 1 })),
    options(async () => answer({ ...clean, checkedPages: [2] })),
    options(async () => answer({ ...repair, edits: [{ ...heading, title: 'Invented' }] })),
    options(async () => answer({ ...repair, edits: [{ ...heading, slide: 2 }] })),
    options(async () => answer({ ...repair, edits: [{ op: 'replace', slide: 1 }] })),
  ]) {
    const original = await candidate();
    let rebuilds = 0;
    const result = await reviewCandidate(
      story,
      original,
      reviewer,
      async () => {
        rebuilds++;
        return candidate('wrong');
      },
      signal,
    );
    assert.equal(result, original);
    assert.equal(result.review.verified, 'draft');
    assert.equal(rebuilds, 0);
  }
});

test('failed recheck or failed technical validation rolls back, review-only retains issues', async () => {
  for (const mode of ['technical', 'recheck', 'review-only']) {
    const original = await candidate();
    let calls = 0,
      builds = 0;
    const reviewer = options(async () =>
      answer(++calls === 1 && mode !== 'review-only' ? repair : { ...repair, edits: [] }),
    );
    reviewer.autoCorrect = mode !== 'review-only';
    const result = await reviewCandidate(
      story,
      original,
      reviewer,
      async () => {
        builds++;
        const next = await candidate('TRIAL');
        if (mode === 'technical') next.review.issues.push('overlap');
        return next;
      },
      signal,
    );
    assert.equal(result, original);
    assert.equal(result.review.finalReview?.status, 'failed');
    assert.equal(result.review.finalReview?.corrections.length, 0);
    assert.match(result.review.issues[0], /Required uppercase heading missing/);
    assert.equal(builds, mode === 'review-only' ? 0 : 1);
    assert.equal(calls, mode === 'recheck' ? 2 : 1);
  }
});

test('a clean review cannot override technical failures or cancellation', async () => {
  const original = await candidate();
  original.review.checks!.layout = 'failed';
  const result = await reviewCandidate(
    story,
    original,
    options(async () => answer(clean)),
    unexpected,
    signal,
  );
  assert.ok(!result.review.passed);
  await assert.rejects(
    reviewCandidate(story, original, options(unexpected), unexpected, AbortSignal.abort()),
  );
});

test('only reproducible calculated stats can be updated, with unchanged inputs, precision and units', () => {
  const data: Story = {
    title: 'Totals',
    slides: [
      {
        type: 'stats',
        title: 'Totals',
        stats: [{ label: 'Sold', value: '80%' }],
        claims: [
          {
            label: 'Sold',
            period: 'Trial',
            unit: '%',
            status: 'calculated',
            operation: 'ratio',
            inputs: [3, 4],
            value: 80,
            decimals: 1,
          },
        ],
      },
    ],
  };
  const edit = { op: 'recalculate', slide: 1, claim: 0, stat: 0 } as const;
  const { story: updated } = applyReviewEdits(data, [edit]);
  assert.equal(updated.slides[0].stats![0].value, '75.0%');
  assert.equal(updated.slides[0].claims![0].value, 75);
  assert.equal(data.slides[0].stats![0].value, '80%');
  assert.throws(() => reviewResponse.parse({ ...repair, edits: [{ ...edit, value: 91 }] }));
  data.slides[0].speakerNotes = 'Sold 80% across all shows.';
  assert.throws(() => applyReviewEdits(data, [edit]));
  delete data.slides[0].speakerNotes;
  data.slides[0].claims![0].status = 'observed';
  assert.throws(() => applyReviewEdits(data, [edit]));
});

test('layout corrections preserve editable data and reject out-of-bounds or duplicate changes', () => {
  const data: Story = {
    title: 'Test',
    slides: [{ type: 'table', title: 'Data', tableData: { headers: ['A', 'B'], rows: [['1', '2']] } }],
  };
  const edit = { op: 'columns' as const, slide: 1, widths: [1, 2] };
  const changed = applyReviewEdits(data, [edit]).story;
  assert.deepEqual(changed.slides[0].tableData?.rows, data.slides[0].tableData?.rows);
  assert.deepEqual(changed.slides[0].tableData?.columnWidths, [1, 2]);
  assert.throws(() => applyReviewEdits(data, [edit, edit]));
  assert.throws(() => applyReviewEdits(data, [{ ...edit, widths: [1] }]));
  assert.throws(() => applyReviewEdits(data, [{ ...edit, block: 0 }]));
  assert.throws(() => applyReviewEdits(story, [heading, { ...heading, slide: 2 }]));
  assert.equal(story.slides[0].title, 'Trial');
});

test('one reviewer outage triggers complete backup review, preserving usage and final identity', async () => {
  const seen: string[] = [];
  const reviewer = options(async (m, input) => {
    seen.push(m.id);
    if (m.id !== 'alternate' && seen.length === 2)
      throw Object.assign(Error('rate limited'), { status: 429 });
    const checkedPages = input.data.split('\n')[0].match(/\d+/g)!.map(Number);
    return answer({ ...clean, checkedPages });
  });
  reviewer.backup = async () => ({ id: 'alternate', maxInputTokens: 64000, maxOutputTokens: 4096 });
  const out = await reviewCandidate(story, await candidate('Trial', 11), reviewer, unexpected, signal);
  assert.ok(out.review.passed);
  assert.deepEqual(seen, [
    'model-from-catalog',
    'model-from-catalog',
    'alternate',
    'alternate',
    'alternate',
    'alternate',
  ]);
  assert.equal(out.review.finalReview?.tokens, 75);
  assert.equal(out.review.finalReview?.model, 'alternate');
  assert.equal(out.review.finalReview?.fallback?.reason, 'rate_limit');
  assert.equal(out.review.finalReview?.pages, 11);
});

test('a finding, refusal or invalid edit never causes a second opinion', async () => {
  for (const mode of ['finding', 'refusal', 'invalid']) {
    let switches = 0;
    const reviewer = options(async () => {
      if (mode === 'refusal') throw Object.assign(Error('refusal'), { status: 403 });
      return answer({ ...repair, edits: mode === 'invalid' ? [{ ...heading, title: 'Unauthorized' }] : [] });
    });
    reviewer.backup = async () => {
      switches++;
      return undefined;
    };
    const result = await reviewCandidate(story, await candidate(), reviewer, unexpected, signal);
    assert.equal(switches, 0);
    assert.equal(result.review.verified, 'draft');
  }
});

test('review failures are bounded to one backup, including at selection time', async () => {
  const reviewer = options(async () => {
    throw Object.assign(Error('outage'), { status: 503 });
  });
  reviewer.resolve = async () => undefined;
  let switches = 0;
  reviewer.backup = async () => ({
    id: 'alternate' + ++switches,
    maxInputTokens: 64000,
    maxOutputTokens: 4096,
  });
  const result = await reviewCandidate(story, await candidate(), reviewer, unexpected, signal);
  assert.equal(switches, 1);
  assert.equal(result.review.finalReview?.status, 'unavailable');
});

test('visual backup ranks scoped, recently proven image review before an incompatible default', () => {
  const models = [{ id: 'unknown' }, { id: 'proven' }];
  const history = [
    { at: new Date().toISOString(), format: 'chart', reviewer: 'unknown', passed: true, tokens: 10 },
    { at: new Date().toISOString(), format: 'pdf', reviewer: 'proven', passed: true, tokens: 40 },
  ];
  assert.equal(visualBackup(models, history, 'unknown')?.id, 'proven');
  assert.equal(visualBackup(models.slice(0, 1), history, 'unknown'), undefined);
});

test('ten-slide invalid response restarts from page one and requires complete coverage by backup', async () => {
  const batches: string[] = [];
  const optionsForReview = options(async (m, input) => {
    const pages = input.data.split('\n')[0].match(/\d+/g)!.map(Number);
    batches.push(m.id + ':' + pages.join(','));
    assert.ok(input.system.includes(JSON.stringify(pages)));
    if (m.id !== 'backup' && pages.includes(6)) return answer({ ...clean, checkedPages: [6] });
    return answer({ ...clean, checkedPages: pages });
  });
  optionsForReview.backup = async () => ({ id: 'backup', maxInputTokens: 64000, maxOutputTokens: 4096 });
  const out = await reviewCandidate(
    story,
    await candidate('trial', 10),
    optionsForReview,
    unexpected,
    signal,
  );
  assert.equal(out.review.finalReview?.fallback?.reason, 'page_coverage');
  assert.deepEqual(batches, [
    'model-from-catalog:1,2,3,4,5',
    'model-from-catalog:6,7,8,9,10',
    'backup:1,2,3',
    'backup:4,5,6',
    'backup:7,8,9',
    'backup:10',
  ]);
  assert.equal(out.review.finalReview?.pages, 10);
  assert.equal(out.review.finalReview?.tokens, 90);
  assert.ok(out.review.passed);
});

test('a later invalid response cannot erase an earlier defect or switch to a clean backup', async () => {
  let switches = 0,
    calls = 0;
  const r = options(async () =>
    ++calls === 1
      ? answer({ ...repair, checkedPages: [1, 2, 3, 4, 5], edits: [] })
      : { content: '{', tokens_used: 4 },
  );
  r.backup = async () => {
    switches++;
    return undefined;
  };
  const out = await reviewCandidate(story, await candidate('trial', 6), r, unexpected, signal);
  assert.equal(switches, 0);
  assert.equal(out.review.passed, false);
  assert.match(out.review.issues.join(), /Required uppercase heading missing/);
});

test('review completion headroom respects model limits and document type', () => {
  assert.equal(reviewBudget('presentation-review', 64000, 512000), 8192);
  assert.equal(reviewBudget('presentation-review', 64000, 2048), 2048);
  assert.equal(reviewBudget('presentation-review', 16384, 16000), 4096);
  assert.equal(reviewBudget('artifact-review-html', 64000, 16000), 4096);
});

test('output exhaustion restarts review once, never overriding a finding or filter', async () => {
  for (const mode of ['empty', 'clean', 'finding', 'content_filter']) {
    const seen: string[] = [];
    const reviewer = options(async (m) => {
      seen.push(m.id);
      if (m.id === 'alternate') return answer(clean);
      return {
        ...answer(mode === 'finding' ? repair : clean),
        ...(mode === 'empty' ? { content: null } : {}),
        finishReason: mode === 'content_filter' ? mode : 'length',
      };
    });
    reviewer.backup = async () => ({ id: 'alternate', maxInputTokens: 64000, maxOutputTokens: 4096 });
    const out = await reviewCandidate(story, await candidate(), reviewer, unexpected, signal);
    const retry = mode === 'clean' || mode === 'empty';
    assert.equal(out.review.passed, retry);
    assert.equal(seen.length, retry ? 2 : 1);
    if (retry) assert.equal(out.review.finalReview?.fallback?.reason, 'output_limit');
  }
});

test('preliminary concerns reach the final reviewer before sign-off', async () => {
  const deck = await candidate();
  deck.review.warnings.push('Check repeated layout.');
  let advisories: string[] = [];
  const reviewer = options(async (_, input) => {
    advisories = JSON.parse(input.data.slice(input.data.indexOf('\n') + 1)).advisories;
    return answer({ ...repair, edits: [] });
  });
  reviewer.advisories = ['Check the missing branch.'];
  const out = await reviewCandidate(story, deck, reviewer, unexpected, signal);
  assert.deepEqual(advisories, ['Check the missing branch.', 'Check repeated layout.']);
  assert.equal(out.review.passed, false);
});

test('cosmetic findings across the deck cannot hide material issues or failed rendering', async () => {
  const small = { page: 1, kind: 'alignment', area: 'heading' };
  for (const mode of ['permit', 'strict', 'two batches', 'issue', 'render', 'bad page']) {
    const original = await candidate('Trial', mode === 'two batches' ? 6 : 1);
    if (mode === 'render') original.review.checks!.render = 'failed';
    const reviewer = options(async (_, input) => {
      const pages = input.data.split('\n')[0].match(/\d+/g)!.map(Number);
      return answer({
        checkedPages: pages,
        issues: mode === 'issue' ? repair.issues : [],
        minor: [{ ...small, page: mode === 'bad page' ? 2 : pages[0] }],
        edits: [],
      });
    });
    reviewer.autoCorrect = mode !== 'strict';
    const out = await reviewCandidate(story, original, reviewer, unexpected, signal);
    assert.equal(out.review.passed, ['permit', 'strict', 'two batches'].includes(mode), mode);
    if (mode === 'permit') {
      assert.ok(releasable(out.review, out.review.digest));
      assert.deepEqual(out.review.finalReview?.minorNotes, ['Slide 1 · heading · slight misalignment']);
    }
    if (mode === 'two batches') assert.equal(out.review.finalReview?.calls, 2);
  }
});

test('PowerPoint respects two configured self-corrections and rechecks each rebuilt deck', async () => {
  const seen: string[] = [];
  const reviewer = options(async (_, input) => {
    const title = JSON.parse(input.data.slice(input.data.indexOf('\n') + 1)).slides[0].title;
    seen.push(title);
    if (seen.length === 1) return answer(repair);
    if (seen.length === 2)
      return answer({
        ...clean,
        issues: [{ page: 1, kind: 'format', message: 'Heading obscures required content' }],
        edits: [{ ...heading, title: 'trial' }],
      });
    assert.match(input.system, /Verification only/);
    return answer({ ...clean, minor: [{ page: 1, kind: 'spacing' }] });
  });
  reviewer.cycles = 2;
  const out = await reviewCandidate(
    story,
    await candidate(),
    reviewer,
    (s) => candidate(s.slides[0].title),
    signal,
  );
  assert.deepEqual(seen, ['Trial', 'TRIAL', 'trial']);
  assert.equal(out.buffer.toString(), 'trial');
  assert.ok(releasable(out.review, out.review.digest));
  assert.equal(out.review.finalReview?.corrections.length, 2);
  assert.deepEqual(out.review.finalReview?.minorNotes, ['Slide 1 · uneven spacing']);
});

test('a failed second recheck rolls back both edits and never releases unverified bytes', async () => {
  let n = 0;
  const reviewer = options(async () =>
    answer(
      ++n === 1
        ? repair
        : n === 2
          ? { ...repair, edits: [{ ...heading, title: 'trial' }] }
          : { ...repair, edits: [] },
    ),
  );
  reviewer.cycles = 2;
  const original = await candidate();
  const out = await reviewCandidate(story, original, reviewer, (s) => candidate(s.slides[0].title), signal);
  assert.equal(n, 3);
  assert.equal(out, original);
  assert.equal(out.review.passed, false);
  assert.equal(out.review.finalReview?.corrections.length, 0);
});

test('any number of cosmetic findings passes with one check and no rebuild', async () => {
  const minor = Array.from({ length: 31 }, () => ({ page: 1, kind: 'precision' }));
  const out = await reviewCandidate(
    story,
    await candidate(),
    options(async () => answer({ ...clean, minor, edits: [heading] })),
    unexpected,
    signal,
  );
  assert.equal(out.review.passed, true);
  assert.equal(out.review.finalReview?.calls, 1);
  assert.equal(out.review.finalReview?.minorNotes?.length, 31);
  assert.deepEqual(out.review.finalReview?.corrections, []);
});

test('a clean verdict cannot erase preliminary factual discrepancies', async () => {
  const reviewer = options(async () => answer(clean));
  reviewer.dataIssues = ['Unverified turnover'];
  const out = await reviewCandidate(story, await candidate(), reviewer, unexpected, signal);
  assert.equal(out.review.passed, false);
  assert.match(out.review.issues.join(' '), /Unverified turnover/);
});

test('calculated correction needs evidence on the re-rendered page and reports both values', async () => {
  const data: Story = {
    title: 'Totals',
    slides: [
      {
        type: 'stats',
        title: 'Totals',
        stats: [{ label: 'Sold', value: '80%' }],
        claims: [
          {
            label: 'Sold',
            period: 'Trial',
            unit: '%',
            status: 'calculated',
            operation: 'ratio',
            inputs: [3, 4],
            value: 80,
            decimals: 1,
          },
        ],
      },
    ],
  };
  const first = {
    checkedPages: [1],
    issues: [{ kind: 'accuracy', page: 1, message: 'Sold should be 75%, not 80%.' }],
    edits: [{ op: 'recalculate', slide: 1, claim: 0, stat: 0 }],
  };
  for (const confirmed of [true, false]) {
    let n = 0;
    const second = confirmed
      ? { ...clean, resolutions: [{ id: 1, evidence: '3 of 4 now displays 75.0%' }] }
      : clean;
    const result = await reviewCandidate(
      data,
      await candidate('80%'),
      options(async (_, input) => {
        if (n) assert.match(input.data, /Sold should be/);
        return answer(++n === 1 ? first : second);
      }),
      (s) => candidate(s.slides[0].stats![0].value),
      signal,
    );
    assert.equal(n, 2);
    assert.equal(result.review.passed, confirmed);
    assert.equal(result.buffer.toString(), confirmed ? '75.0%' : '80%');
    if (confirmed) {
      assert.match(result.review.correctedIssues!.join(' '), /recalculated Sold from 80% to 75.0%/);
      assert.match(result.review.correctedIssues!.join(' '), /3 of 4/);
    } else assert.match(result.review.issues.join(' '), /Sold should be/);
  }
});

test('a heading change cannot be used to dismiss an accuracy failure', async () => {
  const first = {
    ...repair,
    issues: [{ kind: 'accuracy', page: 1, message: 'Returned seats disagree with source' }],
  };
  const out = await reviewCandidate(
    story,
    await candidate(),
    options(async () => answer(first)),
    unexpected,
    signal,
  );
  assert.equal(out.review.passed, false);
  assert.equal(out.review.finalReview?.calls, 1);
  assert.match(out.review.issues.join(' '), /Returned seats disagree/);
});

test('an agent accepts cosmetic advisories and rejects unresolved saved findings without another model', async () => {
  const result = await reviewCandidate(
    story,
    await candidate(),
    options(async () => answer({ ...clean, minor: [{ page: 1, kind: 'spacing' }] })),
    unexpected,
    signal,
  );
  const review = result.review;
  review.warnings.push('Check repeated layout.');
  review.correctedIssues = ['Sold changed from 80% to 75%.'];
  const task = { type: 'summarize', tool_name: 'pptx_gen' } as Parameters<typeof checkTaskQuality>[0];
  const check = () =>
    checkTaskQuality(
      task,
      JSON.stringify({ document: { id: 1, digest: review.digest, slideCount: 1 }, review }),
      {} as Parameters<typeof checkTaskQuality>[2],
    );
  const accepted = await check();
  assert.equal(accepted.status, 'approved');
  assert.match(accepted.notes, /80% to 75%/);
  review.finalReview!.unresolvedIssues = ['Incorrect reporting period'];
  const draft = await check();
  assert.equal(draft.status, 'needs_review');
  assert.match(draft.notes, /Incorrect reporting period/);
  assert.equal(draft.tokens_used, 0);
});

test('the review worker covers every page of a 100-slide deck in five bounded batches', async () => {
  const seen: number[] = [];
  const reviewer = options(async (_, input) => {
    const checkedPages = input.data.split('\n')[0].match(/\d+/g)!.map(Number);
    assert.equal(input.images.length, checkedPages.length);
    seen.push(...checkedPages);
    return answer({ ...clean, checkedPages });
  });
  const result = await reviewCandidate(story, await candidate('Trial', 100), reviewer, unexpected, signal);
  assert.deepEqual(seen, Array.from({ length: 100 }, (_, i) => i + 1));
  assert.equal(result.review.finalReview?.calls, 5);
  assert.equal(result.review.finalReview?.status, 'passed');
});

test('partial original review records actual pages separately from verified coverage',async()=>{
  let count=0;
  const result=await reviewCandidate(story,await candidate('Trial',7),options(async()=>{
    if (++count>1) throw Error('unavailable');
    return answer({...clean,checkedPages:[1,2,3,4,5]});
  }),unexpected,signal);
  const review=result.review.finalReview!;
  assert.equal(review.pages,7);
  assert.equal(review.reviewedPages,5);
  assert.equal(result.review.passed,false);
});
