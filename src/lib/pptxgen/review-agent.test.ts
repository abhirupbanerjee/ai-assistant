import test from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { createHash } from 'node:crypto';
import { chooseReviewer, presentationReviewer, visualBackup } from './reviewer-model';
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
  issues: [{ kind: 'format', message: 'Normalize case', page: 1 }],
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
    assert.match(result.review.issues[0], /Normalize case/);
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
  assert.match(out.review.issues.join(), /Normalize case/);
});
