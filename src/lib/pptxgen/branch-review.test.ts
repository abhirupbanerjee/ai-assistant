import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { openPackage, readSlides } from '../projects/office';
import { produce } from './produce';
import { plan } from './intent';
import { routeQuality } from './routing';
import { semanticReview } from './semantic-review';
import { checkRevision } from './repair-validation';
import type { SlideDefinition } from '@/types/pptx-gen';

process.env.ARTIFACT_PREVIEW_ENABLED = 'false';

const slide: SlideDefinition = {
  type: 'exhibit',
  title: 'Apply the checks in order',
  description: 'Stop at the first failed check.',
  speakerNotes: 'Record the owner, deadline and evidence for each failure.',
  exhibit: {
    version: 1,
    blocks: [
      {
        kind: 'graph',
        nodes: [
          { id: 'queue', label: 'Queue empty?', role: 'decision' },
          { id: 'stop', label: 'Stop until next intake' },
          { id: 'check', label: 'Current gate passed?', role: 'decision' },
          { id: 'last', label: 'G4 complete?', role: 'decision' },
          { id: 'board', label: 'Request board clearance' },
          { id: 'hold', label: 'Hold and correct' },
        ],
        edges: [
          { from: 'queue', to: 'stop', label: 'Yes' },
          { from: 'queue', to: 'check', label: 'No: start G0' },
          { from: 'check', to: 'last', label: 'Yes' },
          { from: 'last', to: 'board', label: 'Yes' },
          { from: 'last', to: 'check', label: 'No: next gate' },
          { from: 'check', to: 'hold', label: 'No' },
          { from: 'hold', to: 'check', label: 'Retest same gate' },
        ],
      },
      {
        kind: 'table',
        headers: ['Gate', 'Authority', 'Evidence'],
        rows: ['Scope', 'Baseline', 'Policy', 'Assurance', 'Integration'].map((v, i) => [
          'G' + i,
          'Reviewer ' + i,
          v,
        ]),
      },
    ],
  },
};
const story = { title: 'Pilot', slides: [slide] };
const path = 'ppt/slides/slide1.xml';

test('decision branches retain all seven connections, both returns and the evidence table', async () => {
  const original = structuredClone(story);
  const result = await produce(story);
  assert.deepEqual(story, original);
  const page = result.plan.pages[0];
  const wires = page.diagram!.wires;
  assert.equal(wires.length, 7);
  const score = routeQuality(wires);
  assert.equal(score.crossings, 0);
  assert.equal(score.ambiguous, 0);
  assert.deepEqual(
    wires.filter((w) => w.to === 3 && w.from > 3).map((w) => w.label),
    ['No: next gate', 'Retest same gate'],
  );
  const exported = openPackage(result.buffer).readAsText(path);
  for (const tag of ['p:cxnSp', 'a:stCxn', 'a:endCxn']) assert.equal(exported.split('<' + tag).length - 1, 7);
  assert.equal(exported.split('<a:tr ').length - 1, 6);
  assert.ok(readSlides(result.buffer)[0].text.includes(slide.speakerNotes!));
  const issues = (bytes: Buffer) =>
    semanticReview(bytes, readSlides(bytes, true), result.review, story.slides, plan(story, []), '');
  assert.deepEqual(issues(result.buffer), []);
  for (const swap of ['copy', 'position', 'hide']) {
    const zip = openPackage(result.buffer);
    const doc = new DOMParser().parseFromString(exported, 'application/xml');
    const label = (id: number) =>
      Array.from(doc.getElementsByTagName('p:cNvPr')).find(
        (el) => el.getAttribute('name') === 'Region 1 edge ' + id + ' label',
      )!;
    const a = label(3),
      b = label(6);
    const object = (el: Element, tag: string) =>
      (el.parentNode!.parentNode as Element).getElementsByTagName(tag)[0];
    if (swap === 'copy') {
      object(a, 'a:t').textContent = 'No';
      object(b, 'a:t').textContent = 'Yes';
    } else if (swap === 'position') {
      const first = object(a, 'a:off'),
        second = object(b, 'a:off');
      for (const key of ['x', 'y']) {
        const value = first.getAttribute(key)!;
        first.setAttribute(key, second.getAttribute(key)!);
        second.setAttribute(key, value);
      }
    } else a.setAttribute('hidden', '1');
    zip.updateFile(path, Buffer.from(new XMLSerializer().serializeToString(doc)));
    assert.match(issues(zip.toBuffer()).join(' '), /attachment and label/, swap);
  }
});

test('format-only branch correction refuses altered evidence and removed return paths', async () => {
  const base = await produce(story);
  for (const kind of ['evidence', 'retest', 'notes']) {
    const changed = structuredClone(story);
    const [graph, table] = changed.slides[0].exhibit!.blocks;
    if (kind === 'evidence' && table.kind === 'table') table.rows[0][2] = 'Changed';
    if (kind === 'retest' && graph.kind === 'graph') graph.edges.pop();
    if (kind === 'notes') changed.slides[0].speakerNotes = 'Changed';
    const next = await produce(changed);
    assert.throws(
      () => checkRevision(base, next, new Set([1]), new Set(), new Set([1])),
      /branch_content_changed/,
    );
  }
});
