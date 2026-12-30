import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alternative, choose, familyFor, packs, resolve, starters, variation, pilot } from './catalog';
import { storyboard, type Story, type Frame } from '../pptxgen/storyboard';
import { plan } from '../pptxgen/intent';
import { DeckWorkspace } from '../pptxgen/workspace';
import { example, specimen, referenceLayouts, scheduleSpecimen } from './examples';
import { score, visualPass } from './certify';
import { produce } from '../pptxgen/produce';
import { openPackage } from '../projects/office';
import { freeze } from './store';
import { researchCap, researchStartMicros } from './limits';

test('56 distinct templates with valid short, normal and dense examples', () => {
  assert.equal(new Set(starters.map((d) => d.id)).size, 56);
  for (const p of packs)
    for (const size of ['short', 'normal', 'dense'] as const) {
      const pages = storyboard(specimen(p.layouts, size)).pages;
      assert.deepEqual(
        pages.map((f) => f.design?.id),
        p.layouts.map((d) => d.id),
      );
    }
});
test('select a shared compatible structure with the author tag while retaining one brand', () => {
  const slides: Frame[] = [
    { type: 'content', title: 'CV', content: 'Profile' },
    { type: 'process', title: 'Stages' },
  ];
  const story: Story = { title: 'Government tender', slides };
  const pool = choose(story, starters)!;
  assert.equal(familyFor(story), 'proposal');
  const intent = plan(
    {
      title: story.title,
      slides,
      storyboard: slides.map((s) => ({
        question: s.title,
        takeaway: 'Example',
        visual: 'Diagram',
        templateId: 'intake-process',
        familyTag: 'consulting' as const,
      })),
    },
    [],
  );
  resolve(slides, pool, intent);
  assert.equal(slides[0].design?.id, 'key-personnel-cv');
  assert.equal(slides[1].design?.id, 'intake-process');
  assert.equal(pool.pack.family, 'proposal');
  assert(!choose({ ...story, request: 'Follow the supplied template' }, starters));
  assert(!choose({ ...story, legacyStyle: true }, starters));
  resolve(slides, undefined);
  assert(!slides.some((f) => f.design));
});
test('the chat workspace keeps the story and its compatible visual together through export', async () => {
  const slides: Frame[] = [
    {
      type: 'content',
      title: 'Causes of delay',
      content: 'Missing records\nAddress errors\nIncomplete forms',
    },
    {
      type: 'process',
      title: 'Check a renewal',
      processData: {
        steps: [
          { number: 1, title: 'Check the file' },
          { number: 2, title: 'Request missing records' },
        ],
      },
    },
  ];
  const title = 'Ministry proposal';
  const rows = plan(
    {
      title,
      slides,
      storyboard: [
        {
          question: 'Why are renewals delayed?',
          takeaway: 'Officers found three causes.',
          visual: 'Number the three findings.',
          transition: 'How can officers spot missing records?',
          templateId: 'discovery-findings',
          familyTag: 'consulting',
        },
        {
          question: 'What does an officer check?',
          takeaway: 'Check the file before requesting records.',
          visual: 'Two steps.',
          templateId: 'key-personnel-cv',
          familyTag: 'proposal',
        },
      ],
    },
    [],
  );
  const workspace = new DeckWorkspace(title, []);
  try {
    workspace.bind(rows);
    const intent = workspace.intents();
    for (const key of ['templateId', 'familyTag', 'question', 'takeaway', 'visual', 'transition'] as const)
      assert.equal(intent[0][key], rows[0][key]);
    const story = { title, slides, intent };
    const result = await produce({ ...story, designLibrary: choose(story, starters) });
    assert.equal(result.plan.pages[0].design?.id, 'discovery-findings');
    assert.equal(result.plan.pages[1].design?.id, 'delivery-approach');
    assert.equal(result.review.manifest?.[0].designFamily, 'proposal');
    const xml = openPackage(result.buffer).readAsText('ppt/slides/slide1.xml');
    assert(xml.includes('name="Index 0"'));
    assert(!xml.includes('How can officers spot missing records?'));
    assert(!storyboard(story).pages.some((p) => p.design));
  } finally {
    workspace.close();
  }
});

test('research has no free text, unsupported components or out-of-range type sizes', () => {
  const d = starters[0],
    v = variation.strip().parse(d);
  assert.equal(alternative(d, v, 2).version, 2);
  for (const extra of [
    { code: 'eval' },
    { url: 'https://example.org' },
    { recipe: 'plot' },
    { heading: 3 },
    { id: 'override' },
  ])
    assert.throws(() => alternative(d, { ...v, ...extra }, 2));
});
test('blind pilot requires nine wins and no family losing its majority', () => {
  const answers = Object.fromEntries(pilot.map((d) => [d.id, true]));
  const grades = (losses: number[]) =>
    score(answers, Object.fromEntries(pilot.map((d, i) => [d.id, losses.includes(i) ? 'b' : 'a'])));
  assert.equal(grades([0, 4, 8]).passed, true);
  assert.equal(grades([0, 1, 2]).passed, false);
  assert.equal(grades([0, 1, 4, 8]).passed, false);
  assert.throws(() => score(answers, {}));
  const win = { better: true, regression: false };
  assert(visualPass([win, win, { better: false, regression: false }]));
  assert(!visualPass([win, win, { better: false, regression: true }]));
});
test('monthly design research respects both a lower admin limit and the USD 10 ceiling', () => {
  assert.equal(researchStartMicros, 7_500_000);
  assert.equal(researchCap(1000), 10_000_000);
  assert.equal(researchCap(5000), 10_000_000);
  assert.equal(researchCap(500), 5_000_000);
  assert.equal(researchCap(0), 0);
});
test('proposal org structure, CV, process icons, return connector, RAG and costs survive native export', async () => {
  const s = specimen(referenceLayouts(packs[2].layouts));
  const result = await produce(s);
  const zip = openPackage(result.buffer);
  const slide = (n: number) => zip.readAsText('ppt/slides/slide' + n + '.xml');
  assert.equal((slide(5).match(/<p:cxnSp>/g) ?? []).length, 4);
  assert.equal((slide(13).match(/<a:stCxn /g) ?? []).length, 8);
  assert.equal((slide(13).match(/<a:endCxn /g) ?? []).length, 8);
  assert(slide(13).includes('No, add files'));
  assert.equal((slide(7).match(/name="Step \d+ symbol"/g) ?? []).length, 4);
  for (const name of ['Assignment 0', 'Assignment 1', 'Rina Cole']) assert(slide(6).includes(name));
  for (const colour of ['A32032', '8C4B00', '09634C']) assert(slide(16).includes(colour));
  assert(slide(17).includes('$120,000'));
  assert.equal(result.plan.pages.length, 19);
  for (let n = 8; n <= 11; n++) {
    const xml = slide(n);
    assert.equal((xml.match(/name="Phase symbol /g) ?? []).length, 4);
    for (const item of ['Objective', 'Activities', 'Deliverables', 'Outcomes']) assert(xml.includes(item));
    assert(!xml.includes('<p:pic>'));
  }
  const saved = freeze(s.designLibrary!, result.review);
  const copy = storyboard({ ...s, designLibrary: saved });
  assert.deepEqual(
    copy.pages.map((f) => f.design),
    result.plan.pages.map((f) => f.design),
  );
});
test('an edit restores immutable choices despite a new registry', () => {
  const d = starters[0],
    v = alternative(d, { ...variation.strip().parse(d), heading: 25 }, 2);
  const story = specimen([d]);
  const f = example(d);
  resolve([f], { ...story.designLibrary!, layouts: [v] });
  assert.equal(f.design?.version, 1);
  resolve([f], { ...story.designLibrary!, layouts: [v], redesign: [0] });
  assert.equal(f.design?.version, 2);
});

test('phase details are selected by the four roles, not for a generic icon grid', () => {
  const page = example(starters.find((d) => d.id === 'delivery-phase')!);
  const other = example(starters.find((d) => d.id === 'capability-map')!);
  const story = { title: 'Ministry proposal', slides: [page, other] };
  resolve(story.slides, choose(story, starters));
  assert.equal(page.design?.id, 'delivery-phase');
  assert.equal(other.design?.id, 'capability-map');
});

test('project Gantts group chronological work with delivery and approvals in editable rows', async () => {
  const story = scheduleSpecimen(starters);
  const result = await produce(story);
  const zip = openPackage(result.buffer);
  assert.equal(result.plan.pages.length, 3);
  for (const [i, page] of result.plan.pages.entries()) {
    const slide = zip.readAsText('ppt/slides/slide' + (i + 1) + '.xml');
    assert.equal((slide.match(/<p:grpSp>/g) ?? []).length, 13);
    assert.equal((slide.match(/name="Period \d+"/g) ?? []).length, [12, 26, 12][i]);
    assert.equal((slide.match(/name="Phase \d+"/g) ?? []).length, 5);
    assert(!slide.includes('<p:pic>'));
    assert(slide.includes('name="Schedule row 12 milestone ' + [12, 26, 12][i] + '"'));
    const marks = page.diagram!.parts.filter((v) => v.name.startsWith('Schedule row 13 meeting '));
    assert.equal(marks.length, [12, 13, 4][i]);
    const periods = page.diagram!.parts.filter((v) => /^Period \d+$/.test(v.name));
    for (const mark of marks) {
      const n = Number(mark.name.split(' ').pop());
      const period = periods[n - 1];
      assert(Math.abs(mark.x + mark.w / 2 - period.x - period.w / 2) < 1e-6);
    }
    const first = page.diagram!.parts.find((v) => v.name.startsWith('Schedule row 1 work '))!;
    const next = page.diagram!.parts.find((v) => v.name.startsWith('Schedule row 4 work '))!;
    assert(first.x + first.w < next.x);
  }
  assert(zip.readAsText('ppt/slides/slide3.xml').includes('Dec'));
});

test('Gantt order is stable within each phase, rejects invalid dates and retains all rows over page breaks', () => {
  const schedule = scheduleSpecimen(starters);
  const s = schedule.slides[0];
  const t = s.timelineData!;
  const saved = structuredClone(t.events);
  t.events = [saved[12], ...saved.slice(3, 12), saved[1], saved[2], saved[0]];
  const pages = () => storyboard({ title: 'Schedule', slides: [s] }).pages;
  assert.deepEqual(
    pages()[0].timelineData?.events.map((e) => e.title),
    saved.map((e) => e.title),
  );
  t.events = [
    ...saved.slice(0, -1),
    ...saved.slice(9, 12).map((e) => ({ ...e, phase: '5. Review' })),
    saved[12],
  ];
  const parts = pages();
  assert.equal(parts.length, 2);
  assert.equal(parts.flatMap((p) => p.timelineData!.events).length, t.events.length);
  for (const phase of new Set(t.events.map((e) => e.phase))) {
    assert.equal(parts.filter((p) => p.timelineData!.events.some((e) => e.phase === phase)).length, 1);
  }
  assert.equal(parts.at(-1)!.timelineData!.events.at(-2)!.phase, '5. Review');
  for (const date of ['0', '13', '2-1', '2-3,3-4', 'two']) {
    t.events = [{ ...saved[0], date }];
    assert.throws(pages);
  }
  t.events = [{ ...saved[0], kind: undefined }];
  assert.throws(pages);
});
