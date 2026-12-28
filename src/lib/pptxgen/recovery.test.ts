import assert from 'node:assert/strict';
import test from 'node:test';
import { openPackage, readSlides } from '../projects/office';
import { plan } from './intent';
import { generatePptx } from './pptx-builder';
import { sealReview } from './disposition';
import { merge, snapshot, verifyUntouched, type Base } from './revisions';
import { produce } from './produce';
import { deckChecks } from '../agent-registry/requirements';
import { DeckWorkspace, recoveryIntents } from './workspace';
import { verificationGuide } from './text-hint';
import { storyboard, type Frame } from './storyboard';
import type { PptxGenToolArgs } from '@/types/pptx-gen';

const scene = (title: string) => ({ question: title + '?', takeaway: 'Answer for ' + title, visual: 'Path' });
const slide = (title: string): Frame => ({ type: 'content', title, content: 'Review the application.' });

test('partial storyboard uses only unambiguous matches and keeps host IDs through Markdown', () => {
  const slides = ['Start', 'Check', 'Decision'].map(slide);
  const storyboard = [scene('Decision'), scene('Start')];
  const rows = plan({ title: 'Pilot', slides, storyboard }, [], ['a', 'b', 'c']);
  const workspace = new DeckWorkspace('', []);
  workspace.bind(rows);
  assert.deepEqual(
    workspace.intents().map((s) => [s.id, s.derived, s.takeaway]),
    [
      ['a', false, 'Answer for Start'],
      ['b', true, 'Check'],
      ['c', false, 'Answer for Decision'],
    ],
  );
  workspace.close();
  slides[1].title = 'Start';
  assert.deepEqual(
    plan({ title: 'Pilot', slides, storyboard }, []).map((s) => s.derived),
    [true, true, false],
  );
  assert.ok(
    plan({ title: 'Pilot', slides, storyboard: [scene('Decision'), scene('Decision')] }, []).every(
      (s) => s.derived,
    ),
  );
});

test('crowded text and a long process keep editable text, notes and attached paths', async () => {
  const steps = ['Intake', 'Validation', 'Officer', 'Review', 'Inspection', 'Decision', 'Release'].map(
    (title, i) => ({ number: i + 1, title }),
  );
  const slides: Frame[] = [
    {
      type: 'two-column',
      title: 'Intake checks',
      leftContent:
        'Verify the names of the applicants and the status of the documents before passing the application for review.\nCheck each document.',
      rightContent: 'Confirm the submission.',
      speakerNotes: 'Record the outcome.',
    },
    {
      type: 'process',
      title: 'Case review',
      processData: {
        steps,
        edges: steps.slice(1).map((step, i) => ({ from: i + 1, to: step.number })),
      },
    },
    {
      ...slide('Review steps'),
      content: Array.from({ length: 11 }, (_, i) => 'Review item ' + (i + 1)).join('\n'),
    },
  ];
  const original = structuredClone(slides);
  const result = await generatePptx({
    title: 'Pilot',
    slides,
    maxSlides: 3,
    allowTextHints: true,
    protectHintNotes: true,
  });
  assert.deepEqual(slides, original);
  assert.equal(result.slideCount, 3);
  assert.equal(result.guides?.length, 0);
  const pages = readSlides(result.buffer, true);
  assert.match(pages[0].text, /Check each document/);
  assert.match(pages[0].text, /Confirm the submission/);
  assert.match(readSlides(result.buffer)[0].text, /Record the outcome/);
  for (const step of steps) assert.ok(pages[1].text.includes(step.title));
  const graph = openPackage(result.buffer).readAsText('ppt/slides/slide2.xml');
  for (const tag of ['p:cxnSp', 'a:stCxn', 'a:endCxn']) assert.equal(graph.split('<' + tag).length - 1, 6);
  assert.match(pages[2].text, /Review item 11/);
});

test('a protected hold describes the work without restating disputed labels', () => {
  const frame: Frame = {
    type: 'process',
    title: 'HiddenName',
    processData: {
      steps: [
        { number: 1, title: 'HiddenAction' },
        { number: 2, title: 'HiddenResult' },
      ],
    },
  };
  const guide = verificationGuide({ title: 'Pilot', slides: [frame] }, 'Check workflow branches', frame);
  assert.match(guide.content, /2 nodes, 1 connection/);
  assert.doesNotMatch(guide.content, /Hidden/);
  const missing = verificationGuide({ title: 'Pilot', slides: [frame] }, 'Reconcile the displayed figures');
  assert.match(missing.content, /could not be reconciled with the cited record/);
  const workspace = new DeckWorkspace('', []);
  const intent = plan({ title: 'Pilot', slides: [slide('Overview'), frame] }, []);
  workspace.bind(intent);
  workspace.bind(
    recoveryIntents(
      intent,
      [{ ...slide('Verification required'), ...guide, sourceIndex: 1 }],
      new Map([[1, 'Check workflow branches']]),
      true,
    ),
  );
  assert.equal(workspace.intents()[1].recovery?.reason, 'workflow');
  assert.doesNotMatch(workspace.packet(10000), /Hidden/);
  workspace.close();
});

test('protected draft refuses a transitive shared dependency and rejects a missing guide', async () => {
  const deck: PptxGenToolArgs = {
    title: 'Pilot',
    slides: [
      { ...slide('Summary'), content: 'Total {{fact:total}}' },
      { ...slide('Review'), content: 'Review the application. '.repeat(100) + '{{fact:hidden}}' },
    ],
    figures: [
      { id: 'hidden', value: 5, unit: 'cases' },
      { id: 'other', value: 3, unit: 'cases' },
      { id: 'total', inputs: ['other', 'hidden'], operation: 'sum', unit: 'cases' },
    ],
  };
  const result = await generatePptx({ ...deck, maxSlides: 2, allowTextHints: true, protectHintNotes: true });
  const review = result.review!;
  sealReview(review, result.buffer);
  assert.deepEqual(review.receipt?.exceptions, [2]);
  const errors: string[] = [];
  const save = (guides: Frame[]) =>
    snapshot(
      deck,
      result.revisedSlides!,
      plan(deck, []),
      review,
      [],
      result.buffer,
      true,
      [],
      guides,
      new Map(),
      (reason) => errors.push(reason),
    );
  assert.equal(save(result.guides!), undefined);
  deck.slides[0].content = 'Total {{fact:other}}';
  assert.equal(save([]), undefined);
  assert.deepEqual(errors, ['protected_dependency', 'missing_guide']);
});

test('an actual one-page capacity failure preserves the full table across a targeted revision', async () => {
  const rows = Array.from({ length: 12 }, (_, i) => ['Region ' + (i + 1), String(i - 1)]);
  const deck: PptxGenToolArgs = {
    title: 'Service volumes',
    slides: [{
      type: 'table', title: 'Monthly change', tableData: { headers: ['Region', 'Cases'], rows },
      speakerNotes: 'Source: Report, annex B', jump: { slide: 2, label: 'Recommendation' },
    }, slide('Next steps')],
  };
  const result = await generatePptx({ ...deck, maxSlides: 2, allowTextHints: true });
  const review = result.review!;
  sealReview(review, result.buffer);
  assert.deepEqual(review.receipt?.exceptions, [1]);
  assert.equal(review.passed, false);
  assert.deepEqual(review.receipt?.layoutPages, [1]);
  const grid = result.guides![0].tableData!;
  assert.deepEqual(grid.rows, rows.slice(0, 6).map((row, i) => [...row, ...rows[i + 6]]));
  const zip = openPackage(result.buffer);
  const xml = zip.readAsText('ppt/slides/slide1.xml');
  assert.match(xml, /<a:tbl>/);
  assert.match(xml, /Recommendation/);
  assert.doesNotMatch(xml, /What to show|Revision needed|Slide needs review/);
  assert.match(zip.readAsText('ppt/notesSlides/notesSlide1.xml'), /Report, annex B/);
  const saved = snapshot(deck, result.revisedSlides!, plan(deck, []), review, [], result.buffer,
    false, [], result.guides!);
  assert.ok(saved);
  const workspace = new DeckWorkspace('', []);
  workspace.bind(saved.scenes);
  assert.match(workspace.intents()[0].detail!, /Region 12 \| 10/);
  workspace.close();
  const base: Base = { label: {} as Base['label'], data: saved, bytes: result.buffer,
    indices: [1], task: 'Edit slide 2', structural: false };
  const edit = merge(base, { title: deck.title, slides: [slide('Updated next steps')] });
  const slides = edit.deck.slides.map((s, i) => edit.scenes[i].recovery ? { ...s, revisionGuide: true } : s);
  const revised = await generatePptx({ ...edit.deck, slides, allowTextHints: true, revisionPageCount: 2 });
  sealReview(revised.review!, revised.buffer);
  assert.deepEqual(revised.review!.receipt?.exceptions, [1]);
  verifyUntouched(base, revised.buffer, edit.ids);
  assert.match(readSlides(revised.buffer, true)[1].text, /Updated next steps/);
});

test('aligned charts preserve units, zeroes and signs, while different axes are never joined', () => {
  const block = (name: string, categories: string[], values: number[]) => ({
    kind: 'chart' as const, chartType: 'bar' as const, categories, yAxisLabel: 'TWh', series: [{ name, values }],
  });
  const fallback = (categories: string[]) => {
    const slides: Frame[] = [{ type: 'exhibit', title: 'Change in sales', exhibit: { version: 1,
      blocks: [block('2024', ['Jan', 'Feb'], [0, 1.001]), block('2025', categories, [-2.25, 3])] } }];
    return storyboard({ title: 'Energy', slides }, false, new Set([1])).pages[0];
  };
  const aligned = fallback(['Jan', 'Feb']);
  assert.deepEqual(aligned.tableData?.headers, ['Category', '2024 · TWh', '2025 · TWh']);
  assert.deepEqual(aligned.tableData?.rows, [['Jan', '0', '-2.25'], ['Feb', '1.001', '3']]);
  const unmatched = fallback(['Feb', 'Mar']);
  assert.equal(unmatched.tableData, undefined);
  assert.match(unmatched.speakerNotes!, /Feb \| 2025 — -2.25 TWh/);
  assert.match(unmatched.speakerNotes!, /Jan \| 2024 — 0 TWh/);
});

test('a workflow table keeps owners and return paths but cannot meet a mandatory diagram request', async () => {
  const slides: Frame[] = [{
    type: 'swimlane', title: 'Onboarding workflow', swimlaneData: {
      lanes: ['Team', 'Board'],
      steps: [
        { number: 1, title: 'Apply', lane: 'Team' },
        { number: 2, title: 'Ready?', lane: 'Board', kind: 'decision' },
        { number: 3, title: 'Launch', lane: 'Team' },
      ],
      edges: [{ from: 1, to: 2 }, { from: 2, to: 1, label: 'No' }, { from: 2, to: 3, label: 'Yes' }],
    },
  }];
  const deck = { title: 'Pilot', slides };
  const pages = storyboard(deck, false, new Set([1])).pages;
  assert.deepEqual(pages[0].tableData?.rows[1], ['2', 'Board', 'Ready?', 'No → 1\nYes → 3']);
  const file = await generatePptx({ title: deck.title, slides: pages, allowTextHints: true });
  const actual = readSlides(file.buffer, true);
  assert.match(actual[0].text, /Board/);
  assert.match(actual[0].text, /Yes → 3/);
  const checks = deckChecks(['workflow'], actual, file.review!, slides);
  assert.deepEqual(checks.issues, ['Missing required workflow diagram on a dedicated visible slide.']);
  const text = storyboard({ ...deck, summaryOnly: new Set([1]) }, false, new Set([1])).pages[0];
  assert.match(text.content!, /Board · Ready\? — No → Apply \| Yes → Launch/);
  assert.match(text.speakerNotes!, /2 → No → 1/);
});

test('protected recovery accepts one exact retrieved grid and never stitches fragments or raw notes', async () => {
  const rows = Array.from({ length: 12 }, (_, i) => ['Month ' + (i + 1), String(5000 + i)]);
  const headers = ['Period', 'Accounts'];
  const source = [headers, ...rows].map(row => '| ' + row.join(' | ') + ' |').join('\n');
  const original: Frame = { type: 'table', title: 'Unverified headline', speakerNotes: 'Private notes',
    jump: { label: 'Conclusion', slide: 2 }, tableData: { headers, rows } };
  const deck = { title: 'Pilot', slides: [original, slide('Conclusion')], allowTextHints: true,
    maxSlides: 2, protectHintNotes: true };
  const recovered = await generatePptx({ ...deck, fallbackSources: new Map([[0, [source]]]) });
  assert.equal(recovered.guides![0].type, 'table');
  assert.match(readSlides(recovered.buffer)[0].text, /5011/);
  assert.doesNotMatch(readSlides(recovered.buffer)[0].text, /Unverified headline|Private notes/);
  const mismatched = await generatePptx({ ...deck, fallbackSources: new Map([[0, [
    source.replace('5011', '0'), '5011\nMonth 12', 'Month 12 | 5011',
  ]]]) });
  const review = mismatched.review!;
  sealReview(review, mismatched.buffer);
  assert.deepEqual(review.receipt?.evidencePages, [1]);
  const saved = snapshot(deck, mismatched.revisedSlides!, plan(deck, []), review, [], mismatched.buffer,
    true, [], mismatched.guides!);
  assert.ok(saved);
  assert.match(readSlides(mismatched.buffer, true)[0].text, /Unverified details were withheld/);
  assert.doesNotMatch(JSON.stringify([readSlides(mismatched.buffer), saved.deck, saved.scenes]),
    /Unverified headline|Private notes|5011|Month 12/);
});

test('a missing image saves its caption for later edits without the generation prompt', async () => {
  const deck: PptxGenToolArgs = { title: 'Access', slides: [
    { type: 'image', title: 'Assisted service', content: 'Ask the desk for assistance.', imagePrompt: 'Private prompt' },
    slide('Next steps'),
  ] };
  let attempts = 0;
  const result = await produce(deck, { allowTextHints: true, image: async () => { attempts++; return undefined; } });
  sealReview(result.review, result.buffer);
  const saved = snapshot(deck, result.revisedSlides!, plan(deck, []), result.review, [], result.buffer,
    false, [], result.plan.pages.filter(p => p.revisionGuide));
  assert.ok(saved);
  assert.equal(attempts, 1);
  assert.equal(saved.deck.slides[0].type, 'content');
  assert.match(readSlides(result.buffer, true)[0].text, /Ask the desk for assistance/);
  assert.doesNotMatch(JSON.stringify([saved, readSlides(result.buffer)]), /Private prompt|imagePrompt/);
});

test('a dense workflow keeps whole branches in text and all 22 connections in notes', () => {
  const steps = Array.from({ length: 18 }, (_, i) => ({ number: i + 1, title: 'Stage ' + (i + 1) }));
  const edges = steps.slice(1).map((s, i) => ({ from: i + 1, to: s.number, label: i < 5 ? 'Go' : 'Next' }));
  for (let from = 1; from <= 5; from++) edges.push({ from, to: 18, label: 'Exit' });
  const slides: Frame[] = [{ type: 'process', title: 'Service flow', processData: { steps, edges } }];
  const fallback = storyboard({ title: 'Workflow', slides }, false, new Set([1])).pages[0];
  assert.equal(fallback.type, 'content');
  assert.match(fallback.content!, /Stage 1 — Go → Stage 2 \| Exit → Stage 18/);
  for (const edge of edges) assert.ok(fallback.speakerNotes!.includes([edge.from, edge.label, edge.to].join(' → ')));
  const unconnected: Frame = { type: 'process', title: 'Activities',
    processData: { steps: steps.slice(0, 3), showArrows: false } };
  const table = storyboard({ title: 'Activities', slides: [unconnected] }, false, new Set([1])).pages[0];
  assert.deepEqual(table.tableData?.headers, ['ID', 'Activity']);
});
