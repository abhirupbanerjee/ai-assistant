// Called from test-design-library-db.cjs with an isolated database and fake credentials.
const assert = require('node:assert/strict');
const { starters, variation, resolve } = require('../src/lib/design-library/catalog');
const { example } = require('../src/lib/design-library/examples');
const { active, selection, freeze, storyboardAdvice } = require('../src/lib/design-library/store');
const { runOne } = require('../src/lib/design-library/runner');
const { dispatchDesign } = require('../src/lib/design-library/schedule');

module.exports = async ({ db, run, pool, manual, settings, signal, track, better, convert }) => {
  const base = starters.find((d) => d.id === manual.request.baseId);
  const plan = {
    style: { ...variation.strip().parse(base), heading: 23, spacing: 'compact' },
    carry: 'caseId',
    steps: [
      { template: base.id, question: 'context', transition: 'handoff', evidence: 'source', missing: 'flag' },
      {
        template: 'solution-design',
        question: 'transaction',
        transition: 'test',
        evidence: 'owner',
        missing: 'flag',
      },
    ],
  };
  const grade = { coherent: true, consistent: true, legible: true, meetsRequest: true, issues: [] };
  const mock = {
    ...better,
    generate: async () => plan,
    review: async (p, imgs) => {
      if (imgs.length === 2) return grade;
      assert.equal(imgs.length, 7);
      return (await better.review(p, imgs)).map((g) => ({ ...g, meetsA: true, meetsB: true }));
    },
  };
  const snapshot = async () => (await run()).json();
  const config = (await snapshot()).config;
  await require('./test-design-providers.cjs')({ db, pool, run, manual, config, signal });
  assert.equal(config.catalogue_reviewer, 'claude-sonnet-4-6');
  assert.equal(config.catalogue_weekly, true);
  assert.equal((await run({ ...settings, weekly: false })).status, 200);
  assert.equal((await run({ ...manual, confirmed: false })).status, 400);
  assert.equal((await run(manual)).status, 200);
  assert.equal((await run(manual)).status, 409);
  const result = await runOne(db, signal, track, mock);
  assert.equal(result.state, 'completed', result.detail);
  const snapshot1 = await snapshot();
  const [{ id, version, status }] = snapshot1.catalogue;
  assert.equal(status, 'pending');
  assert(snapshot1.sampleKeys.includes(id + '-v1-deck'));
  assert(!JSON.stringify(snapshot1).includes(manual.request.brief));
  assert(!(await active(db)).some((d) => d.id === id));
  const change = async (decision, v = version) =>
    (await run({ action: 'catalogue', id, version: v, decision })).status;
  assert.equal(await change('publish'), 200);
  assert.equal(await change('publish'), 409);
  assert.match(await storyboardAdvice(db, 'Solution architecture'), new RegExp(id));
  const old = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgres://test.invalid/mock';
  const story = {
    title: 'Solution architecture',
    request: 'Solution architecture',
    slides: [example(base)],
    intent: [{ templateId: id }],
  };
  const chosen = await selection('chat', story);
  assert.equal(chosen.storyboard.id, id);
  resolve(story.slides, chosen, story.intent);
  assert.equal(story.slides[0].design.id, id);
  const pinned = freeze(chosen, { manifest: [{ source: 1, design: story.slides[0].design }] });
  const { exchangePacket } = require('../src/lib/design-library/exchange');
  const exported = exchangePacket(base, starters, snapshot1.catalogue[0]);
  const proposal = { ...exported.template, draft: { ...plan, carry: 'owner' } };
  const revise = { ...manual, request: { ...manual.request, revise: id, storyboardOnly: true, proposal } };
  for (const [patch, expected] of [
    [{ revision: 5 }, 409],
    [{ script: 'unsafe' }, 400],
    [{ baseVersion: 9 }, 409],
  ]) {
    assert.equal(
      (await run({ ...manual, request: { ...revise.request, proposal: { ...proposal, ...patch } } })).status,
      expected,
    );
  }
  if (process.env.DESIGN_TEST_BROWSER === '1') await require('./test-design-browser.cjs')({ run, revise });
  else assert.equal((await run(revise)).status, 200);
  const revision = await runOne(db, signal, convert, {
    review: mock.review,
    search: async () => assert.fail('Import must skip search'),
    generate: async () => assert.fail('Import must skip authoring'),
  });
  assert.equal(revision.state, 'completed', revision.detail);
  assert.equal((await snapshot()).catalogue[0].evidence.author, 'Imported JSON');
  assert.equal(await change('publish', 2), 200);
  assert.equal((await selection('chat', story)).storyboard.version, 2);
  assert.equal(await change('restore'), 200);
  assert.equal((await selection('chat', story)).storyboard.version, 1);
  assert.equal(await change('disable'), 200);
  assert.equal(await storyboardAdvice(db, 'Solution architecture'), '');
  assert.deepEqual(
    await selection('chat', story, { task: 'Fix typo', data: { designLibrary: pinned } }),
    pinned,
  );
  if (old === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = old;
  assert.equal(await change('restore'), 200);
  assert.equal((await run(settings)).status, 200);
  await dispatchDesign(db, new Date('2028-02-07T10:00:00Z'));
  const weekly = await runOne(db, signal, convert, {
    ...mock,
    generate: async (p) => {
      assert(!p.includes('SECRET-CLIENT'));
      return { ...plan, script: 'bad' };
    },
  });
  assert.match(weekly.detail, /schema/);
  console.log(
    'PASS weekly and manual catalogue, editable deck, blind grades, approval, rollback, pinning and schema rejection',
  );
};
