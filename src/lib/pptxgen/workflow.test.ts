import test from 'node:test';
import assert from 'node:assert/strict';
import { authorGroups } from './author-repair';
import { sealReview, fingerprint } from './disposition';
import { releasable } from './policy';
import { statusConflict, checkResearch, reviewerEvidence } from './research-check';
import { storyboard, type Story } from './storyboard';
import { preflight } from './preflight';
import { deckSummary, deckStatus } from './turn';
import type { PresentationReview } from '@/types/pptx-gen';

const bytes = Buffer.from('actual exported file'),
  digest = fingerprint(bytes);
function example(): PresentationReview {
  return {
    digest,
    pages: 2,
    verified: 'render',
    passed: true,
    issues: [],
    warnings: [],
    repairs: [],
    finalReview: {
      status: 'passed',
      digest,
      model: 'independent',
      pages: 2,
      checkedPages: [1, 2],
      reviewedPages: 2,
      calls: 1,
      tokens: 120,
      elapsedMs: 30,
      corrections: [],
    },
    checks: {
      content: 'passed',
      render: 'passed',
      layout: 'passed',
      design: 'passed',
      editability: 'passed',
    },
  };
}
test('exact digest and page set required across all five dispositions', () => {
  let r = sealReview(example(), bytes);
  assert.equal(r.receipt?.disposition, 'Approved');
  assert.ok(releasable(r, digest));
  r.finalReview!.checkedPages = [1, 1];
  assert.equal(releasable(r, digest), false);
  assert.throws(() => sealReview(r, bytes));
  assert.throws(() => sealReview(example(), Buffer.from('different')));
  r = example();
  r.warnings.push('Prefer shorter titles.');
  assert.equal(sealReview(r, bytes).receipt?.disposition, 'Approved with advisories');
  r = sealReview(example(), bytes, ['Page 2 uses a text hint.']);
  assert.equal(r.receipt?.disposition, 'Delivered with exceptions');
  assert.equal(releasable(r, digest), false);
  r = sealReview(example(), bytes, ['Page 2 uses a fallback. The details are shown in an editable table.']);
  assert.equal(r.receipt?.disposition, 'Delivered with exceptions');
  assert.equal(releasable(r, digest), false);
  r = sealReview(example(), bytes, ['Page 2 uses a fallback. Chart content withheld pending verification.']);
  assert.deepEqual(r.receipt?.evidencePages, [2]);
  assert.equal(releasable(r, digest), false);
  r = sealReview(example(), bytes, ['Page 2 uses a fallback. The original workflow did not fit.'],
    ['Missing required workflow diagram on a dedicated visible slide.']);
  assert.equal(r.receipt?.disposition, 'Draft');
  assert.equal(releasable(r, digest), false);
  r = example();
  r.finalReview!.checkedPages = [1];
  r.finalReview!.reviewedPages = 1;
  assert.equal(sealReview(r, bytes).receipt?.disposition, 'Verification incomplete');
  r = example();
  r.finalReview!.checkedPages = [2];
  r.finalReview!.reviewedPages = 1;
  sealReview(
    r,
    bytes,
    ['Page 1 uses a text hint.'],
    ['Include a dedicated solution architecture slide with editable components and attached connectors.'],
  );
  assert.equal(r.receipt?.disposition, 'Draft');
  assert.deepEqual(r.receipt?.unchecked, [1]);
  assert.deepEqual(r.receipt?.exceptions, [1]);
  assert.match(deckStatus({ review: r, document: { digest } }), /Unchecked pages: 1/);
});
test('a narrow table correction uses explicit operands and leaves another equal number alone', () => {
  const story: Story = {
    title: 'Calculation',
    slides: [
      {
        type: 'table',
        title: 'Result',
        tableData: {
          headers: ['Metric', 'Value'],
          rows: [
            ['Completion', '80%'],
            ['Target', '80%'],
          ],
        },
        claims: [
          {
            label: 'Completion',
            unit: '%',
            period: 'Pilot',
            inputs: [3, 4],
            status: 'calculated',
            operation: 'ratio',
            decimals: 1,
            value: 80,
          },
        ],
      },
    ],
  };
  const out = preflight(story, true);
  assert.deepEqual(out.story.slides[0].tableData?.rows, [
    ['Completion', '75.0%'],
    ['Target', '80%'],
  ]);
  assert.equal(story.slides[0].claims?.[0].value, 80);
  story.slides[0].speakerNotes = 'The previous result was 80%';
  assert.equal(preflight(story, true).story.slides[0].tableData?.rows[0][1], '80%');
});
test('proposal table does not invent a source requirement, an external claim still does', () => {
  const s: Story = {
    title: 'Planning',
    slides: [
      {
        type: 'table',
        title: 'Proposed pilot phases',
        tableData: { headers: ['Phase', 'Action'], rows: [['Pilot', 'Test']] },
      },
    ],
  };
  assert.deepEqual(storyboard(s).dataChecks, []);
  s.slides[0].title = 'Reported results';
  assert.ok(storyboard(s).dataChecks.length);
});
test('bounded author patches reject stale, unsafe, ungrounded and overlapping edits without losing other groups', () => {
  const s: Story = {
    title: 'Brief',
    slides: [
      { type: 'content', title: 'Pilot', content: 'Proposed gate' },
      { type: 'content', title: 'Decision', content: 'Approve' },
    ],
  };
  const patch = (groups: unknown, revision = 'current') =>
    authorGroups(JSON.stringify({ revision, groups }), s, new Set([1, 2]), new Map(), 'current');
  assert.throws(() => patch([], 'old'));
  const accepted = patch([
    [{ slide: 1, title: 'Launch in 2028' }],
    [{ slide: 2, xml: '<shape>' }],
    [{ slide: 2, speakerNotes: 'https://unknown.invalid' }],
    [
      { slide: 1, title: 'Pilot decision' },
      { slide: 3, title: 'Invented' },
    ],
    [{ slide: 2, title: 'Proposed decision' }],
    [{ slide: 2, title: 'Duplicate' }],
  ]);
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].frames[0].title, 'Proposed decision');
  assert.equal(s.slides[1].title, 'Decision');
});
test('public status and claimed source must match including the speaker notes', async () => {
  const url = 'https://example.org/result';
  assert.ok(statusConflict('350,000 activated cards', '350000 cards distributed'));
  const r = await checkResearch(
    [{ title: 'Cards', type: 'content', speakerNotes: '350,000 activated cards ' + url }],
    new Map([[url, '350,000 cards distributed']]),
    async () => 'reachable',
  );
  assert.ok(r.problems.has(0));
});
test('a public layout hint drops unverified text and notes', () => {
  const { pages } = storyboard(
    {
      title: 'Research',
      protectHintNotes: true,
      slides: [
        {
          type: 'content',
          title: 'Rejected statement',
          speakerNotes: 'Unsafe material',
          content: 'Unknown amount',
        },
        { type: 'content', title: 'Safe', content: 'Next step' },
      ],
    },
    false,
    new Set([1]),
  );
  assert.doesNotMatch(JSON.stringify(pages[0]), /Unsafe material|Rejected statement|Unknown amount/);
  assert.equal(pages[1].title, 'Safe');
});

test('each version and every citing page keeps its own evidence even when URLs repeat', async () => {
  const u = 'https://example.org/report', other = 'https://example.org/agency';
  const sources = new Map([
    [u, 'Archive'.padEnd(560) + 'Training workshops opening'.padEnd(560) +
      'Department mail'.padEnd(560) + 'Licensing receipts tracking'],
    [other, 'Updated service charge'],
  ]);
  const pages: Story['slides'] = [
    { type: 'content', title: 'Training workshops', speakerNotes: u },
    { type: 'content', title: 'Licensing receipts', speakerNotes: u },
  ];
  const result = await checkResearch(pages, sources, async () => 'reachable');
  assert.match(JSON.stringify(result.excerpts), /Training workshops opening/);
  assert.match(JSON.stringify(result.excerpts), /Licensing receipts tracking/);
  assert.deepEqual(reviewerEvidence([{ ...pages[1], speakerNotes: other }], sources), [
    [other, 'Updated service charge'],
  ]);
  assert.equal(reviewerEvidence([{ ...pages[1], speakerNotes: 'https://unknown.test/other' }], sources).length, 0);
});

test('arrows inside a diagram finding or its resolution do not truncate the saved proof', () => {
  const r = example();
  const issue = 'Page 2 · consistency · Hold → Retest has no exit.';
  const proof = 'Stop → Exit is now present.';
  r.verifiedFindings = [{ issue, proof }];
  r.correctedIssues = [issue + ' → ' + proof];
  const [closed] = sealReview(r, bytes).receipt!.findings;
  assert.equal(closed.issue, issue);
  assert.equal(closed.proof, proof);
  const [open] = sealReview(example(), bytes, [], [issue]).receipt!.findings;
  assert.equal(open.id, closed.id);
  assert.equal(open.issue, issue);
  assert.equal(open.proof, undefined);
});

test('receipt separates evidence and layout from unchecked pages and prevents fabricated coverage', () => {
  const r = example();
  r.pages = 3;
  r.finalReview!.pages = 3;
  r.finalReview!.reusedPages = [];
  const hint = (n: number) => 'Page ' + n + ' uses a text hint. Unverified details were withheld.';
  sealReview(
    r,
    bytes,
    [hint(1), hint(2)],
    [],
    new Map([
      [1, 'evidence'],
      [2, 'layout'],
    ]),
  );
  assert.deepEqual(r.receipt?.unchecked, [3]);
  assert.deepEqual(r.receipt?.layoutPages, [2]);
  assert.deepEqual(r.receipt?.evidencePages, [1]);
  const report = { review: r, document: { digest } };
  assert.match(
    deckSummary(report),
    /Verify the evidence on slide 1\. Check the layout or diagram on slide 2\. 1 slide still needs review/,
  );
  assert.match(deckStatus(report), /Evidence to verify · 1/);
  assert.match(deckStatus(report), /Layout or diagram to check · 2/);
  assert.match(deckStatus(report), /Unchecked pages: 3/);
  r.finalReview!.reusedPages = [3];
  assert.throws(() => sealReview(r, bytes), /carried page coverage/);
  const f = sealReview(example(), bytes);
  f.finalReview!.reusedPages = [1, 1];
  assert.equal(releasable(f, digest), false);
});

test('format findings quoting evidence labels stay separate from factual gaps', () => {
  const r = example();
  sealReview(r,bytes,[],[
    'Page 1 · format · Move the Evidence complete? decision beside its Yes branch.',
    'Page 2 · evidence · Verify the source for this exchange.',
  ]);
  assert.deepEqual(r.receipt?.layoutPages,[1]);
  assert.deepEqual(r.receipt?.evidencePages,[2]);
});
