import test from 'node:test';
import assert from 'node:assert/strict';
import { slideInput, deckBytes } from './slide-input';
import { decodeGeminiDeck } from '../llm/providers/gemini-schema';
import { openPackage, readSlides } from '../projects/office';
import { produce } from './produce';
import { deckResearch } from './turn';
import { writeFileSync } from 'node:fs';
process.env.ARTIFACT_PREVIEW_ENABLED = 'false';

const slides = ['Overview', 'Data', 'Technical', 'Deployment', 'Application'].map((title, i) => ({
  title: title + ' architecture',
  type: 'exhibit',
  speakerNotes: 'Evidence for ' + title,
  exhibit: {
    version: 1,
    blocks: [
      {
        kind: 'graph',
        nodes: ['Browser', 'API', 'Database'].map((label, j) => ({ id: 'n' + j, label, role: 'component' })),
        edges: [
          { from: 'n0', to: 'n1' },
          { from: 'n1', to: 'n2' },
        ],
      },
    ],
  },
  id: 's' + i,
}));
test('normal and encoded slide input share validators without loosening Gemini wire format', async () => {
  assert.deepEqual(slideInput({ slides }).slides, slides);
  assert.deepEqual(slideInput({ slides: JSON.stringify(slides) }).slides, slides);
  assert.deepEqual(
    decodeGeminiDeck({ title: 'Example', slidesJson: slides.map((s) => JSON.stringify(s)) }).slides,
    slides,
  );
  assert.throws(() => decodeGeminiDeck({ title: 'Example', slidesJson: JSON.stringify(slides) }));
  for (const input of [
    null,
    {},
    [],
    [null],
    [1],
    ['x'],
    '[',
    '[]',
    '[{},null]',
    JSON.stringify(JSON.stringify(slides)),
  ])
    assert.ok(slideInput({ slides: input }).error);
  assert.match(slideInput({ slides: '[{},false]' }).error!, /slides\[1\].*object.*boolean/);
  assert.ok(slideInput({ slides: ' '.repeat(deckBytes) }).oversized);
  const run = deckResearch();
  const bad = structuredClone(slides);
  bad[4].exhibit.blocks[0].nodes[0].role = 'decision';
  await run.run('pptx_gen', JSON.stringify({ title: 'Deck', slides: JSON.stringify(bad) }), async (raw) => {
    assert.deepEqual(JSON.parse(raw).slides, bad);
    return JSON.stringify({
      success: false,
      retryable: true,
      stage: 'plan',
      errorCode: 'INVALID_INPUT',
      requestId: 'test',
      slide: 5,
    });
  });
  const result = await run.run(
    'pptx_gen',
    JSON.stringify({ slides: JSON.stringify([slides[4]]) }),
    async (raw) => {
      assert.deepEqual(JSON.parse(raw).slides, slides);
      return '{"success":true}';
    },
  );
  assert.ok(JSON.parse(result).success);
});
test('encoded five-view deck opens with editable nodes, attached connectors, notes and a digest', async () => {
  const normalized = slideInput({ slides: JSON.stringify(slides) }).slides!;
  const result = await produce({ title: 'Architecture', slides: normalized });
  const pkg = openPackage(result.buffer);
  const pages = readSlides(result.buffer);
  assert.equal(pages.length, 5);
  for (const [i, slide] of slides.entries()) {
    const xml = pkg.readAsText('ppt/slides/slide' + (i + 1) + '.xml');
    assert.match(xml, /<p:sp>/);
    assert.equal(xml.split('<p:cxnSp>').length - 1, 2);
    assert.equal(xml.split('<a:stCxn ').length - 1, 2);
    assert.equal(xml.split('<a:endCxn ').length - 1, 2);
    assert.ok(pages[i].text.includes(slide.speakerNotes));
  }
  assert.match(result.review.digest ?? '', /^[0-9a-f]{64}$/);
  if (process.env.IMAGE_TEST_DECK) writeFileSync(process.env.IMAGE_TEST_DECK, result.buffer);
});
