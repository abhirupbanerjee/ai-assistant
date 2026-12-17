import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { inspectVisuals } from './visual-review';
import { reviewDecision, claimValue, type Claim } from './decision';
import { deckResearch, exportRetryEvidence, providerCounts } from './turn';
import { storyboard, type Frame } from './storyboard';
import { selectEffort } from '../effort';

test('two PDF fragments overflow a title and intersect a thin filled rule independently', () => {
  const frame: Frame = { title: 'Facts Measured, Assumptions Labeled', type: 'comparison' };
  const run = (ruleY: number, height: number, repeat = false) => {
    const shape = (name: string, top: number, h: number, content: string) =>
      '<p:sp><p:cNvPr name="' +
      name +
      '"/><p:spPr><a:xfrm><a:off x="127000" y="' +
      top * 12700 +
      '"/><a:ext cx="3302000" cy="' +
      h * 12700 +
      '"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill/></p:spPr>' +
      content +
      '</p:sp>';
    const doc = new DOMParser().parseFromString(
      '<p:sld xmlns:p="p" xmlns:a="a">' +
        shape('Background', 0, 150, '') +
        shape('Title', 10, height, '<a:t>' + frame.title + '</a:t>') +
        shape('Rule', ruleY, 2, '') +
        '</p:sld>',
      'application/xml',
    );
    const tail = { x: 12, y: 143, width: 78, height: 18, text: 'Labeled' };
    const boxes = [{ x: 12, y: 167, width: 235, height: 18, text: 'Facts Measured, Assumptions' }, tail];
    if (repeat) boxes.push(...boxes);
    return inspectVisuals(doc as unknown as Document, frame, 300, 200, {
      width: 300,
      height: 200,
      boxes,
    }).join(' ');
  };
  assert.match(run(48, 34), /beyond its shape.*Title.*Rule intersects text/);
  assert.equal(run(68, 54), '');
  assert.match(run(68, 54, true), /Cannot verify/);
});
test('evidence arithmetic, ambiguous funding and daily capacity are reviewed after pagination', () => {
  const slides: Frame[] = [{ title: 'Authorize a capped pilot', type: 'title' }];
  const check = (runsPerDay?: number) =>
    reviewDecision(
      {
        title: 'Pilot',
        slides,
        decisionData: {
          fundingRequested: true,
          spendingCap: 'TBD',
          capacity: {
            unit: 'boardings',
            targetPerDay: 120,
            loadPercent: 60,
            unitsPerRun: 12,
            runsPerDay,
            minutesPerRun: 25,
            minutesPerDay: 480,
          },
        },
      },
      slides,
    );
  assert.match(check().issues.join(' '), /spending cap.*17 runs/);
  assert.equal(check(17).issues.length, 1);
  assert.equal(check(16).issues.length, 2);
  assert.equal(check(20).issues.length, 2);
  const c: Claim = {
    status: 'calculated',
    period: '2024 to 2025',
    unit: '%',
    label: 'Change',
    operation: 'percentChange',
    inputs: [2775223, 2785295],
    decimals: 2,
    value: 0.36,
  };
  assert.equal(claimValue(c)?.toFixed(2), '0.36');
  const unrelated: Frame = { title: 'Warehouse orders', type: 'stats', claims: [c, { ...c, value: 1.2 }] };
  const issues = reviewDecision({ title: 'Orders', slides: [unrelated] }, [unrelated]).issues.join(' ');
  assert.match(issues, /Conflicting/);
  assert.match(issues, /Missing source/);
  assert.match(issues, /Calculation disagrees/);
});
test('agenda targets, notes and labels follow inserted pages and respect hard limits', () => {
  const slides: Frame[] = [
    { title: 'Topics', type: 'agenda', agendaData: { items: [{ title: 'See slide 3', slide: 3 }] } },
    {
      type: 'stats',
      title: 'Data',
      stats: Array.from({ length: 5 }, (_, i) => ({ value: String(i), label: 'Series ' + i })),
    },
    { title: 'Vote', type: 'closing' },
  ];
  const { pages } = storyboard({ title: 'Test', slides });
  assert.equal(pages.length, 4);
  assert.equal(pages[0].agendaData?.items[0].slide, 4);
  assert.equal(pages[0].agendaData?.items[0].title, 'See slide 4');
  assert.throws(() => storyboard({ title: 'Test', slides, maxSlides: 3 }), /limit/);
});
test('provider accounting avoids double counting cached inputs and reasoning', () => {
  assert.equal(selectEffort({ mode: 'auto', task: 'Make a PowerPoint' }), 'deep');
  assert.deepEqual(
    providerCounts(
      {
        input_tokens: 10,
        output_tokens: 12,
        input_tokens_details: { cached_tokens: 8 },
        output_tokens_details: { reasoning_tokens: 2 },
        total_tokens: 22,
      },
      22,
    ),
    { input: 10, cachedInput: 8, output: 12, reasoning: 2, total: 22, reconciled: true },
  );
  assert.equal(
    providerCounts(
      { input_tokens: 10, cache_read_input_tokens: 8, cache_creation_input_tokens: 2, output_tokens: 12 },
      32,
    ).total,
    32,
  );
  assert.equal(
    providerCounts(
      { promptTokenCount: 9, candidatesTokenCount: 7, thoughtsTokenCount: 3, totalTokenCount: 19 },
      19,
    ).reconciled,
    true,
  );
  assert.equal(
    providerCounts({ prompt_tokens: 1, completion_tokens: 2, total_tokens: 4 }, 4).reconciled,
    false,
  );
  assert.equal(providerCounts(undefined, 0).reasoning, null);
});
test('deduplicate concurrent calls, preserve distinct extracts and isolate export evidence', async () => {
  const evidence = deckResearch();
  const urls = ['https://example.org/a', 'https://example.org/b'];
  const got: string[][] = [];
  const invoke = async (raw: string) => {
    const values = JSON.parse(raw).urls as string[];
    got.push(values);
    return JSON.stringify(values.map((url) => ({ url, content: 'Verified data' })));
  };
  const fetch = (urls: string[]) => evidence.run('web_extract', JSON.stringify({ urls }), invoke);
  await Promise.all([fetch([urls[0]]), fetch([urls[0]])]);
  await fetch(urls);
  assert.deepEqual(got, [[urls[0]], [urls[1]]]);
  const src = { documentName: '[WEB] A', url: urls[0], pageNumber: 0, score: 1, chunkText: '1200 orders' };
  const messages = [
    {
      role: 'assistant' as const,
      id: '1',
      timestamp: new Date(),
      content: 'PowerPoint',
      sources: [src, { ...src, url: urls[1] + '?secret=1' }],
    },
  ];
  const retry = exportRetryEvidence('Retry the export', messages);
  assert.match(retry, /1200 orders/);
  assert.doesNotMatch(retry, /secret/);
  assert.equal(exportRetryEvidence('Research something else', messages), '');
});
