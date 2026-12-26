import { reviewContinuity } from './review-continuity';
import { fingerprint } from './disposition';
import { recoverLayout } from './preflight';
import test from 'node:test';
import assert from 'node:assert/strict';
import { produce } from './produce';
import { openPackage, readSlides } from '../projects/office';
import { deckChecks, requestedDiagrams } from '../agent-registry/requirements';
import type { SlideDefinition as Slide } from '@/types/pptx-gen';
import { plan } from './intent';
import { semanticReview } from './semantic-review';
import { DeckWorkspace } from './workspace';
import { pageSignatures, merge, baseFor, type SavedPlan } from './revisions';
import { runWithContext, getRequestContext } from '../request-context';
import { selectedPages, editRequest } from './selection';
process.env.ARTIFACT_PREVIEW_ENABLED = 'false';
const brief = 'Build a PowerPoint with separate architecture, deployment and onboarding diagrams.';
const topics = requestedDiagrams(brief);
const flow = (title: string, labels: string[]): Slide => ({
  title,
  type: 'process',
  processData: { steps: labels.map((title, i) => ({ title, number: i + 1 })) },
});
async function check(slides: Slide[], task = brief) {
  const args = { title: 'Pilot', slides };
  const result = await produce(args);
  const pages = readSlides(result.buffer, true);
  const wanted = requestedDiagrams(task);
  const presence = deckChecks(wanted, pages, result.review, slides);
  result.review.teamCoverage = presence.coverage;
  const scenes = plan(args, wanted);
  return {
    result,
    pages,
    scenes,
    issues: [
      ...presence.issues,
      ...semanticReview(result.buffer, pages, result.review, slides, scenes, task),
    ],
  };
}
test('Suriname rejects the three identical processes that passed the presence check', async () => {
  const { issues } = await check(topics.map((t) => flow(t, ['Map', 'Test', 'Approve'])));
  assert.match(issues.join(' '), /repeated/);
  assert.match(issues.join(' '), /hosting boundaries/);
  assert.match(issues.join(' '), /directional interfaces/);
});
test('distinct connected government service diagrams pass, notes cannot satisfy visible evidence', async () => {
  const slides = [
    flow('Architecture', ['Citizen portal', 'API gateway', 'Civil registry']),
    flow('Deployment', ['Edge node', 'Private cloud', 'Database cluster']),
    flow('Onboarding', ['Assess service', 'Test process', 'Approve pilot']),
  ];
  const { issues, result, pages, scenes } = await check(slides);
  assert.deepEqual(issues, []);
  scenes[0].visible = ['Missing qualifier'];
  assert.match(
    semanticReview(result.buffer, pages, result.review, slides, scenes, brief).join(' '),
    /visible evidence/,
  );
});
test('GBB inspector reconciliation checks native links and both decisions, including actual endpoint tampering', async () => {
  const task =
    'Architecture diagram showing both records converging on the inspector with distinct outcomes.';
  const slides: Slide[] = [
    {
      title: 'Architecture',
      type: 'exhibit',
      exhibit: {
        version: 1,
        blocks: [
          {
            kind: 'graph',
            nodes: ['Manifest', 'Declaration', 'Inspector', 'Release', 'Hold'].map((label, i) => ({
              id: 'a' + i,
              label,
            })),
            edges: [
              { from: 'a0', to: 'a2' },
              { from: 'a1', to: 'a2' },
              { from: 'a2', to: 'a3', label: 'Match' },
              { from: 'a2', to: 'a4', label: 'Mismatch' },
            ],
          },
        ],
      },
    },
  ];
  const { issues, result, pages, scenes } = await check(slides, task);
  assert.deepEqual(issues, []);
  const zip = openPackage(result.buffer);
  const path = 'ppt/slides/slide1.xml';
  zip.updateFile(path, Buffer.from(zip.readAsText(path).replace(/a:endCxn id="\d+"/, 'a:endCxn id="99999"')));
  assert.match(
    semanticReview(zip.toBuffer(), pages, result.review, slides, scenes, task).join(' '),
    /attachment/,
  );
  const swapped = structuredClone(scenes);
  swapped[0].links = [{ from: 'Inspector', to: 'Release', label: 'Mismatch' }];
  assert.match(
    semanticReview(result.buffer, pages, result.review, slides, swapped, task).join(' '),
    /branch label/,
  );
  const bad = structuredClone(slides),
    graph = bad[0].exhibit!.blocks[0];
  if (graph.kind === 'graph') graph.edges.pop();
  assert.match(
    semanticReview(result.buffer, pages, result.review, bad, scenes, task).join(' '),
    /both records/,
  );
});
test('atomic packing, bounded omissions and late callbacks', () => {
  const w = new DeckWorkspace('## plan\n~~~\n' + 'data '.repeat(900) + '\n~~~', topics);
  const packet = w.packet(300);
  assert.ok(packet.length <= 300);
  assert.ok(JSON.parse(packet).count);
  assert.doesNotMatch(packet, /data data/);
  w.close();
  assert.throws(() => w.review(['late']));
});
test('request boundaries isolate inherited revision capabilities', () => {
  const deckRun = { owner: 1, org: null, thread: 't', attempt: 'id', dependencies: 'fixture', topics };
  runWithContext({ deckRun, threadId: 't' }, () => {
    assert.equal(getRequestContext().deckRun, deckRun);
    for (const next of [{ threadId: 'b' }, { messageId: 'm' }, { organizationId: 2 }, { agentTask: 'test' }])
      runWithContext(next, () => assert.equal(getRequestContext().deckRun, undefined));
  });
});
test('unchanged native chart data, notes and slide content participate in the comparison', async () => {
  const slides: Slide[] = [
    {
      title: 'Test',
      type: 'chart',
      chartData: { chartType: 'bar', categories: ['A', 'B'], series: [{ name: 'Test', values: [1, 2] }] },
    },
  ];
  const { result } = await check(slides, '');
  const zip = openPackage(result.buffer);
  const name = zip.getEntries().find((e) => e.entryName.endsWith('.xlsx'))!.entryName;
  const book = openPackage(zip.readFile(name)!);
  book.updateFile('xl/worksheets/sheet1.xml', Buffer.from('<changed/>'));
  zip.updateFile(name, book.toBuffer());
  assert.notDeepEqual(pageSignatures(result.buffer, 1), pageSignatures(zip.toBuffer(), 1));
});
test('page targeting, structural edits, shared pagination, navigation and out-of-scope replacements', () => {
  assert.ok(editRequest('Improve slide 18'));
  assert.deepEqual(selectedPages('Change slides 2, 4–6 and 8.'), [2, 4, 5, 6, 8]);
  const deck = {
    title: 'Test',
    slides: [
      { title: 'Open', type: 'content' as const, content: 'Original', jump: { label: 'Last', slide: 3 } },
      flow('Workflow', ['a', 'b']),
      flow('Onboarding', ['1', '2']),
    ],
  };
  const data: SavedPlan = {
    deck,
    scenes: plan(deck, []),
    topics: [],
    pages: ['s1', 's2', 's3'],
    changed: [],
    issues: [],
    protected: false,
  };
  const label = {
    series: '1',
    revision: 'a',
    digest: 'hash',
    head: 'a',
    output: 1,
    ordinal: 1,
    disposition: 'Draft',
    editable: true,
  };
  const select = (q: string) => baseFor(label, data, Buffer.alloc(0), q, []);
  const previous = select('Revise slide 2');
  const digest = fingerprint(previous.bytes);
  const checks = [1,2,3].map(page=>({page,model:'reviewer',key:'key'+page}));
  previous.data.reviewRecord={digest,pages:checks};
  assert.equal(reviewContinuity(previous).prior,undefined);
  const bound={...previous,label:{...previous.label,digest}};
  assert.deepEqual(reviewContinuity(bound).prior?.pages.map(p=>p.page),[1,3]);
  assert.equal(reviewContinuity({...bound,structural:true}).prior,undefined);
  assert.equal(reviewContinuity({...bound,indices:[]}).prior,undefined);
  assert.equal(reviewContinuity({...bound,bytes:Buffer.from('changed')}).prior,undefined);
  delete previous.data.reviewRecord;
  const change = structuredClone(deck);
  change.slides[0].title = 'Tampered';
  change.slides[1].title = 'Edit';
  const next = merge(select('Revise slide 2'), change);
  assert.equal(next.deck.slides[0].title, 'Open');
  assert.equal(next.deck.slides[1].title, 'Edit');
  data.scenes[1].recovery = {reason:'layout',count:1};
  const restored = merge(select('Revise slide 2'), {...deck,slides:[{
    type:'exhibit',title:'Review',exhibit:{version:1,blocks:[{kind:'statement',text:'Ready'}]}
  }]});
  assert.deepEqual(restored.deck.slides[1].jump, {label:'Next',slide:3});
  delete data.scenes[1].recovery;
  const removed = merge(select('Remove slide 2'), { ...deck, revisionOrder: ['s1', 's3'] });
  assert.equal(removed.deck.slides[0].jump?.slide, 2);
  assert.throws(
    () => merge(select('Remove slide 3'), { ...deck, revisionOrder: ['s1', 's2'] }),
    /navigation/,
  );
  data.pages = ['s1', 's2', 's2', 's3'];
  assert.throws(() => select('Change slide 3'), /multi-page/);
});

test('reference slides and new presentations do not expand the authorized edit', () => {
  assert.deepEqual(selectedPages('Improve slide 18 to match slide 4.'), [18]);
  assert.deepEqual(selectedPages('Update slide 18, leave slides 1–17 and 19 unchanged.'), [18]);
  assert.equal(editRequest('Create a presentation and add a diagram.'), false);
});
test('required evidence survives recovery and one malformed scene does not remove other goals', async () => {
  const slide = flow('Workflow', ['Verify', 'Decide']);
  slide.processData!.steps[0].description = 'Inspect shipping records';
  const story = {
    title: 'Decision',
    slides: [slide, slide],
    storyboard: [
      { question: 'Which records?', takeaway: 'Both', visual: 'flow', visible: ['Inspect shipping records'] },
      {} as never,
    ],
  };
  const intent = plan(story, []);
  assert.equal(intent[0].derived, false);
  assert.equal(intent[1].derived, true);
  assert.ok(recoverLayout(story, [1], []));
  assert.equal(recoverLayout({ ...story, intent }, [1], []), undefined);
  const w = new DeckWorkspace('Decide', []);
  w.bind(intent);
  assert.equal(w.intents()[0].question, 'Which records?');
  w.close();
});
