import { retainChecks } from './review-continuity';
import { checkTaskQuality } from '../agent/checker';
import test from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { createHash } from 'node:crypto';
import { reviewBudget, chooseReviewer, presentationReviewer, visualBackup } from './reviewer-model';
import { reviewCandidate, type ReviewOptions } from './review-agent';
import { applyReviewEdits, reviewResponse } from './review-edits';
import { produce, type Candidate } from './produce';
import { storyboard, type Story } from './storyboard';
import { exportFailure } from './delivery';
import { sealReview } from './disposition';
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

test('visual review caps each batch to remaining context without reducing later calls', async () => {
  for (const [inputLimit, outputLimit] of [[64000,64000],[128000,128000],[200000,128000],[16384,16000]]) {
    const seen: number[] = [];
    const policy = options(async (model,input) => {
      seen.push(model.maxOutputTokens);
      const pages = input.data.split('\n')[0].match(/\d+/g)!.map(Number);
      return answer({ ...clean, checkedPages:pages });
    });
    policy.resolve = async () => ({id:'reviewer',maxInputTokens:inputLimit,maxOutputTokens:outputLimit});
    const result = await reviewCandidate(story,await candidate('Trial',6),policy,unexpected,signal);
    assert.equal(result.review.finalReview?.reviewedPages,6);
    assert.ok(seen.every(n => n > 0 && n <= outputLimit && n < inputLimit));
    if (inputLimit === 200000) assert.deepEqual(seen,[128000,128000]);
    if (inputLimit === 64000 || inputLimit === 128000) assert.ok(seen[1] > seen[0]);
  }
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

test('one reviewer outage resumes missing batches, preserving usage and final identity', async () => {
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
  ]);
  assert.equal(out.review.finalReview?.tokens, 45);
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

test('ten-slide invalid response preserves verified pages and switches only for missing coverage', async () => {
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
    'backup:6,7,8',
    'backup:9,10',
  ]);
  assert.equal(out.review.finalReview?.pages, 10);
  assert.equal(out.review.finalReview?.tokens, 60);
  assert.ok(out.review.passed);
});

test('a later invalid response can resume missing pages without erasing earlier defects', async () => {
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
  assert.equal(switches, 1);
  assert.equal(out.review.passed, false);
  assert.match(out.review.issues.join(), /Required uppercase heading missing/);
});

test('review completion headroom respects model limits and document type', () => {
  assert.equal(reviewBudget('presentation-review', 200000, 160000), 64000);
  assert.equal(reviewBudget('presentation-review', 200000, 160000, 128000), 128000);
  assert.equal(reviewBudget('presentation-review', 200000, 160000, 128001), 64000);
  assert.equal(reviewBudget('presentation-review', 200000, 160000, 12000), 12000);
  assert.equal(reviewBudget('presentation-author-repair', 200000, 160000, 128000), 4096);
  assert.equal(reviewBudget('presentation-review', 64000, 2048), 2048);
  assert.equal(reviewBudget('presentation-review', 16384, 16000), 16000);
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

test('an independent valid edit remains on a draft when page two has a different open issue',async()=>{
  for(const kind of ['accuracy','consistency']){
    let rounds=0;
    const source:Story={title:'Deck',slides:[story.slides[0],{type:'title',title:'Pending date'}]};
    const build=async (s:Story)=>{
      const d=await candidate(s.slides[0].title,2);
      d.plan.pages[1]={...source.slides[1],sourceIndex:1};
      return d;
    };
    const other={kind,page:2,message:'Unsupported launch date.'};
    const reviewer=options(async()=>answer({checkedPages:[1,2],
      issues:++rounds===1?[...repair.issues,other]:[other],edits:rounds===1?[heading]:[]}));
    const result=await reviewCandidate(source,await build(source),reviewer,build,signal);
    assert.equal(result.buffer.toString(),'TRIAL');
    assert.equal(result.review.passed,false);
    assert.equal(result.review.finalReview?.corrections.length,1);
    assert.deepEqual(result.review.finalReview?.checkedPages,[1,2]);
    assert.equal(result.review.issues.length,1);
    assert.match(result.review.issues[0],/Unsupported launch date/);
  }
});

test('a backup can finish a later failed batch without erasing a previous material finding',async()=>{
  const batches:number[][]=[];
  const reviewer=options(async(m,input)=>{
    const checkedPages=input.data.split('\n')[0].match(/\d+/g)!.map(Number);
    batches.push(checkedPages);
    if(batches.length===2)return {content:null,finishReason:'length',tokens_used:40};
    return answer({...clean,checkedPages,issues:m.id==='backup'?[]:[{page:1,kind:'accuracy',message:'Missing evidence'}]});
  });
  reviewer.backup=async()=>({id:'backup',maxInputTokens:64000,maxOutputTokens:4096});
  const out=await reviewCandidate(story,await candidate('Trial',7),reviewer,unexpected,signal);
  assert.deepEqual(batches,[[1,2,3,4,5],[6,7],[6,7]]);
  assert.equal(out.review.finalReview?.reviewedPages,7);
  assert.equal(out.review.passed,false);
  assert.match(out.review.issues.join(),/Missing evidence/);
});

test('a slow reviewer is aborted before backup even during garbage collection', async () => {
  let first: AbortSignal | undefined;
  const policy = options(async (model, input) => {
    if (model.id === 'alternate') return answer(clean);
    first = input.signal;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 400);
      input.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
    });
    return answer(clean);
  });
  policy.callTimeoutMs = 100;
  policy.backup = async () => ({ id: 'alternate', maxInputTokens: 64000, maxOutputTokens: 4096 });
  const original = await candidate();
  const pressure = setInterval(() => global.gc?.(), 15);
  try {
    const out = await reviewCandidate(story, original, policy, unexpected, signal);
    assert.ok(first?.aborted);
    assert.equal(out.review.finalReview?.fallback?.reason, 'timeout');
    assert.equal(out.review.finalReview?.calls, 2);
    assert.deepEqual(out.review.finalReview?.checkedPages, [1]);
    assert.equal(out.review.finalReview?.model, 'alternate');
  } finally {
    clearInterval(pressure);
  }
});

test('a stalled reviewer selection cannot outrun the total deadline during collection', async () => {
  const policy = options(unexpected);
  policy.timeoutMs = 75;
  policy.resolve = () => new Promise(resolve => setTimeout(() => resolve(undefined), 400));
  const original = await candidate();
  const pressure = setInterval(() => global.gc?.(), 10);
  try {
    const out = await reviewCandidate(story, original, policy, unexpected, signal);
    assert.equal(out.review.finalReview?.calls, 0);
    assert.equal(out.review.finalReview?.verificationFailure, 'deadline');
    assert.equal(out.review.passed, false);
  } finally {
    clearInterval(pressure);
  }
});

test('a disputed multi-page table keeps its data and marks every part and the notes for review', async () => {
  const input: Story = {
    title:'Public evidence check', protectHintNotes:true,
    slides:[
      {type:'table',title:'Candidate values',speakerNotes:'Disputed detail',tableData:{
        headers:['Item','Owner'],rows:Array.from({length:22},(_,i)=>['Case '+i, 'Unverified owner']),
      }},
      {type:'content',title:'Unaffected',content:'Continue',speakerNotes:'Keep this',jump:{label:'Return',slide:1}},
    ],
  };
  const render = async (s: Story) => {
    const plan = storyboard(s);
    return {...await candidate(s.slides[0].title,plan.pages.length), plan};
  };
  const original = await render(input);
  const count = original.plan.pages.length;
  assert.ok(count > 2);
  const out = await reviewCandidate(input,original,options(async (_,v)=>{
    const checkedPages=v.data.split('\n')[0].match(/\d+/g)!.map(Number);
    return answer({checkedPages, edits:[],issues:checkedPages.includes(2) && v.data.includes('Disputed detail') ?
      [{kind:'accuracy',page:2,message:'Unsupported owner statement.'}]:[]});
  }),render,signal);
  assert.equal(out.plan.pages.length,count);
  assert.deepEqual(out.plan.pages.at(-1),original.plan.pages.at(-1));
  assert.ok(out.plan.pages.slice(0,-1).every(p=>p.unverifiedData));
  assert.deepEqual(out.plan.pages.slice(0,-1).flatMap(p=>p.tableData?.rows), input.slides[0].tableData?.rows);
  assert.match(out.revisedSlides![0].speakerNotes!,/^Review required\..*\nDisputed detail/);
  assert.equal(out.review.finalReview?.reviewedPages,count);
  assert.equal(out.review.passed,false);
  const failure=exportFailure(Error('Unsafe hold mapping.'),'render','test',false);
  assert.equal(failure.errorCode,'EVIDENCE_HOLD_FAILED');
  assert.equal(failure.retryable,false);
});

test('a saturated renderer records missing coverage without invoking or blaming the reviewer',async()=>{
  const original = await candidate();
  delete original.pdf;
  original.review.checks!.render = 'unavailable';
  original.review.checks!.layout = 'unavailable';
  original.review.issues.push('Renderer queue busy. The exported draft still needs visual review.');
  original.review.production = {version:1, mode:'reading', pages:1, components:1, elapsedMs:300,
    renderer:{queueMs:10,submissions:4,failure:'RENDERER_BUSY'}};
  let selected = false;
  const out = await reviewCandidate(story,original,{...options(unexpected),resolve:async()=>{selected=true;return undefined;}},unexpected,signal);
  assert.equal(selected,false);
  sealReview(out.review, out.buffer);
  assert.equal(out.review.receipt?.disposition,'Verification incomplete');
  assert.deepEqual(out.review.receipt?.unchecked,[1]);
  assert.equal(out.review.finalReview?.verificationFailure,'RENDERER_BUSY');
  assert.equal(out.review.finalReview?.calls,0);
  assert.equal(out.review.finalReview?.reviewedPages,0);
  assert.equal(out.review.passed,false);
});

test('branch repair uses one local change and rolls back unless the new page is verified', async () => {
  const source: Story = {
    title: 'Pilot',
    slides: [
      {
        type: 'process',
        title: 'Review',
        processData: {
          orientation: 'horizontal',
          steps: ['Complete?', 'Approve', 'Correct'].map((title, i) => ({
            title,
            number: i + 1,
            kind: i === 0 ? 'decision' : 'task',
          })),
          edges: [
            { from: 1, to: 2, label: 'Yes' },
            { from: 1, to: 3, label: 'No' },
          ],
        },
      },
    ],
  };
  const build = async (input: Story) => ({
    ...(await candidate(input.slides[0].processData!.orientation)),
    plan: storyboard(input),
  });
  for (const rollback of [false, true]) {
    const original = await build(source);
    let reviews = 0,
      attempts = 0;
    const reviewer = options(async () =>
      answer({
        checkedPages: [1],
        edits: [],
        issues:
          ++reviews === 1 || rollback
            ? [{ page: 1, kind: 'format', message: 'Separate the branch labels.' }]
            : [],
      }),
    );
    reviewer.cycles = 2;
    reviewer.author = unexpected;
    const result = await reviewCandidate(
      source,
      original,
      reviewer,
      async (draft) => {
        attempts++;
        assert.equal(draft.slides[0].processData?.orientation, 'vertical');
        return build(draft);
      },
      signal,
    );
    assert.equal(attempts, 1);
    assert.equal(reviews, 2);
    assert.equal(result.review.finalReview?.calls, 2);
    assert.equal(result.buffer.equals(original.buffer), rollback);
    assert.equal(result.review.passed, !rollback);
    assert.equal(source.slides[0].processData!.orientation, 'horizontal');
    assert.ok(result.review.events?.some((e) => e.state === (rollback ? 'rolled-back' : 'retained')));
  }
});

async function reviewFixture(input: Story) {
  // Use real slide XML and speaker notes. The independent rasterizer reads
  // a small, deterministic PDF so a note-only change cannot rely on pixels.
  const pptx = await produce(input, {});
  const view = await candidate('Review', pptx.plan.pages.length);
  view.plan = pptx.plan;
  view.buffer = pptx.buffer;
  view.review.digest = pptx.review.digest;
  return view;
}
const seven = (): Story => ({
  title: 'Service plan',
  protectHintNotes: true,
  slides: Array.from({ length: 7 }, (_, i) => ({
    type: 'content',
    title: 'Service ' + (i + 1),
    content: 'Check owner and eligibility.',
  })),
});

test('deadline followed by a protected hold retains completed checks and findings only on matching slides', async () => {
  const input = seven();
  input.slides[0].speakerNotes = 'Disputed note';
  const original = await reviewFixture(input);
  let calls = 0;
  const policy = options(async (_, v) => {
    if (++calls === 2)
      return new Promise((_, reject) => {
        const timer = setTimeout(() => reject(Error('Review deadline was ignored')), 6000);
        v.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(v.signal.reason);
          },
          { once: true },
        );
      });
    return answer({
      checkedPages: [1, 2, 3, 4, 5],
      issues: [
        { page: 1, kind: 'accuracy', message: 'Unsupported service date.' },
        { page: 3, kind: 'format', message: 'Overlapping heading.' },
      ],
      edits: [],
    });
  });
  policy.timeoutMs = 3000;
  policy.callTimeoutMs = 4000;
  policy.continuity = {};
  const out = await reviewCandidate(input, original, policy, reviewFixture, signal);
  const review = sealReview(out.review, out.buffer);
  assert.equal(calls, 2);
  assert.equal(review.finalReview?.verificationFailure, 'deadline');
  assert.deepEqual(review.finalReview?.checkedPages, [2, 3, 4, 5]);
  assert.deepEqual(review.finalReview?.reusedPages, [2, 3, 4, 5]);
  assert.deepEqual(review.receipt?.unchecked, [1, 6, 7]);
  assert.deepEqual(review.receipt?.evidencePages, [1]);
  assert.deepEqual(review.receipt?.layoutPages, [3]);
  assert.deepEqual(
    policy.continuity.current?.pages.map((p) => p.page),
    [2, 4, 5],
  );
  assert.equal(review.passed, false);
  assert.match(review.issues.join(' '), /Overlapping heading/);
  assert.equal(out.plan.pages[0].speakerNotes, undefined);
});

test('revision checks reuse clean pages only, skip no pending page and bind notes, sources and model', async () => {
  const input = seven(),
    original = await reviewFixture(input);
  const batches: number[][] = [];
  const policy = options(async (_, v) => {
    const checkedPages = v.data.split('\n')[0].match(/\d+/g)!.map(Number);
    batches.push(checkedPages);
    assert.equal(v.images.length, checkedPages.length);
    if (batches.length === 2) throw Error('unavailable');
    return answer({ ...clean, checkedPages });
  });
  policy.autoCorrect = false;
  policy.continuity = {};
  const initial = await reviewCandidate(input, original, policy, unexpected, signal);
  const receipt = sealReview(initial.review, initial.buffer, [], ['Page 4 · Verify the source.']);
  const prior = retainChecks(policy.continuity.current, receipt);
  assert.deepEqual(
    prior?.pages.map((p) => p.page),
    [1, 2, 3, 5],
  );
  const revised = seven();
  revised.slides[1].speakerNotes = 'New qualification';
  policy.continuity = { prior };
  const result = await reviewCandidate(revised, await reviewFixture(revised), policy, unexpected, signal);
  assert.deepEqual(batches, [
    [1, 2, 3, 4, 5],
    [6, 7],
    [2, 4, 6, 7],
  ]);
  assert.deepEqual(result.review.finalReview?.reusedPages, [1, 3, 5]);
  const pending = await reviewFixture(revised);
  pending.plan.dataChecks = ['Check the source for slide 3.'];
  const extra = await reviewCandidate(revised, pending, policy, unexpected, signal);
  assert.deepEqual(extra.review.finalReview?.reusedPages, [1, 5]);
  assert.equal(extra.review.passed, false);
  assert.deepEqual(result.review.finalReview?.checkedPages, [1, 2, 3, 4, 5, 6, 7]);
  for (const change of [
    { publicEvidence: [['revised evidence']] },
    { resolve: async () => ({ id: 'different', maxInputTokens: 64000, maxOutputTokens: 4096 }) },
  ]) {
    const rerun = await reviewCandidate(
      revised,
      await reviewFixture(revised),
      { ...policy, ...change },
      unexpected,
      signal,
    );
    assert.deepEqual(rerun.review.finalReview?.reusedPages, []);
    assert.equal(rerun.review.finalReview?.calls, 2);
  }
});

test('a failed checkpoint write does not discard or repeat a completed batch', async () => {
  const policy = options(async () => answer(clean));
  policy.checkpoint = async (_key, value) => {
    if (value) throw Error('cache unavailable');
    return undefined;
  };
  const r = await reviewCandidate(story, await candidate(), policy, unexpected, signal);
  assert.equal(r.review.finalReview?.calls, 1);
  assert.equal(r.review.finalReview?.status, 'passed');
});

test('alternative approvals require exact page coverage, an explicit verdict and a clean technical review', async () => {
  for (const scenario of ['approved','missing','out-of-scope','duplicate','contradiction','clipped','timeout','incomplete']) {
    const deck = await candidate();
    const { review } = deck;
    review.manifest = [{ page:1,source:1,id:'s1',layout:'table',objects:[],regions:[],rejected:[] }];
    review.alternatives = [{page:1,source:1,from:'chart',to:'table',guide:true,digest:review.digest!}];
    if (scenario === 'clipped') {
      review.checks!.layout='failed';
      review.issues.push('Slide 1 · Missing or clipped content.');
    }
    let calls = 0;
    const reviewer = options(async (_,input) => {
      calls++;
      assert.match(input.system, /acceptedAlternatives/);
      assert.match(input.data, /"from":"chart","to":"table"/);
      if (scenario === 'timeout') throw new Error('timeout');
      return answer({ ...clean,
        checkedPages: scenario === 'incomplete' ? [] : [1],
        issues: scenario === 'contradiction' ? [{page:1,kind:'accuracy',message:'Incorrect sign'}] : [],
        acceptedAlternatives: scenario === 'missing' ? undefined : scenario === 'out-of-scope' ? [2] :
          scenario === 'duplicate' ? [1,1] : [1],
      });
    });
    const output = await reviewCandidate(story, deck, {...reviewer,autoCorrect:false,maxCalls:1}, unexpected, signal);
    const sealed = sealReview(output.review,output.buffer);
    assert.equal(calls,1);
    assert.equal(releasable(sealed,sealed.digest),scenario==='approved', scenario);
    if (scenario==='approved') {
      assert.equal(sealed.receipt?.disposition,'Approved with advisories');
      assert.deepEqual(sealed.receipt?.exceptions,[]);
      const persisted = JSON.parse(JSON.stringify({...sealed,manifest:undefined}));
      assert.equal(releasable(persisted,sealed.digest),true);
      persisted.finalReview.acceptedAlternatives=[];
      assert.equal(releasable(persisted,sealed.digest),false);
      assert.equal(releasable(sealed,'0'.repeat(64)),false);
    } else if (scenario==='missing' || scenario==='timeout') {
      assert.equal(sealed.receipt?.disposition,'Verification incomplete');
    }
  }
});

test('a failed conversion during an evidence hold preserves the other slides without transferring approval', async () => {
  const { readSlides } = await import('../projects/office');
  const { presentationCheck } = await import('./turn');
  const input = seven();
  input.slides[0].speakerNotes = 'Disputed note';
  const original = await reviewFixture(input);
  const policy = options(async (_, v) => {
    const checkedPages = v.data.split('\n')[0].match(/\d+/g)!.map(Number);
    return answer({
      checkedPages, edits: [],
      issues: checkedPages.includes(1) ? [{page:1,kind:'accuracy',message:'Unsupported date.'}] : [],
    });
  });
  let holds = 0;
  policy.recoverHeld = async (draft, selected, ids) => {
    assert.deepEqual(ids,[1]);
    assert.equal(selected,original);
    holds++;
    const rebuilt = await produce(draft);
    return {...rebuilt,pdf:undefined};
  };
  const out = await reviewCandidate(input,original,policy,async () => { throw Error('converter busy'); },signal);
  assert.equal(holds,1);
  assert.equal(out.pdf,undefined);
  const review = sealReview(out.review,out.buffer);
  const check = presentationCheck(review,{digest:review.digest});
  assert.equal(check.recovery,'withheld');
  assert.equal(check.verified,false);
  assert.equal(check.coverage,'0/7');
  assert.deepEqual(check.affected,[1]);
  const slides = readSlides(out.buffer);
  assert.match(slides[0].text,/Verification required/);
  assert.doesNotMatch(slides[0].text,/Disputed note/);
  assert.deepEqual(slides.slice(1),readSlides(original.buffer).slice(1));
});
