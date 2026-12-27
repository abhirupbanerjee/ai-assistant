import { closeBrowser } from '../docgen/html/server-renderer';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { pptxGenTool, PPTX_GEN_DEFAULTS } from '../tools/pptx-gen';
import { TOOL_DEFAULTS } from '../db/utils';
import { readSlides } from '../projects/office';
import { budgetInstructions } from './budget';
import { slideBounds } from './constraints';
import { editorialOutline } from './editorial';
import { generatePptx } from './pptx-builder';
import { storyboard, type Frame } from './storyboard';
import { checkExcerpts } from './review-excerpts';
import { architectureIntent } from './architecture';
import { deckTask, directDeckRequest } from './turn';

after(closeBrowser);

const topic = (i: number): Frame => ({
  type: 'content', title: 'Service ' + i, content: 'Test the handoff.',
  speakerNotes: 'Source: https://example.org/record-' + i,
});

test('PowerPoint reviewer settings agree on the default, range and existing configurations', () => {
  assert.equal(TOOL_DEFAULTS.pptx_gen.config.reviewerOutputTokens, 64000);
  assert.equal(PPTX_GEN_DEFAULTS.reviewerOutputTokens, 64000);
  const properties = pptxGenTool.configSchema.properties as Record<string, Record<string, unknown>>;
  const prop = properties.reviewerOutputTokens;
  assert.equal(prop.default, 64000);
  assert.equal(prop.maximum, 128000);
  assert.equal(pptxGenTool.validateConfig!({}).valid, true);
  for (const n of [1, 8192, 64000, 128000])
    assert.equal(pptxGenTool.validateConfig!({reviewerOutputTokens:n}).valid, true);
  for (const n of [null, 0, 10.25, 128001, '64000', true, NaN, Infinity])
    assert.equal(pptxGenTool.validateConfig!({reviewerOutputTokens:n}).valid, false);
});

test('PowerPoint seed, schema, admin validation and planning have the same limit', () => {
  assert.equal(TOOL_DEFAULTS.pptx_gen.config.maxSlides, 100);
  assert.equal(PPTX_GEN_DEFAULTS.maxSlides, 100);
  for (const n of [5, 15, 51, 100]) {
    assert.equal(pptxGenTool.validateConfig!({ maxSlides: n }).valid, true);
    assert.ok(budgetInstructions(n).includes('at most ' + n + ' rendered slides'));
  }
  for (const n of [null, 4, 100.5, 101, 5.5, false]) assert.equal(pptxGenTool.validateConfig!({ maxSlides: n }).valid, false);
  assert.deepEqual(slideBounds('100 slides with a vote on slide 100'), { min: 100, max: 100, pinned: [100] });
  assert.equal(slideBounds('at most 7 slides').max, 7);
  const slides = Array.from({ length: 16 }, (_, i) => topic(i + 1));
  assert.equal(storyboard({ title: 'Pilot', slides }).pages.length, 16);
  assert.throws(() => storyboard({ title: 'Pilot', slides, maxSlides: 15 }), /slide limit/);
  assert.throws(() => storyboard({ title: 'Pilot', slides: Array(101).fill(slides[0]), maxSlides: 120 }), /slide limit/);
});

test('a failure past page 50 leaves all 100 pages in order with sources and a draft hint', async () => {
  const slides = Array.from({ length: 100 }, (_, i) => topic(i + 1));
  slides[97] = { ...slides[97], type: 'two-column', content: undefined,
    leftContent: 'Confirm agency support. '.repeat(90), rightContent: '42 cases' };
  const result = await generatePptx({ title: 'Pilot', slides, request: 'Exactly 100 slides', allowTextHints: true });
  assert.equal(result.slideCount, 100);
  assert.equal(result.review!.passed, false);
  const exported = readSlides(result.buffer);
  for (const [i, page] of exported.entries()) {
    assert.ok(page.text.includes(slides[i].title));
    assert.ok(page.text.includes(slides[i].speakerNotes!));
    assert.equal(page.text.includes('speaker notes'), i === 97);
  }
  assert.match(exported[97].text, /42 cases/);
  const limited = editorialOutline({ title: 'Pilot', slides: slides.map(s => ({...s, title:'Heading '.repeat(30)})) });
  assert.ok(limited.partial && limited.outline.length <= 16000);
  assert.equal(JSON.parse(limited.outline).slides.length, 100);
});

test('the Suriname follow-ups require an attachment, including singular slide and research-first revisions', () => {
  const update = 'Update slide with country and oecd best practices. Add a open source solution architecture view and approach for incremental phase wise addition of services specifically for suriname';
  assert.deepEqual(architectureIntent(update), ['solution']);
  for (const prompt of [update, 'Yes prepare a short executive presentation',
    'Research inputs on country and oecd principles. Do a comprehensive research and prepare a revised presentation to be used for our proposal.']) {
    assert.ok(deckTask(prompt) && directDeckRequest(prompt));
  }
  for (const discussion of ['Explain how to create a presentation', 'Review slide 2', 'Update slide 3 in text only',
    'Research the countries for our presentation', 'Please prepare a presentation outline only'])
    assert.equal(directDeckRequest(discussion), false);
});

test('only a proven excerpt mismatch is cleared and only on the affected page', async () => {
  const slides = [topic(1), { ...topic(2), speakerNotes: 'Source: https://gov.sr/nationale-digitale-strategie.' }];
  const {buffer} = await generatePptx({title: 'Pilot', slides});
  const falsePositive = 'Slide 2: The National Digital Strategy URL in the copy ends at “https://gov.sr/nationale-di,” while the source field gives “https://gov.sr/nationale-digitale-strategie.”';
  const pages = slides.map((_, sourceIndex) => ({sourceIndex}));
  const keep = [falsePositive.replace('Slide 2','Slide 1'), 'Slide 2: URL ends at “https://gov.sr/other”.',
    'Slide 2: URL ends at “https://gov.sr/nationale-di”. The licensing source is missing.',
    'Slide 2: The source is incomplete.', 'Slide 2: A claim is unverified.'];
  assert.deepEqual(checkExcerpts(buffer, pages, [falsePositive, ...keep]), keep);
  assert.deepEqual(checkExcerpts(Buffer.from('bad'), pages, [falsePositive]), [falsePositive]);
});

test('oversized process steps and graph labels keep the rest of a 16-slide proposal intact', async () => {
  const slides = Array.from({length:16}, (_, i) => topic(i + 1));
  slides[4] = { type:'exhibit', title:'Handoffs', speakerNotes:slides[4].speakerNotes, exhibit:{ version:1,
    blocks:[{ kind:'steps', items:Array.from({length:6},(_,i)=>({label:'Review '+i,detail:'Agency confirmation. '.repeat(28)})) }] } };
  slides[6] = { type:'exhibit', title:'Architecture', speakerNotes:slides[6].speakerNotes, exhibit:{version:1,
    blocks:[{kind:'graph',nodes:[{id:'a',label:'Unbreakable'.repeat(48)},{id:'b',label:'Counter'}], edges:[{from:'a',to:'b',label:'Transfer'}]}]} };
  const result = await generatePptx({title:'Proposal',slides,allowTextHints:true});
  const pages = readSlides(result.buffer);
  assert.equal(pages.length,16);
  assert.deepEqual(pages.filter(p=>p.text.includes('speaker notes')).map(p=>p.pageNumber),[5,7]);
  assert.match(pages[4].text,/Review 5/);
  assert.match(pages[6].text,/Transfer/);
  for (const [i,p] of pages.entries()) assert.ok(p.text.includes(slides[i].speakerNotes!));
});
