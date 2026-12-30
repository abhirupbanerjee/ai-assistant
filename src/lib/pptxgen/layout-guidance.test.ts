import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { layoutSlides } from '../../../scripts/fixtures/presentation-layouts';
import { requestedDiagrams } from '../agent-registry/requirements';
import { closeBrowser } from '../docgen/html/server-renderer';
import { openPackage, readSlides } from '../projects/office';
import { diagramReviewGuide } from './diagram-guidance';
import { plan } from './intent';
import { layoutExamples, layoutGuidance, type LayoutId } from './layout-guidance';
import { produce } from './produce';
import { editorContext, type Base } from './revisions';
import { correctionPrompt } from './selection';
import { semanticReview } from './semantic-review';
import { authorBrief } from './workspace';

process.env.ARTIFACT_PREVIEW_ENABLED = 'false';
after(closeBrowser);

test('a service selection brief gets layout advice without adding required diagrams', () => {
  const brief =
    'Identify top 10 potential services for a pilot. Prepare flowcharts and citizen experience flow for one service. Use the framework to decide which services will be onboarded. Use native PowerPoint mermaid charts images as required.';
  assert.deepEqual(requestedDiagrams(brief), []);
  const guide = authorBrief(brief);
  assert.match(guide, /processData/);
  assert.match(guide, /selection rule/);
  assert.doesNotMatch(guide, /swimlaneData|sequenceDiagram|mockup|top 10/);
  assert.equal(guide, layoutGuidance(brief));
});

test('layout advice is bounded and contains only relevant fixed examples', () => {
  const cues: Record<LayoutId, string> = {
    journey: 'patient journey',
    owners: 'approval handoffs',
    systems: 'system architecture',
    exchange: 'API request and response',
    comparison: 'compare three options',
    trend: 'monthly performance',
    schedule: 'rollout',
    decision: 'board decision',
    visual: 'product walkthrough',
    lessons: 'country best practices',
    readiness: 'existing systems',
    assurance: 'legal requirements',
    measures: 'success metrics',
  };
  for (const [id, cue] of Object.entries(cues)) {
    const example = layoutExamples[id as LayoutId];
    assert.ok(layoutGuidance(cue).includes(example.use + ' ' + example.avoid), id);
  }
  const guide = layoutGuidance('PrivateLabel ' + Object.values(cues).join('. '));
  assert.ok(guide.length < 1000);
  assert.equal(guide.trim().split('\n').length, 4);
  assert.doesNotMatch(guide, /PrivateLabel|order tracking|permit office/i);
  assert.equal(layoutGuidance('A brief welcome for staff.'), '');
});

test('proposal briefs retain the distinction between evidence, proposed adoption and release checks', () => {
  const proposal = layoutGuidance(
    'Show country and OECD best practices. Add an open source architecture view and phase wise addition of services.',
  );
  assert.match(proposal, /observed practice/);
  assert.match(proposal, /directed connections/);
  assert.match(proposal, /exit condition/);
  const pilot = layoutGuidance(
    'Review implementations globally. Establish legal requirements around data sovereignty. Identify top 10 potential services for the pilot. Prepare flowcharts and citizen experience flow. Use native PowerPoint mermaid charts images as required.',
  );
  assert.match(pilot, /responsible owner/);
  assert.match(pilot, /mandatory checks separate from scores/);
  assert.match(pilot, /Connect every outcome/);
  assert.doesNotMatch(pilot, /sequenceDiagram|timelineData/);
  assert.doesNotMatch(layoutGuidance('Define proposed KPIs and missing baselines.'), /chartData/);
});

test('explicit source, template, exclusions and output medium take precedence', () => {
  for (const brief of [
    'Use the attached template for the journey.',
    'Use Mermaid for the workflow.',
    'A journey as a Mermaid diagram.',
    'Convert the workflow to Mermaid.',
    'Keep the original layout for the journey.',
    'Render the workflow in Mermaid.',
    'Use a Mermaid journey for actor scores.',
    'A text-only architecture report.',
    'No workflows, roadmaps or trends.',
    'Avoid photos. Give an update.',
    'Show API calls. Use native diagrams only.',
    'Illustrate a product demo. No images.',
    'Workflow\nflowchart LR\nA --> B',
    'Only Mermaid. Show the roadmap.',
  ])
    assert.equal(layoutGuidance(brief), '', brief);
  assert.match(
    layoutGuidance('Show API calls and a citizen journey. Use both native and Mermaid diagrams.'),
    /sequenceDiagram/,
  );
  assert.match(layoutGuidance('Show the journey. No Mermaid.'), /processData/);
  assert.match(layoutGuidance('Show the journey without Mermaid.'), /processData/);
  assert.match(layoutGuidance('Prepare a go/no-go slide.'), /two-column/);
  assert.equal(layoutGuidance('A customer asks for a callback.'), '');
});

test('offer layouts only for redesigns within the original edit scope', () => {
  const deck = { title: 'Example', slides: [layoutSlides.journey] };
  const edit = (task: string, structural = false) =>
    editorContext({
      task,
      structural,
      indices: [0],
      bytes: Buffer.alloc(0),
      label: {
        output: 1,
        revision: 'v1',
        head: 'v1',
        ordinal: 1,
        digest: 'digest',
        editable: true,
        series: 'series',
        disposition: 'Draft',
      },
      data: {
        deck,
        scenes: plan(deck, []),
        pages: ['s1'],
        topics: [],
        issues: [1],
        changed: [],
        protected: false,
      },
    } satisfies Base);
  assert.match(edit('Redesign the citizen journey.'), /Optional layouts/);
  assert.match(edit('Redesign the citizen journey.'), /Preserve each target/);
  assert.doesNotMatch(edit('Fix the journey title.'), /Optional layouts/);
  assert.doesNotMatch(edit(correctionPrompt([1])), /Optional layouts/);
  assert.doesNotMatch(edit('Redesign the journey and delete the summary.', true), /Optional layouts/);
});

test('review checks the evidence in images and the legibility of diagram labels', () => {
  assert.match(diagramReviewGuide('', [layoutSlides.visual]), /verified screenshots/);
  const combined = diagramReviewGuide('', [layoutSlides.exchange, layoutSlides.visual]);
  assert.match(combined, /verified screenshots/);
  assert.match(combined, /branch label size/);
  assert.match(combined, /required exception/);
  assert.match(combined, /Do not demand a format quota/);
  assert.equal(diagramReviewGuide('', [layoutSlides.decision]), '');
});

test('the example layouts export editable objects and a source-backed vector sequence', async () => {
  const slides = Object.values(layoutSlides);
  const story = {
    title: 'Service desk examples',
    slides,
    request: 'Create a fictional service desk presentation with illustrative data.',
  };
  const r = await produce(story);
  assert.deepEqual(
    r.review.issues.filter((issue) => !issue.startsWith('Render service disabled.')),
    [],
  );
  assert.equal(r.plan.pages.length, slides.length);
  assert.deepEqual(
    semanticReview(r.buffer, readSlides(r.buffer, true), r.review, slides, plan(story, []), ''),
    [],
  );
  const zip = openPackage(r.buffer);
  const page = (id: LayoutId) => Object.keys(layoutSlides).indexOf(id) + 1;
  const xml = (id: LayoutId) => zip.readAsText('ppt/slides/slide' + page(id) + '.xml');
  for (const id of ['journey', 'owners', 'systems'] as const) {
    const count = id === 'systems' ? 2 : 4;
    assert.equal(xml(id).match(/<a:stCxn /g)?.length, count);
    assert.equal(xml(id).match(/<a:endCxn /g)?.length, count);
  }
  assert.match(xml('owners'), />Revise</);
  for (const id of ['comparison', 'assurance', 'lessons', 'measures'] as const)
    assert.match(xml(id), /<a:tbl>/);
  assert.match(xml('trend'), /<c:chart /);
  assert.ok(zip.getEntries().some((e) => /^ppt\/embeddings\/.+\.xlsx$/.test(e.entryName)));
  assert.match(xml('exchange'), /name="Mermaid diagram"/);
  assert.match(xml('exchange'), /asvg:svgBlip/);
  assert.match(zip.readAsText('ppt/notesSlides/notesSlide' + page('exchange') + '.xml'), /sequenceDiagram/);
  assert.match(xml('visual'), /Illustrative screen/);
});
