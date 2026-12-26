import test from 'node:test';
import assert from 'node:assert/strict';
import { openPackage, readSlides } from '../projects/office';
import { produce } from './produce';
import { critique } from './critic';
import { semanticReview } from './semantic-review';
import { plan } from './intent';
import { flowBody, spacingConcerns } from './flow-shapes';
import { DIAGRAM_TEMPLATES } from '../diagram-gen/templates';
import type { Frame } from './storyboard';

process.env.ARTIFACT_PREVIEW_ENABLED = 'false';
const path = 'ppt/slides/slide1.xml';
const flow: Frame = {
  title: 'Archive',
  type: 'process',
  processData: {
    showNumbers: false,
    steps: [
      { title: 'Start', number: 1, kind: 'start' },
      { title: 'Input', number: 2, kind: 'input' },
      { title: 'Store', number: 3, kind: 'database' },
      { title: 'End', number: 4, kind: 'end' },
    ],
  },
};

test('explicit process roles export native presets, with independent tamper detection', async () => {
  const r = await produce({ title: 'Records', slides: [flow] });
  const zip = openPackage(r.buffer),
    xml = zip.readAsText(path);
  for (const p of ['flowChartTerminator', 'parallelogram', 'can'])
    assert.ok(xml.includes('prst="' + p + '"'), p);
  assert.equal(xml.split('<p:cxnSp>').length - 1, 3);
  assert.deepEqual((await critique(r.buffer, r.plan.pages)).issues, []);
  zip.updateFile(path, Buffer.from(xml.replace('prst="can"', 'prst="rect"')));
  assert.match((await critique(zip.toBuffer(), r.plan.pages)).issues.join(' '), /Changed diagram shape/);
});

test('graph roles use shapes while oversized labels keep the safe rectangular fallback', async () => {
  const r = await produce({
    title: 'Review',
    slides: [
      {
        type: 'exhibit',
        title: 'Report',
        exhibit: {
          version: 1,
          blocks: [
            {
              kind: 'graph',
              nodes: [
                { id: 'a', label: 'Valid?', role: 'decision' },
                { id: 'b', label: 'Report', role: 'document' },
                { id: 'c', label: 'Return', role: 'output' },
              ],
              edges: [
                { from: 'a', to: 'b', label: 'Yes' },
                { from: 'a', to: 'c', label: 'No' },
              ],
            },
          ],
        },
      },
    ],
  });
  const xml = openPackage(r.buffer).readAsText(path);
  for (const p of ['diamond', 'flowChartDocument', 'parallelogram'])
    assert.ok(xml.includes('prst="' + p + '"'), p);
  assert.equal(
    flowBody(
      'decision',
      { x: 0, y: 0, w: 1, h: 0.6 },
      'Does the full submission meet the requirements?',
      'Liberation Sans',
      12,
    ),
    undefined,
  );
  assert.deepEqual((await critique(r.buffer, r.plan.pages)).issues, []);
});

test('the exported Mermaid swimlane is checked against the original source without explicit intent links', async () => {
  const slides: Frame[] = [
    { type: 'mermaid', title: 'Approval', mermaid: DIAGRAM_TEMPLATES.swimlane.example },
  ];
  const story = { title: 'Request', slides };
  const r = await produce(story);
  const scan = (b: Buffer) => semanticReview(b, readSlides(b, true), r.review, slides, plan(story, []), '');
  assert.deepEqual(scan(r.buffer), []);
  for (const kind of ['detach', 'label']) {
    const zip = openPackage(r.buffer),
      xml = zip.readAsText(path);
    const bad = kind === 'detach' ? xml.replace(/<a:endCxn [^>]+\/>/, '') : xml.replace('>Yes<', '>No<');
    assert.notEqual(xml, bad);
    zip.updateFile(path, Buffer.from(bad));
    assert.match(scan(zip.toBuffer()).join(' '), /attachment and label/);
    const manifest = r.review.manifest!;
    const previous = manifest[0].layout;
    manifest[0].layout = 'mermaid';
    assert.deepEqual(scan(zip.toBuffer()), []);
    manifest[0].layout = previous;
  }
});

test('review distinguishes excess space and uneven gaps from ordinary step padding', async () => {
  const r = await produce({ title: 'Archive', slides: [flow] });
  const diagram = r.plan.pages[0].diagram!;
  assert.deepEqual(spacingConcerns(diagram), []);
  for (const p of diagram.parts) if (p.kind !== 'text') p.kind = 'rect';
  for (const b of diagram.groups.values()) b.h = 2;
  diagram.groups.get('Step 4')!.x += 2;
  assert.equal(spacingConcerns(diagram).length, 2);
});
