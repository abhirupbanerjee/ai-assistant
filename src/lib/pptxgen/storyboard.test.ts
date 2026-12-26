import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storyboard, type Story } from './storyboard';
import { produce } from './produce';
import { applyCritic } from './editorial';
import { critique } from './critic';
import { openPackage } from '../projects/office';
import type { PptxGenToolArgs } from '@/types/pptx-gen';

test('revision numbers address rendered pages after a table splits, without weakening new-deck pins', async () => {
  const story: Story = {
    title: 'Decisions',
    slides: [
      { type: 'table', title: 'Comparison', tableData: {
        headers: ['Number', 'Item'], rows: Array.from({ length: 12 }, (_, i) => [String(i), 'Item ' + i]),
      } },
      { type: 'closing', title: 'Select one' },
    ],
  };
  const original = storyboard(story).pages;
  const revisionPageCount = original.length;
  assert.ok(revisionPageCount > 2);
  const request = 'Revise only slide ' + revisionPageCount;
  assert.throws(() => storyboard({ ...story, request }), /preceding content/);
  const revision = { ...story, request, revisionPageCount };
  const result = await produce(revision);
  assert.deepEqual(result.plan.pages.map(p => p.sourceIndex), original.map(p => p.sourceIndex));
  assert.equal(result.plan.pages.at(-1)?.title, 'Select one');
  assert.throws(() => storyboard({ ...revision, revisionPageCount: revisionPageCount + 1 }), /at least/);
  assert.throws(() => storyboard({ ...revision, maxSlides: 2 }), /slide limit/);
});

test('oversized tables repeat their header, preserve order and resolve both links after pagination', () => {
  const rows = Array.from({ length: 12 }, (_, i) => [String(i), 'Item ' + i]);
  const story: Story = {
    title: 'Decisions',
    slides: [
      { type: 'title', title: 'Review the options', jump: { label: 'Decision', slide: 3 } },
      { type: 'table', title: 'Comparison', tableData: { headers: ['Number', 'Item'], rows } },
      { type: 'closing', title: 'Select one', jump: { label: 'Details', slide: 2 } },
    ],
  };
  const { pages } = storyboard(story);
  assert.ok(pages.length > 3);
  assert.equal(pages[0].jump?.slide, pages.length);
  assert.equal(pages.at(-1)?.jump?.slide, 2);
  const tables = pages.slice(1, -1);
  assert.deepEqual(
    tables.flatMap((s) => s.tableData!.rows),
    rows,
  );
  for (const t of tables) {
    assert.deepEqual(t.tableData!.headers, ['Number', 'Item']);
    assert.ok(t.rowHeights!.reduce((a, b) => a + b, 0) <= 3.4);
  }
  assert.throws(() => storyboard({ ...story, maxSlides: 3 }), /slide limit/);
});
test('invalid data, private demo links, invalid jumps and unreadable words fail before export', () => {
  const run = (s: Story['slides'][number]) => storyboard({ title: 'Tests', slides: [s] });
  assert.throws(() => run({ type: 'content', title: 'Missing' }), /Missing/);
  assert.throws(
    () => run({ type: 'title', title: 'Demo', speakerNotes: 'https://example.com/?__preview=private' }),
    /private/,
  );
  assert.throws(
    () =>
      run({
        type: 'chart',
        title: 'Bad series',
        chartData: { chartType: 'bar', categories: ['A'], series: [{ name: 'a', values: [NaN] }] },
      }),
    /finite/,
  );
  assert.throws(() => run({ type: 'content', title: 'Test', content: 'x'.repeat(600) }), /long words/);
  assert.throws(
    () => run({ type: 'closing', title: 'Test', jump: { label: 'Detail', slide: 5 } }),
    /navigation/,
  );
});
test('model suggestions may promote supplied claims but cannot invent a new claim, asset or link', () => {
  const args: PptxGenToolArgs = {
    title: 'Briefing',
    slides: [
      { title: 'Capacity', type: 'content', content: 'Order supplies', takeaway: 'Two units remain' },
      { title: 'Safety', type: 'content', content: 'Check dates' },
    ],
  };
  const result = applyCritic(
    args,
    JSON.stringify({
      issues: [],
      changes: [
        { slide: 1, promoteTakeaway: true, title: 'Other', icon: 'source', jump: { slide: 2 } },
        { slide: 2, icon: 'https://x.io/img.svg' },
      ],
    }),
  );
  assert.equal(result.repairs.length, 2);
  assert.equal(args.slides[0].title, 'Two units remain');
  assert.equal(args.slides[0].jump, undefined);
  assert.equal(args.slides[1].icon, undefined);
  assert.throws(() => applyCritic(args, '{"issues":[],"changes":[{"slide":0}]}'));
});
test('disabled render service leaves a draft and the critic catches changed text and out-of-bounds shapes', async () => {
  const before = process.env.ARTIFACT_PREVIEW_ENABLED;
  try {
    process.env.ARTIFACT_PREVIEW_ENABLED = 'false';
    const { plan, review, buffer } = await produce({
      title: 'Agenda',
      slides: [{ type: 'content', title: 'Review proposal', content: 'Verify the current figures.' }],
    });
    assert.equal(review.passed, false);
    assert.equal(review.verified, 'draft');
    assert.equal(review.digest?.length, 64);
    const zip = openPackage(buffer),
      path = 'ppt/slides/slide1.xml';
    zip.updateFile(
      path,
      Buffer.from(
        zip
          .readAsText(path)
          .replace('Verify the current figures.', 'Wrong text')
          .replace(/<a:off x="\d+"/g, '<a:off x="99999999"'),
      ),
    );
    const result = await critique(zip.toBuffer(), plan.pages);
    assert.ok(result.issues.some((i) => i.includes('outside')));
    assert.ok(result.issues.some((i) => i.includes('Missing or clipped')));
  } finally {
    if (before === undefined) delete process.env.ARTIFACT_PREVIEW_ENABLED;
    else process.env.ARTIFACT_PREVIEW_ENABLED = before;
  }
});
