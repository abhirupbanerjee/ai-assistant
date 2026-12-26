import assert from 'node:assert/strict';
import test from 'node:test';
import { openPackage, readSlides } from '../projects/office';
import { plan } from './intent';
import { generatePptx } from './pptx-builder';
import { sealReview } from './disposition';
import { snapshot } from './revisions';
import { DeckWorkspace, recoveryIntents } from './workspace';
import { verificationGuide } from './text-hint';
import type { Frame } from './storyboard';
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
  assert.match(missing.content, /Find the cited record/);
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
