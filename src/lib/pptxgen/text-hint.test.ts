import assert from 'node:assert/strict';
import test from 'node:test';
import { exportFailure } from './delivery';
import { openPackage } from '../projects/office';
import { applyCritic, citationConcerns, editorialOutline } from './editorial';
import { generatePptx, type PptxOptions } from './pptx-builder';
import { produce } from './produce';
import { preflight } from './preflight';
import type { Frame } from './storyboard';
import { pageLayoutProblem } from './text-hint';
import { deckResearch, deckStatus } from './turn';

const crowded: Frame = {
  type: 'two-column', title: 'Service delivery in Suriname',
  takeaway: 'Test the proposed pilot with both agencies.',
  leftContent: 'Verify owner and documents. '.repeat(60),
  rightContent: 'Proposed target of 42 cases per day.',
  speakerNotes: 'Source: https://example.org/pilot?rev=9',
  jump: { label: 'Decision', slide: 10 },
};
const topic = (i: number): Frame => ({ type: 'content', title: 'Topic ' + i, content: 'Check the handoff.' });

test('slide 9 can fail layout without costing a second chat call or changing the other nine pages', async () => {
  const slides = Array.from({ length: 10 }, (_, i) => topic(i + 1));
  slides[8] = crowded;
  const story = { title: 'Pilot', request: 'Exactly 10 slides', slides };
  const before = structuredClone(story);
  await assert.rejects(generatePptx(story), /Slide 9.*needs more room/);
  const output = await generatePptx({ ...story, allowTextHints: true });
  assert.deepEqual(story, before);
  assert.equal(output.slideCount, 10);
  assert.equal(output.review?.verified, 'draft');
  assert.match(deckStatus({ review: output.review }), /Page 9 uses a fallback/);
  const zip = openPackage(output.buffer);
  const notes = zip.readAsText('ppt/notesSlides/notesSlide9.xml');
  assert.match(notes, /42 cases per day/);
  assert.match(notes, /https:\/\/example.org\/pilot\?rev=9/);
  assert.match(notes, /Verify owner and documents/);
  const slide = zip.readAsText('ppt/slides/slide9.xml');
  assert.match(slide, /Test the proposed pilot/);
  assert.match(slide, /42 cases per day/);
  assert.match(slide, /original comparison did not fit/);
  assert.doesNotMatch(slide, /What to show|Compare like measures|Slide needs review/);
  assert.match(notes, /speaker notes/);
  assert.match(slide, /Decision/);
  for (let n = 1; n <= 10; n++) {
    if (n === 9) continue;
    const xml = zip.readAsText('ppt/slides/slide' + n + '.xml');
    assert.ok(xml.includes('Topic ' + n) && xml.includes('Check the handoff.'));
    assert.doesNotMatch(xml, /speaker notes/);
  }
});

test('preflight retains resolved values, references and original order in oversized exhibits', async () => {
  const story: PptxOptions = {
    title: 'Pilot', maxSlides: 1,
    evidenceMap: [{ id: 'pending', source: 'Example report', revision: 'v1', entity: 'Pilot',
      locator: 'Annex A', period: 'May', scenario: 'Test', status: 'illustrative', unit: 'cases', display: '42', value: 42 }],
    slides: [{ type: 'exhibit', title: 'Case volume', evidence: 'https://example.org/annual',
      exhibit: { version: 1, blocks: [{ kind: 'table', headers: ['Journey','Cases'], refs: ['pending'],
        rows: [['Citizen', '42'], ['Business', '0'], ['Other', 'Unbreakable'.repeat(50)]] }] } }],
  };
  const output = await generatePptx({ ...story, allowTextHints: true });
  assert.match(output.review!.issues.join(' '), /uses a fallback/);
  const notes = openPackage(output.buffer).readAsText('ppt/notesSlides/notesSlide1.xml');
  for (const value of ['Citizen','42','Business','0','Example report','Annex A','https://example.org/annual'])
    assert.ok(notes.includes(value), value);
  story.evidenceMap![0].display = '43';
  await assert.rejects(generatePptx({ ...story, allowTextHints: true }), /Display disagrees|Missing visible evidence/);
});

test('recover after pagination using authored numbers, without replaying image operations', async () => {
  const image: Frame = { type: 'image', title: 'Photo', imagePrompt: 'Private prompt', content: 'Copy' };
  const slides: Frame[] = [image, { ...topic(2), content: 'Original text. '.repeat(100) },
    { ...crowded, jump: undefined }, topic(4)];
  let calls = 0;
  const result = await produce({ title: 'Pilot', slides }, { allowTextHints: true, image: async () => { calls++; return undefined; } });
  assert.equal(calls, 1);
  const pages = result.plan.pages;
  const index = pages.findIndex(p => p.sourceIndex === 2);
  assert.ok(index > 2);
  assert.match(pages[index].speakerNotes!, /speaker notes/);
  assert.match(pages[index].content!, /Proposed target of 42 cases/);
  assert.ok(pages[0].revisionGuide);
  assert.equal(pages[0].content, 'Copy');
  assert.match(pages[0].description!, /illustration was unavailable/);
  assert.doesNotMatch(JSON.stringify(pages[0]),/Private prompt/);
  assert.equal(pages.at(-1)?.content, 'Check the handoff.');
  assert.deepEqual(pageLayoutProblem(['Slide ' + (index+1) + ' · Object outside the canvas. Label'], pages)?.affected, [3]);
  assert.equal(pageLayoutProblem(['Slide 1 · Missing source evidence in notes.'], pages), undefined);
  assert.equal(pageLayoutProblem(['Slide 1 · Missing or clipped content: Required'], pages), undefined);
});

test('oversized text can use one page but malformed input and missing navigation targets still fail', () => {
  const slides = [topic(1), { ...topic(2), content: 'Keep 2026. '.repeat(150) }, topic(3)];
  const story = { title: 'Test', slides, maxSlides: 3 };
  const { plan } = preflight(story, false, true);
  assert.deepEqual(plan.pages.map(p => p.sourceIndex), [0,1,2]);
  assert.match(plan.pages[1].speakerNotes!, /Keep 2026/);
  slides[1].jump = { label: 'Go', slide: 8 };
  assert.throws(() => preflight(story, false, true), /navigation target/);
  slides[1] = {type: 'table', title: 'Invalid', tableData: { headers: ['X','Y'], rows: [['1']] }};
  assert.throws(() => preflight(story, false, true), /table.rows/);
});

test('source omissions reported as advice require review', () => {
  const gap = 'Slide 2: Uruguay and Estonia lack citations, and the Jamaica URL appears truncated.';
  assert.deepEqual(citationConcerns([gap, 'Identify the final approver.', 'Use a shorter source label.']), [gap]);
  assert.deepEqual(citationConcerns([], [{ ...topic(1), evidence: 'https://example.org/complete' }]), []);
  assert.match(citationConcerns([], [{ ...topic(1), speakerNotes: 'Source: https://example.org/trunc…' }])[0], /slide 1/);
});

test('outline review does not cut a link or apply changes from a limited outline', () => {
  const url = 'https://example.org/' + 'a'.repeat(705);
  const slides: Frame[] = [{ ...topic(1), speakerNotes: 'Source: ' + url }];
  const args = { title: 'Pilot', slides };
  const first = JSON.parse(editorialOutline(args).outline).slides[0];
  assert.equal(first.source, url);
  assert.doesNotMatch(first.copy, /https:/);
  for (let i = 2; i <= 50; i++)
    slides.push({ title: 'Page ' + i, type: 'table', tableData: { headers: ['Topic'], rows: [['A'.repeat(400)]] } });
  const { outline, partial } = editorialOutline(args);
  assert.ok(partial && outline.length <= 16000);
  const data = JSON.parse(outline);
  assert.equal(data.slides.length, 50);
  assert.equal(data.slides[0].hasSource, true);
  assert.doesNotMatch(outline, /https:/);
  assert.equal(data.slides[49].title, 'Page 50');
  const review = applyCritic(args, '{"issues":[],"changes":[{"slide":1,"icon":"owner"}]}', !partial);
  assert.deepEqual(review.repairs, []);
  assert.equal(args.slides[0].icon, undefined);
});

test('the sample generic slide 9 failure is recovered before a model correction can rewrite sources', async () => {
  const slides = Array.from({ length: 10 }, (_, i) => topic(i + 1));
  slides[8] = {
    title: 'Proposed rollout', type: 'kanban', speakerNotes: 'Source: https://example.org/plan',
    kanbanData: { columns: [{ header: 'Intake', cards: Array.from({ length: 20 }, (_, i) => 'Case ' + i) }] },
  };
  // A flexible brief can now retain every editable task across pages.
  const expanded = await generatePptx({title:'Pilot',slides});
  assert.ok(expanded.slideCount > 10);
  assert.equal(expanded.review!.manifest!.filter(p=>p.source===9).every(p=>p.layout==='kanban'),true);
  // A strict limit still exercises the original one-page fallback.
  const request = { title: 'Pilot', slides, maxSlides:10 };
  await assert.rejects(generatePptx(request), error =>
    exportFailure(error, 'render', 'ref', false).affected?.includes(9) === true);
  let calls = 0;
  const receipt = await deckResearch().run('pptx_gen', JSON.stringify(request), async raw => {
    calls++;
    const result = await generatePptx({ ...JSON.parse(raw), allowTextHints: true });
    assert.equal(result.slideCount, 10);
    assert.equal(result.review!.passed, false);
    const notes = openPackage(result.buffer).readAsText('ppt/notesSlides/notesSlide9.xml');
    assert.match(notes, /Case 19/);
    assert.match(notes, /https:\/\/example.org\/plan/);
    return JSON.stringify({ success: true, review: result.review });
  });
  assert.equal(calls, 1);
  assert.match(deckStatus(JSON.parse(receipt)), /Page 9 uses a fallback/);
});
