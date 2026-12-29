import assert from 'node:assert/strict';
import test from 'node:test';
import { openPackage, readSlides } from '../projects/office';
import { diagramChoice } from './diagram-choice';
import { sealReview } from './disposition';
import { plan } from './intent';
import { nativeEquivalent } from './mermaid';
import { produce } from './produce';
import { baseFor, editorContext, merge, revisionLayout, type SavedPlan } from './revisions';
import { completeExhibits, correctionPrompt, type DeckLabel } from './selection';
import { semanticReview } from './semantic-review';
import { storyboard, type Frame } from './storyboard';
import { presentationCheck } from './turn';
import { balancedLimit, workflowPages } from './workflow-pages';

const label: DeckLabel = {
  output: 1,
  revision: 'v1',
  head: 'v1',
  ordinal: 1,
  digest: 'digest',
  editable: true,
  series: 'series',
  disposition: 'Draft',
};

function saved(slides: Frame[], pages: number[]): SavedPlan {
  const deck = { title: 'Service review', slides };
  return {
    deck,
    scenes: plan(deck, []),
    pages: pages.map((n) => 's' + n),
    topics: [],
    issues: [],
    changed: [],
    protected: false,
  };
}

test('37-page retry expands the saved finding list, leaving manual edits and comments scoped', () => {
  const sources = [
    1, 2, 3, 4, 5, 5, 5, 6, 7, 7, 8, 9, 9, 10, 11, 11, 12, 12, 13, 14, 15, 16, 16, 16, 17, 17, 18, 18, 19, 19,
    20, 21, 21, 22, 22, 23, 24,
  ];
  const affected = [3, 4, 5, 6, 11, 12, 13, 14, 15, 17, 19, 20, 21, 22, 25, 27, 29, 31, 32, 33, 34, 36, 37];
  const data = saved(
    Array.from({ length: 24 }, (_, i): Frame =>
      [8, 14, 20].includes(i + 1)
        ? { type: 'mermaid', title: 'Flow', mermaid: 'flowchart LR\nA --> B' }
        : { type: 'content', title: 'Item ' + i, content: 'Context' },
    ),
    sources,
  );
  const select = (q: string, comments: number[] = []) => baseFor(label, data, Buffer.alloc(0), q, comments);
  const all = completeExhibits(affected, sources);
  assert.deepEqual(
    all.filter((n) => !affected.includes(n)),
    [7, 16, 18, 23, 24, 26, 28, 30, 35],
  );
  const retry = select(correctionPrompt(all));
  assert.deepEqual(select(correctionPrompt(affected)).indices, retry.indices);
  assert.equal(retry.indices.length, 20);
  assert.match(editorContext(retry), /Return only the 20 complete replacement slides/);
  assert.throws(() => select('Revise slides 5 and 6'), /multi-page/);
  assert.throws(() => select(correctionPrompt([5, 6]) + ' Only these pages.'), /multi-page/);
  assert.throws(() => select(correctionPrompt([5, 6]), [5]), /multi-page/);
  assert.throws(() => select(correctionPrompt([38])), /outside/);
  const narrow = select(
    'Can there be better alternatives for native PowerPoint diagrams instead of all Mermaid diagrams?',
  );
  assert.deepEqual(narrow.indices, [7, 13, 19]);
  assert.deepEqual(
    revisionLayout(narrow, data.deck.slides).revisionPartCounts,
    data.scenes.map((s) => data.pages.filter((p) => p === s.id).length),
  );
});

test('a shorter revision retains all rows, complete exhibit spans and native page links', async () => {
  const rows = Array.from({ length: 6 }, (_, i) => [String(i), 'Evidence']);
  const table: Frame = { title: 'Evidence', type: 'table', tableData: { headers: ['Item', 'Check'], rows } };
  const end: Frame = { title: 'Summary', type: 'closing' };
  const data = saved([table, end], [1, 1, 2]);
  Object.assign(data.deck, { theme: 'corporate' });
  const base = baseFor(label, data, Buffer.alloc(0), correctionPrompt([1]), []);
  const { deck } = merge(base, {
    title: 'Revision',
    slides: [{ ...table, title: 'Checklist', jump: { label: 'Finish', slide: 2 } }],
  });
  assert.equal(deck.theme, 'light');
  assert.equal(deck.accentColor, '1E2761');
  const original = storyboard(deck);
  assert.equal(original.pages.length, 2);
  const r = await produce({ ...deck, ...revisionLayout(base, deck.slides) });
  const record = sealReview(r.review, r.buffer);
  record.receipt = { ...record.receipt!, layoutPages: [1], evidencePages: [], exceptions: [], findings: [] };
  const check = presentationCheck(record, { digest: record.digest, revisionAvailable: true });
  assert.deepEqual(check.affected, [1]);
  assert.deepEqual(check.retryPages, [1, 2]);
  assert.deepEqual(
    r.plan.pages.map((s) => s.sourceIndex),
    [0, 0, 1],
  );
  assert.deepEqual(
    r.plan.pages.flatMap((s) => s.tableData?.rows ?? []),
    rows,
  );
  assert.equal(r.plan.pages[0].jump?.slide, 3);
  assert.throws(
    () => storyboard({ ...deck, slides: [end, end], ...revisionLayout(base, deck.slides) }),
    /exhibit used 2/,
  );
});

const journey: Frame = {
  type: 'mermaid',
  title: 'Application journey',
  mermaidMode: 'vector',
  mermaid: [
    'flowchart TB',
    'A[Find service] --> B[Sign in]',
    'B --> C{Access verified?}',
    'C -->|Yes| D[Request status]',
    'D --> E{Current?}',
    'E -->|Yes| F[Read status]',
    'F --> G{Next step?}',
    'G -->|Pending| H([No action])',
    'G -->|Ready for collection| I([Collect order])',
    'C -->|No| J([Get help])',
    'E -->|No| J',
  ].join('\n'),
};

test('a complaint about only seeing Mermaid is not an exclusive format instruction', () => {
  const data = saved([journey], [1]);
  const task =
    'I see only mermaid diagrams - can there be better alternatives for native PowerPoint diagrams instead of all mermaid diagrams';
  for (const request of [task, correctionPrompt([1])]) {
    const base = baseFor(label, data, Buffer.alloc(0), request, []);
    const revised = merge(base, data.deck);
    assert.deepEqual(revised.changed, ['s1']);
    assert.equal(revised.deck.slides[0].mermaidMode, 'auto');
    assert.equal(data.deck.slides[0].mermaidMode, 'vector');
  }
  const manual = baseFor(label, data, Buffer.alloc(0), 'Reword slide 1', []);
  assert.throws(() => merge(manual, data.deck), /did not change/);
});

test('mixed brief keeps technical artwork and converts dense business paths without losing decisions', async () => {
  const brief = 'Use native PowerPoint and Mermaid as required.';
  const auto = diagramChoice(journey, brief);
  assert.equal(auto.mermaidMode, 'auto');
  assert.equal(diagramChoice(journey, correctionPrompt([1])).mermaidMode, 'auto');
  assert.equal(diagramChoice(journey, 'Only Mermaid').mermaidMode, 'vector');
  assert.equal(diagramChoice(journey, brief + '\n' + journey.mermaid).mermaidMode, 'vector');
  assert.equal(diagramChoice(auto, brief + '\n' + journey.mermaid).mermaidMode, 'vector');
  assert.equal(
    diagramChoice(journey, 'Use a spread of native PowerPoint diagrams and Mermaid based on content')
      .mermaidMode,
    'auto',
  );
  assert.equal(diagramChoice(journey, 'Use native PowerPoint diagrams only').mermaidMode, 'native');
  const technical = diagramChoice({ ...journey, mermaid: 'sequenceDiagram\nUser->>Desk: Request' }, brief);
  const story = { title: 'Demo', slides: [auto] };
  const pages = storyboard({ ...story, slides: [auto, technical] }).pages;
  assert.deepEqual(
    pages.map((p) => p.type),
    ['process', 'mermaid'],
  );
  assert.equal(storyboard({ ...story, legacyFlows: new Set([1]) }).pages[0].type, 'mermaid');
  const result = await produce(story, { allowTextHints: true });
  const zip = openPackage(result.buffer);
  const xml = zip.readAsText('ppt/slides/slide1.xml');
  assert.equal(xml.match(/<a:stCxn /g)?.length, 10);
  assert.equal(xml.match(/<a:endCxn /g)?.length, 10);
  assert.ok(result.plan.pages[0].diagram!.parts.filter((p) => p.kind === 'text').every((p) => p.size! >= 10));
  assert.match(zip.readAsText('ppt/notesSlides/notesSlide1.xml'), /Ready for collection/);
  assert.deepEqual(
    semanticReview(
      result.buffer,
      readSlides(result.buffer, true),
      result.review,
      [auto],
      plan(story, []),
      brief,
    ),
    [],
  );
  assert.equal(
    nativeEquivalent({ ...auto, mermaid: auto.mermaid + '\nclassDef action fill:#eef' }),
    undefined,
  );
});

test('rebalance reciprocal exchanges without changing page count or dropping links', () => {
  const nodes = ['User', 'Desk', 'Portal', 'Hub', 'Office', 'Audit'].map((label, i) => ({
    id: String(i),
    label,
  }));
  const edges = [
    [0, 2],
    [1, 2],
    [2, 3],
    [3, 4],
    [4, 3],
    [3, 2],
    [2, 0],
    [2, 1],
    [5, 3],
  ].map(([from, to]) => ({ from: String(from), to: String(to) }));
  const s: Frame = {
    title: 'Operating model',
    type: 'exhibit',
    exhibit: { version: 1, blocks: [{ kind: 'graph', nodes, edges }] },
  };
  const limit = balancedLimit(s, 5, 3, true);
  assert.equal(limit, 4);
  const parts = workflowPages(s, limit, 5, true)!;
  assert.equal(parts.length, 3);
  const lists = parts.flatMap((p) => p.exhibit!.blocks.flatMap((b) => (b.kind === 'graph' ? [b.edges] : [])));
  assert.deepEqual(
    lists.map((l) => l.length),
    [5, 4],
  );
  assert.deepEqual(new Set(lists.flat()), new Set(edges));
});
