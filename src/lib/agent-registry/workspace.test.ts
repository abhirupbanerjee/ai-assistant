import test from 'node:test';
import { produce } from '../pptxgen/produce';
import { readSlides } from '../projects/office';
import { deckSummary } from '../pptxgen/turn';
import assert from 'node:assert/strict';
import { TeamWorkspace } from './workspace';
import { requestedDiagrams, deckChecks, textIssues } from './requirements';
import { runWithContext, getRequestContext } from '../request-context';
import { stepContext, writerEvidence } from './handoff';
import type { Card } from './catalogue';

const members = ['planner', 'researcher', 'critic'].map((role_family, i) => ({
  id: 'member-' + i,
  name: role_family,
  role_family,
}));
const brief = 'Create a PowerPoint with architecture, deployment and onboarding diagrams.';
const stamp = (step: number) => ({ step, revision: step > 3 ? 1 : 0, model: 'mock' });
function start(task = brief) {
  const w = new TeamWorkspace();
  w.start('run', members, task);
  return w;
}

test('both Suriname positions survive reviewer, compacted input and final writer with intact fences, table and URL', () => {
  const source = 'https://example.org/a?b=c';
  const topics = requestedDiagrams(brief);
  assert.deepEqual(topics, ['architecture', 'deployment', 'onboarding']);
  const diagrams = topics.map(
    (t) => '## ' + t + '\n~~~text\n' + (t + ' -> agency\n').padEnd(2910, 'x') + '\n# internal\n~~~\n',
  );
  const table = '| service | owner |\n|---|---|\n| A | B |';
  for (const [length, ...offsets] of [
    [60351, 20820, 26579, 33092],
    [58136, 21874, 27171, 34624],
  ]) {
    const w = start();
    let text = '';
    for (const [i, offset] of offsets.entries()) text = text.padEnd(offset - 1, 'x') + '\n' + diagrams[i];
    text = text.padEnd(length - table.length - 1, 'y') + '\n' + table;
    const cards = [text, 'research', 'review'].map((content) => ({
      agentName: 'X',
      artifact: { content },
    })) as Card[];
    for (const old of [stepContext(cards.slice(0, 2), ''), writerEvidence(cards, 64000)])
      for (const topic of topics) assert.ok(!old.includes('## ' + topic));
    w.commit(0, stamp(1), text, [], 'initial', undefined);
    w.commit(1, stamp(2), 'Verified the links.', [source], 'checked', undefined);
    const compact = w.packet(2, '', 12000);
    assert.ok(compact.length <= 12000);
    w.commit(2, stamp(3), 'Ready for further review.', [], 'reviewed', undefined);
    w.seal();
    for (const packet of [compact, w.writer(12000).split('\n')[2]]) {
      const body = JSON.parse(packet)
        .sections.map((s: string[]) => s[4])
        .join('\n');
      for (const d of diagrams) assert.ok(body.includes(d.slice(d.indexOf('~~~')).trim()));
      assert.ok(body.includes(table));
      assert.ok(packet.includes(source));
    }
    assert.deepEqual(w.issues(), []);
    w.close();
  }
});

test('an unseen section goes to the reviewer first, an edit returns to its owner then independent verification', () => {
  const w = start();
  w.commit(0, stamp(1), '## Architecture\n' + 'z'.repeat(8000) + '\n## Other\nKeep me', [], 'add', undefined);
  w.commit(1, stamp(2), 'Sources', ['https://example.org/'], 'add', undefined);
  const small = JSON.parse(w.packet(2, '', 1900));
  assert.match(small.omitted.join(' '), /S1@1/);
  const read = w.commit(2, stamp(3), 'Need detail', [], 'missing', { focus: 'S1@1' }, 0);
  assert.equal(read.resume, 2);
  assert.equal(read.reading, true);
  assert.equal(JSON.parse(w.packet(2, '', 12000)).focus.action, 'verify');
  const change = w.commit(2, stamp(4), 'Fix gateway', [], 'add gateway', { focus: 'S1@1' }, 0);
  assert.equal(change.reading, false);
  assert.equal(JSON.parse(w.packet(0)).focus.action, 'replace');
  assert.equal(w.commit(0, stamp(5), 'Portal → gateway', [], 'edited', undefined).resume, 2);
  assert.match(w.packet(2), /S1@2/);
  w.commit(2, stamp(6), 'Confirmed', [], 'fixed', undefined);
  w.seal();
  const text = w.writer(12000);
  assert.match(text, /Portal → gateway/);
  assert.match(text, /Keep me/);
  assert.doesNotMatch(text, /zzzzzz/);
  const history = w.history();
  assert.ok(history.versions.some((v) => v.body.includes('zzzzzz')));
  assert.equal(history.changes.at(-2)?.action, 'resolve');
  assert.equal(history.changes.at(-2)?.actor, 'member-2');
  assert.equal(history.changes.at(-2)?.target, 'S1@2');
  assert.deepEqual(w.issues(), []);
  w.close();
  w.close();
  assert.throws(() => w.history(), /expired/);
  assert.throws(() => w.writer(6000), /expired/);
});

test('reject forged, stale and unapproved section references, duplicate steps and writes after sealing', () => {
  const w = start();
  w.commit(0, stamp(1), 'Section', [], 'add', undefined);
  assert.throws(() => w.commit(0, stamp(1), 'bad', [], 'duplicate', undefined));
  w.commit(1, stamp(2), 'Second', [], 'add', undefined);
  for (const focus of ['S1@9', 'S2@1', 'S999@1', '../file']) {
    assert.throws(() => w.commit(2, stamp(3), 'bad', [], 'edit', { focus }, 0), /reference/);
  }
  w.commit(2, stamp(3), 'Unresolved', [], 'gap', { unresolved: true });
  w.seal();
  assert.throws(() => w.commit(2, stamp(4), 'illegal', [], 'bad', undefined));
  assert.match(w.issues().join(' '), /unresolved/);
});

test('append retains earlier text and citations even when headings repeat', () => {
  const w = start();
  w.commit(0, stamp(1), '## Decision\nPilot first', ['https://example.org/one'], 'initial', undefined);
  w.commit(0, stamp(2), '## Decision\nScale in stages', ['https://example.org/two'], 'additional', {
    mode: 'append',
  });
  const packet = w.packet(1);
  for (const term of ['Pilot first', 'Scale in stages', 'https://example.org/one', 'https://example.org/two'])
    assert.ok(packet.includes(term));
  assert.deepEqual(
    w.history().changes.map((change) => change.action),
    ['add', 'add'],
  );
  w.close();
});

test('keeps intervening required members and accounts for omitted source links', () => {
  const w = new TeamWorkspace();
  w.start('run', [members[0], { id: 'author', name: 'Editor', role_family: 'presenter' }, members[2]], brief);
  w.commit(0, stamp(1), 'Architecture', [], 'initial', undefined);
  w.commit(1, stamp(2), 'Proposal', ['https://example.org/' + 's'.repeat(3000)], 'edited', undefined);
  const packet = JSON.parse(w.packet(2, '', 1500));
  assert.equal(packet.omittedSources, 1);
  assert.deepEqual(packet.sources, []);
  w.commit(2, stamp(3), 'Revise', [], 'change', { focus: 'S1@1' }, 0);
  assert.equal(JSON.parse(w.packet(0, '', 68000, 'change')).focus, undefined);
  const result = w.commit(0, stamp(4), 'Architecture v2', [], 'updated', undefined);
  assert.equal(result.resume, undefined);
  w.close();
});

test('large atomic exhibits are flagged and never clipped or copied into another thread', () => {
  const w = start();
  w.commit(0, stamp(1), '## Architecture\n~~~text\n' + 'x'.repeat(70000) + '\n~~~', [], 'add', undefined);
  assert.doesNotMatch(w.packet(2), /xxxx/);
  w.seal();
  assert.match(w.issues().join(' '), /did not fit/);
  assert.doesNotMatch(w.writer(64000), /xxxx/);
  assert.ok(w.writer(120000).includes('x'.repeat(70000)));
  // A larger writer cannot clear an earlier reviewer's coverage gap.
  assert.match(w.issues().join(' '), /did not fit/);
  runWithContext({ threadId: 'a', teamDelivery: w }, () => {
    assert.equal(getRequestContext().teamDelivery, w);
    runWithContext({ threadId: 'b' }, () => assert.equal(getRequestContext().teamDelivery, undefined));
  });
  w.close();
});

test('diagram checklist respects exclusions, numbered lists and ordinary prose', () => {
  assert.deepEqual(requestedDiagrams('Discuss deployment without diagrams.'), []);
  assert.deepEqual(
    requestedDiagrams('Prepare diagrams:\n1. Solution architecture\n2. Deployment\n3. Service onboarding'),
    ['architecture', 'deployment', 'onboarding'],
  );
  assert.deepEqual(requestedDiagrams('Describe an onboarding approach.'), []);
  assert.equal(textIssues(['onboarding'], '## Onboarding\nDraft').length, 1);
  assert.deepEqual(textIssues(['onboarding'], '## Onboarding\nMap → Test'), []);
});

test('real PowerPoint package requires visible labelled diagram objects and does not count notes or placeholders', async () => {
  const prior = process.env.ARTIFACT_PREVIEW_ENABLED;
  try {
    process.env.ARTIFACT_PREVIEW_ENABLED = 'false';
    const required = requestedDiagrams(brief);
    const slides = required.map((title) => ({
      title,
      type: 'process' as const,
      processData: { steps: ['Map', 'Test', 'Approve'].map((title, i) => ({ number: i + 1, title })) },
    }));
    const result = await produce({ title: 'Services', slides });
    const check = deckChecks(required, readSlides(result.buffer, true), result.review, slides);
    assert.deepEqual(check, { issues: [], coverage: { architecture: 1, deployment: 2, onboarding: 3 } });
    const broken = [
      {
        title: 'Notes only',
        type: 'content' as const,
        content: 'Verification required',
        speakerNotes: 'Solution architecture',
      },
      ...slides.slice(1),
    ];
    const bad = await produce({ title: 'Architecture', slides: broken });
    const { issues } = deckChecks(required, readSlides(bad.buffer, true), bad.review, broken);
    assert.match(issues.join(' '), /Missing required architecture/);
    assert.match(issues.join(' '), /placeholder/);
    const message = deckSummary({ review: { ...bad.review, issues } });
    assert.match(message, /restore the missing architecture diagram/);
    assert.doesNotMatch(message, /Page 1|format ·|passed final/);
  } finally {
    if (prior === undefined) delete process.env.ARTIFACT_PREVIEW_ENABLED;
    else process.env.ARTIFACT_PREVIEW_ENABLED = prior;
  }
});
