import { test } from 'node:test';
import assert from 'node:assert/strict';
import { starters, ratio, resolve, choose, type Design } from './catalog';
import { bind, matchBoard, directions, type Entry } from './definitions';
import { exchangePacket, transfer, validateTransfer } from './exchange';
import { example } from './examples';
import { sceneSchema } from '../pptxgen/intent';
const base = starters.find((d) => d.id === 'decision-brief')!;
const packet = exchangePacket(base, starters);
const entry: Entry = {
  id: 'lib-0123456789abcdef',
  version: 1,
  definition: {
    schemaVersion: 1,
    topic: 'outcome-decision',
    baseId: base.id,
    draft: { ...packet.template.draft, regions: { names: 'claim-evidence', primaryPercent: 61 } },
    versions: [1, 1],
  },
};
test('Every starter exports an editable packet with closed template, evidence and bridge keys', () => {
  for (const d of starters) {
    const result = exchangePacket(d, starters).template;
    validateTransfer(result, d.id, undefined, starters);
  }
  for (const patch of [
    { code: 'bad' },
    { style: { ...packet.template.draft.style, css: 'bad' } },
    { steps: [] },
    { steps: packet.template.draft.steps.map((s) => ({ ...s, template: 'unknown' })) },
    { regions: { names: 'claim-evidence', primaryPercent: 85 } },
    { carry: 'injected' },
    { steps: [packet.template.draft.steps[0], packet.template.draft.steps[0]] },
  ]) {
    assert(
      !transfer.safeParse({ ...packet.template, draft: { ...packet.template.draft, ...patch } }).success,
    );
  }
});
test('Region weights, base recipes and dependency versions bind to trusted renderers', () => {
  const { design } = bind(entry, starters);
  assert.equal(ratio(design), 0.61);
  const update = exchangePacket(base, starters, entry).template;
  validateTransfer(update, base.id, entry.id, starters, entry);
  assert.throws(() => validateTransfer(update, base.id, entry.id, starters, { ...entry, version: 2 }));
  assert.throws(() =>
    bind(
      entry,
      starters.filter((d) => d.id !== base.id),
    ),
  );
  assert.throws(() => bind({ ...entry, definition: { ...entry.definition, versions: [2, 1] } }, starters));
  assert.throws(() =>
    bind(
      {
        ...entry,
        definition: {
          ...entry.definition,
          draft: { ...entry.definition.draft, regions: { names: 'left-right', primaryPercent: 55 } },
        },
      },
      starters,
    ),
  );
});
test('Only scoped, compatible, published definitions can change new decks', () => {
  const { design } = bind(entry, starters);
  const frames = [example(base)];
  const library = choose({ title: 'Test', slides: frames }, [...starters, design])!;
  resolve(frames, library);
  assert.notEqual((frames[0].design as Design)?.id, entry.id);
  const requested = sceneSchema.shape.templateId.parse(entry.id);
  assert.equal(requested, entry.id);
  assert.equal(sceneSchema.shape.templateId.parse('lib-bad'), undefined);
  assert.equal(matchBoard([entry], 'Avoid decision brief'), undefined);
  assert.equal(matchBoard([entry], 'Please add a decision brief')?.id, entry.id);
  assert.match(directions(entry), /lib-0123456789abcdef/);
  assert(!choose({ title: 'X', slides: frames, request: 'Use the supplied template' }, [design]));
});
