import test from 'node:test';
import assert from 'node:assert/strict';
import { outputIntent, permitsExport } from './intent';
import { ImageDelivery, architectureIssues } from './delivery';
import { dedicatedPresentation } from '../pptxgen/author-model';
import { deckTask, exportRetry } from '../pptxgen/turn';
import { runWithContextAsync, getRequestContext } from '../request-context';
import type { ImageGenResponse } from '@/types/image-gen';

const request =
  "Let's prepare simpler images for data, technical, deployment, application architectures. One consolidated and rest individual architecture images";
const expected = ['consolidated', 'data', 'technical', 'deployment', 'application'];
test('latest format overrides presentation context and retry while keeping the default for an unspecified design', async () => {
  const history = [
    { role: 'user', content: 'Generate slides' },
    { role: 'assistant', content: 'Presentation export failed.' },
  ] as Parameters<typeof exportRetry>[1];
  for (const turn of [
    request,
    request.slice(6),
    'Create an architecture image',
    'Try again as PNG images only. No slides.',
  ]) {
    assert.equal(outputIntent(turn).kind, 'image', turn);
    assert.equal(dedicatedPresentation(turn, history), false);
    assert.equal(deckTask(turn), false);
    assert.equal(exportRetry(turn, history), undefined);
  }
  assert.deepEqual(outputIntent(request).views, expected);
  assert.equal(dedicatedPresentation('Create a solution architecture', []), true);
  assert.equal(outputIntent('Create an architecture', ['image_gen']).kind, 'image');
  assert.equal(outputIntent('Create an architecture', ['diagram_gen']).kind, 'diagram');
  assert.equal(outputIntent('Create an architecture', ['pptx_gen']).kind, 'deck');
  assert.equal(outputIntent('Create an architecture image for a presentation').kind, 'image');
  assert.equal(outputIntent('Review this architecture image').kind, 'review');
  assert.equal(outputIntent('Make a presentation using this image').kind, 'deck');
  assert.equal(outputIntent('Make a deck containing an image').kind, 'deck');
  const embedded = outputIntent('Insert both images into my deck');
  assert.equal(embedded.kind, 'deck');
  assert.ok(!permitsExport(embedded, 'image_gen'));
  assert.equal(outputIntent('Create an architecture in Mermaid').kind, 'diagram');
  assert.equal(outputIntent('Create both PNG and PPTX files').kind, 'both');
  assert.equal(outputIntent('Create a PNG or PPTX').kind, 'clarify');
  assert.equal(outputIntent('Create several images').kind, 'clarify');
  assert.equal(outputIntent('Create one architecture image showing clients, data and APIs').views.length, 1);
  assert.deepEqual(outputIntent('Generate separate images for operations, finance and legal').views, [
    'operations',
    'finance',
    'legal',
  ]);
  assert.equal(outputIntent('Generate three images').views.length, 3);
  const intent = outputIntent(request);
  for (const allowed of ['kb_read', 'request_clarification', 'image_gen', 'github_read'])
    assert.ok(permitsExport(intent, allowed));
  for (const blocked of ['diagram_gen', 'pptx_gen', 'site_gen', 'doc_gen', 'html_gen', 'chart_gen'])
    assert.ok(!permitsExport(intent, blocked));
  await runWithContextAsync({ outputIntent: intent, threadId: 'a' }, async () => {
    assert.equal(getRequestContext().outputIntent, intent);
    await runWithContextAsync({ threadId: 'b' }, async () =>
      assert.equal(getRequestContext().outputIntent, undefined),
    );
  });
});

test('reserves named views and checks IDs, URLs, bytes and review independently', () => {
  const delivery = new ImageDelivery(outputIntent(request), request);
  const make = (i: number, digest: string): ImageGenResponse => ({
    success: true,
    digest,
    review: { digest, passed: true, verified: 'render' } as ImageGenResponse['review'],
    metadata: { provider: 'gemini', model: 'example', view: expected[i], prompt: '', processingTimeMs: 1 },
    imageHint: {
      id: String(i),
      url: '/api/documents/' + (i + 1) + '/download',
      width: 200,
      height: 100,
      alt: 'view',
      filepath: 'test',
    },
  });
  expected.forEach((view, i) => {
    assert.ok(delivery.reserve(String(i), JSON.stringify({ view, prompt: view })));
    assert.ok(!delivery.reserve('again', JSON.stringify({ view, prompt: view })));
  });
  const first = make(0, 'same');
  assert.ok(delivery.receipt('0', first));
  assert.ok(!delivery.receipt('1', make(1, 'same')));
  const draft = make(2, 'draft');
  draft.review!.passed = false;
  assert.ok(delivery.receipt('2', draft));
  const duplicate = make(3, 'unique');
  duplicate.imageHint!.url = first.imageHint!.url;
  assert.ok(!delivery.receipt('3', duplicate));
  assert.ok(!delivery.receipt('4', { success: false }));
  assert.deepEqual(delivery.missing, []);
  assert.equal(delivery.summary().match(/Verified/g)?.length, 1);
  assert.match(delivery.summary(), /Draft/);
  assert.match(delivery.summary(), /Unconfirmed/);
});

test('architecture checks use exact evidence and reject reversed arrows and contradictory database roles', () => {
  const request = 'Draw an architecture image of Browser → API → Database';
  const delivery = new ImageDelivery(outputIntent(request), request);
  const text = 'The application requires PostgreSQL';
  delivery.source('README.md', text);
  const brief = delivery.reserve(
    '1',
    JSON.stringify({ prompt: request, evidence: [text, 'hallucination'] }),
  )!;
  assert.deepEqual(brief.inventory, [{ source: 'README.md', text }]);
  assert.deepEqual(architectureIssues(brief, ['Browser → API', 'API → Database']), []);
  assert.ok(architectureIssues({ ...brief, links: [] }, ['API 1.0'], ['API 2.0']).length);
  assert.ok(architectureIssues({ ...brief, links: [], inventory: [] }, ['API']).length);
  for (const bad of [
    [],
    ['Browser → API → Database', 'Other → Thing'],
    ['Browser → API → Database', 'Cache'],
    ['Browser → API', 'Database → API'],
    ['Browser → API → Database', 'SQLite or PostgreSQL'],
  ])
    assert.ok(architectureIssues(brief, bad).length);
});

test('format exclusions, editable vectors and dual exports resolve before generation', () => {
  for (const prompt of [
    'create an image without an SVG',
    'make a PNG image instead of SVG',
    'generate a PNG, not an editable vector image',
  ]) {
    const intent = outputIntent(prompt);
    assert.equal(intent.kind, 'image', prompt);
    assert.equal(intent.png, true);
    assert.ok(!intent.svg);
  }
  assert.equal(outputIntent('Generate an editable vector image').svg, true);
  assert.equal(outputIntent('Generate an image of a vector database').svg, undefined);
  assert.equal(outputIntent('Make an SVG or PNG image').kind, 'clarify');
  const prompt = 'Generate SVG and PNG versions of the image';
  const delivery = new ImageDelivery(outputIntent(prompt), prompt);
  assert.equal(delivery.slots.length, 1);
  const brief = delivery.reserve('first', JSON.stringify({ prompt }));
  assert.equal(brief?.svg, true);
  assert.equal(brief?.includePng, true);
  assert.equal(delivery.reserve('second', JSON.stringify({ prompt })), undefined);
  const response: ImageGenResponse = {
    success: true,
    digest: 'digest',
    review: { digest: 'digest', passed: true, verified: 'render' } as ImageGenResponse['review'],
    metadata: {
      provider: 'gemini',
      model: 'test',
      view: 'image',
      prompt,
      processingTimeMs: 1,
      diagnostics: { format: 'svg' },
    },
    imageHint: {
      id: 'i',
      url: '/api/documents/42/download',
      width: 300,
      height: 200,
      alt: 'view',
      filepath: 'test',
    },
  };
  assert.equal(delivery.receipt('first', response), false);
  response.metadata!.diagnostics!.includePng = true;
  assert.equal(delivery.receipt('first', response), true);
  assert.ok(delivery.summary().includes('/api/documents/42/download?format=png'));
});
