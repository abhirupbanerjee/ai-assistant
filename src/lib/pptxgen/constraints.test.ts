import assert from 'node:assert/strict';
import test from 'node:test';
import { storyboard, type Frame } from './storyboard';
import { slideBounds } from './constraints';
import { reviewDecision } from './decision';
import { deckResearch, deckResearchLimit, exportRetryEvidence, researchTool } from './turn';
import { missingReleases } from './evidence';

test('dense agendas preserve destinations and move excess detail into notes', () => {
  for (const n of [4, 6, 7, 8, 12]) {
    for (const description of ['Review demand', 'Long description '.repeat(30)]) {
      const items = Array.from({ length: n }, (_, i) => ({ title: 'Visits ' + i, description, slide: 2 }));
      const { pages } = storyboard({
        title: 'A',
        slides: [
          { type: 'agenda', title: 'Overview', description: 'Topics', agendaData: { items } },
          { type: 'closing', title: 'Vote' },
        ],
      });
      const page = pages[0];
      assert.equal(page.agendaData?.items.length, n);
      for (const item of page.agendaData!.items) {
        assert.equal(item.slide, 2);
        assert.ok(item.description === description || page.speakerNotes?.includes(description));
      }
      if (n === 8 && description.length < 30) assert.equal(page.agendaColumns, 2);
    }
  }
});

test('honor slide constraints after pagination and before link resolution', () => {
  assert.equal(slideBounds('Use 9–12 slides', 10).max, 10);
  assert.equal(slideBounds('at most 8 slides').min, 1);
  assert.equal(slideBounds('at least 8 slides').max, 100);
  assert.equal(slideBounds('a 9-slide deck').min, 9);
  assert.deepEqual(slideBounds('Prepare exactly 19 PowerPoint slides'), { min: 19, max: 19, pinned: [] });
  const slides: Frame[] = [
    {
      title: 'Capacity',
      type: 'stats',
      stats: Array.from({ length: 4 }, (_, i) => ({ value: String(i), label: 'Value ' + i })),
      jump: { label: 'Vote', slide: 3 },
    },
    { title: 'Keep', type: 'comparison', leftContent: 'One', rightContent: 'Two' },
    { title: 'Vote', type: 'closing' },
  ];
  const plan = storyboard({
    title: 'Board',
    request: 'Use 3 to 5 slides. Keep comparison on slide 2.',
    slides,
  });
  assert.equal(plan.pages[1].title, 'Keep');
  assert.equal(plan.pages[0].jump?.slide, 3);
  assert.throws(() => storyboard({ title: 'Board', request: 'Exactly 6 slides', slides }), /at least 6/);
  assert.throws(() => storyboard({ title: 'Board', request: 'up to 2 slides', slides }), /slide limit/);
});

test('notes support sources but missing releases and bad calculations still fail', () => {
  const request = 'Link the June, July and August 2025 monthly releases. Put links in notes.';
  const frame: Frame = {
    title: 'Visits',
    type: 'stats',
    stats: [{ label: 'Total', value: '6' }],
    speakerNotes:
      'June https://example.org/june\nJuly https://example.org/july\nAugust https://example.org/august',
    claims: [
      {
        label: 'Total',
        unit: 'visits',
        period: 'Summer',
        status: 'calculated',
        operation: 'sum',
        inputs: [1, 2, 3],
        value: 6,
      },
    ],
  };
  const check = () => storyboard({ title: 'Test', slides: [frame], request });
  assert.deepEqual(check().issues, []);
  assert.deepEqual(check().warnings, []);
  frame.claims![0].value = 7;
  assert.match(check().issues.join(), /Calculation disagrees/);
  frame.speakerNotes = frame.speakerNotes!.replace('https://example.org/august', 'release not retrieved.');
  assert.match(missingReleases(request, [frame]).join(), /August/);
  frame.speakerNotes = 'Source: TBD';
  assert.match(check().issues.join(), /Missing source/);
});

test('planning can defer the schedule, while a launch or impossible frequency still fails', () => {
  const slides: Frame[] = [
    {
      type: 'title',
      title: 'Approve planning only',
      description: '12 seats and 120 riders per day at 60% occupancy.',
    },
    { type: 'stats', title: 'Runs', stats: [{ label: 'Trips per day implied', value: '~17' }] },
  ];
  const check = () => reviewDecision({ title: 'Service', slides }, slides);
  assert.equal(check().issues.length, 0);
  assert.match(check().warnings.join(), /cycle time/);
  slides[0].title = 'Approve launch';
  assert.match(check().issues.join(), /cycle time/);
  slides[0].title = 'Approve planning only';
  const capacity = { unit: 'riders', unitsPerRun: 12, targetPerDay: 120, loadPercent: 60, runsPerDay: 16 };
  assert.match(
    reviewDecision({ title: 'Service', slides, decisionData: { capacity } }, slides).issues.join(),
    /higher utilization/,
  );
});

test('maps and crawls share the limit, deduplicate and cannot starve a targeted extract', async () => {
  assert.ok(['web_map', 'web_search', 'web_crawl', 'web_extract'].every(researchTool));
  assert.equal(deckResearchLimit(10), 8);
  assert.equal(deckResearchLimit(5), 3);
  const cache = deckResearch();
  const url = 'https://example.org/a',
    content = 'X'.repeat(6000);
  const crawl = () =>
    cache.run('web_crawl', JSON.stringify({ url, limit: 100 }), async (raw) => {
      assert.equal(JSON.parse(raw).limit, 3);
      return JSON.stringify({ pages: [{ url, content }] });
    });
  assert.ok(JSON.parse(await crawl()).pages[0].content.length < 4000);
  assert.equal(JSON.parse(await crawl()).reused, true);
  const extract = await cache.run('web_extract', JSON.stringify({ urls: [url] }), async () =>
    JSON.stringify([{ url, content, success: true }]),
  );
  assert.equal(JSON.parse(extract).results[0].content, content);
  const map = () =>
    cache.run('web_map', JSON.stringify({ url }), async () => JSON.stringify({ urls: [url, url] }));
  assert.deepEqual(JSON.parse(await map()).urls, [url]);
  assert.equal(JSON.parse(await map()).reused, true);
  assert.deepEqual(cache.stats(), { calls: 3, reused: 2 });
  const assistant = {
    id: 'id',
    timestamp: new Date(),
    role: 'assistant' as const,
    content: 'PowerPoint',
    sources: [
      { url, chunkText: 'short', documentName: '[WEB] A', score: 1, pageNumber: 0 },
      { url, chunkText: 'Detailed evidence', documentName: '[WEB] A', score: 1, pageNumber: 0 },
    ],
  };
  assert.match(exportRetryEvidence('Retry the export', [assistant]), /Detailed evidence/);
  assert.equal(exportRetryEvidence('Retry the export and search again', [assistant]), '');
});
