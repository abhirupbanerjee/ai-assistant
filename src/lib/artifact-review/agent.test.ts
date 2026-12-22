import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { generateXlsx } from '../xlsxgen/xlsx-builder';
import { generatePdf } from '../docgen/pdf-builder';
import { DEFAULT_BRANDING } from '../docgen/branding';
import { runWithContextAsync } from '../request-context';
import type { ReviewOptions } from '../pptxgen/review-agent';
import { calculate, prepareWorkbook } from './workbook';
import { inReviewTurn, peers, conflicts, peer, facts } from './turn';
import { editDocument, syncMetric } from './documents';
import { pages } from './render';
import { policySchema } from './settings';
import { deckSettings } from './config';
import { review, digest, type Job } from './agent';

const policy = policySchema.parse({});
const model = { id: 'primary', maxInputTokens: 64000, maxOutputTokens: 4096, ceiling: 4 };
const clean = { checkedPages: [1], issues: [], edits: [] };
const reply = (data: unknown) => ({ content: JSON.stringify(data), tokens_used: 100 });
const reviewer = (complete: ReviewOptions['complete'] = async () => reply(clean)): ReviewOptions => ({
  autoCorrect: true,
  resolve: async () => model,
  backup: async () => ({ ...model, id: 'backup' }),
  complete,
});
const job = (s: string): Job<{ buffer: Buffer }> => ({
  format: 'md',
  title: 'Document',
  original: { buffer: Buffer.from(s) },
  inspect: async (v) => ({ text: v.buffer.toString(), images: [], issues: [] }),
  repair: async (v, edits) => ({ buffer: Buffer.from(editDocument(v.buffer.toString(), edits)) }),
});
const fix = {
  checkedPages: [1],
  issues: ['Typo'],
  edits: [{ op: 'replace', before: 'Revnue', after: 'Revenue' }],
};

test('defaults, model selection, correction bounds and policy validation', () => {
  assert.deepEqual(policy.reviewers, {});
  assert.equal(policy.imageRetries, 1);
  assert.equal(policy.cycles, 2);
  assert.equal(deckSettings({ reviewerModel: 'legacy' }, policy).reviewerModel, 'legacy');
  assert.equal(
    deckSettings({ reviewerModel: 'legacy' }, { ...policy, reviewers: { pptx: '' } }).reviewerModel,
    '',
  );
  for (const invalid of [
    { cycles: 3 },
    { enabled: 'false' },
    { imageRetries: 2 },
    { reviewers: { exe: 'other' } },
    { reviewers: { md: ' id' } },
  ])
    assert.equal(policySchema.safeParse(invalid).success, false);
});

test('rechecks changed bytes and accounts for both calls', async () => {
  let n = 0;
  const out = await review(job('Revnue report'), {
    policy,
    reviewer: reviewer(async () => reply(n++ ? clean : fix)),
  });
  assert.equal(out.candidate.buffer.toString(), 'Revenue report');
  assert.equal(out.review.passed, true);
  assert.equal(out.review.calls, 2);
  assert.equal(out.review.tokens, 200);
  assert.equal(out.review.costCeiling, 0.0008);
  assert.equal(out.review.digest, digest(out.candidate.buffer));
});

test('rejected changes leave the original, including its digest', async () => {
  for (const result of [fix, { ...clean, issues: ['Still wrong'] }, { ...clean, checkedPages: [2] }]) {
    let n = 0;
    const out = await review(job('Revnue report'), {
      policy,
      reviewer: reviewer(async () => reply(n++ ? result : fix)),
    });
    assert.equal(out.review.verified, 'draft');
    assert.equal(out.candidate.buffer.toString(), 'Revnue report');
    assert.equal(out.review.digest, digest(Buffer.from('Revnue report')));
  }
});

test('no fabricated numbers, injected markup, changed URL or ambiguous substitutions', () => {
  for (const [s, before, after] of [
    ['Net revenue 80', '80', '75'],
    ['area', 'area', '<b>'],
    ['https://test.com/path', 'path', 'past'],
    ['word word', 'word', 'ward'],
    ['test', 'test', 'lost'],
  ])
    assert.throws(() => editDocument(s, [{ op: 'replace', before, after }]));
});

test('requires physical page coverage and restarts backup at page one', async () => {
  const calls: string[] = [];
  const out = await review(
    {
      ...job('x'),
      format: 'pdf',
      inspect: async () => ({ text: 'x', issues: [], images: Array(11).fill('jpeg') }),
    },
    {
      policy,
      reviewer: reviewer(async (m, input) => {
        calls.push(m.id + input.images.length);
        if (calls.length === 2) throw Object.assign(Error('rate limit'), { status: 429 });
        return reply({
          ...clean,
          checkedPages: input.images.length === 10 ? Array.from({ length: 10 }, (_, i) => i + 1) : [11],
        });
      }),
    },
  );
  assert.equal(out.review.passed, true);
  assert.equal(out.review.backup, 'rate_limit');
  assert.deepEqual(calls, ['primary10', 'primary1', 'backup10', 'backup1']);
});

test('no model shopping for refusal, findings or an unknown verdict', async () => {
  for (const complete of [
    async () => {
      throw Error('refused');
    },
    async () => reply({ ...clean, checkedPages: [], issues: ['Incorrect price'] }),
    async () => reply({ ok: true }),
    async () => ({ content: 'I cannot assist with this request.', tokens_used: 3 }),
    async () => ({ content: 'Refused', tokens_used: 3 }),
  ]) {
    const out = await review(job('content'), { policy, reviewer: reviewer(complete) });
    assert.equal(out.review.passed, false);
    assert.equal(out.review.calls, 1);
    assert.equal(out.review.backup, undefined);
  }
});

test('no repairs or extra calls when disabled', async () => {
  for (const override of [{ enabled: false }, { cycles: 0 }, { autoCorrect: false }]) {
    const out = await review(job('Revnue'), {
      policy: { ...policy, ...override },
      reviewer: reviewer(async () => reply(fix)),
    });
    assert.equal(out.review.passed, false);
    assert.equal(out.review.calls, override.enabled === false ? 0 : 1);
  }
});

test('image regeneration is limited to one and must pass a fresh review', async () => {
  let builds = 0;
  const out = await review(
    {
      ...job('image'),
      format: 'image',
      inspect: async () => ({ text: '', images: ['jpg'], issues: [] }),
      repair: async () => ({ buffer: Buffer.from(String(++builds)) }),
    },
    {
      policy,
      reviewer: reviewer(async () =>
        reply({ ...fix, edits: [{ op: 'regenerate', instruction: 'Align the title' }] }),
      ),
    },
  );
  assert.equal(builds, 1);
  assert.equal(out.review.calls, 2);
  assert.equal(out.review.passed, false);
  assert.equal(out.candidate.buffer.toString(), 'image');
});

test('compares simultaneous outputs after persistence, blocks mismatch even with a clean review', async () => {
  await runWithContextAsync({ organizationId: 9, threadId: 'one', userId: 'a' }, async () => {
    const write = (text: string, success = true) =>
      inReviewTurn(async () => {
        const result = await review(job(text), { policy, reviewer: reviewer() });
        return JSON.stringify({ success, review: result.review });
      });
    await write('Net revenue: £400', false);
    assert.equal(peers(true).length, 0);
    const [x, y] = await Promise.all([write('Net revenue: £591.84'), write('Net revenue: £592.50')]);
    assert.equal(JSON.parse(x).review.passed, true);
    assert.equal(JSON.parse(y).review.passed, false);
    assert.match(JSON.parse(y).review.issues[0], /591.84/);
    assert.equal(peers(true).length, 1);
    assert.deepEqual(peers(false), []);
    for (const scope of [
      { organizationId: 10 },
      { threadId: 'two' },
      { userId: 'b' },
      { messageId: 'new' },
    ]) {
      await runWithContextAsync(scope, async () => assert.equal(peers(true).length, 0));
    }
  });
});
test('ambiguous labels, distinct periods and identical grouped figures are handled conservatively', () => {
  const prior = peer('xlsx', 'a', 'FY25 revenue\t1000');
  assert.deepEqual(conflicts(facts('FY25 revenue: 1,000.00'), [prior]), []);
  assert.equal(conflicts(facts('FY25 revenue: 1020'), [prior]).length, 1);
  assert.deepEqual(conflicts(facts('FY26 revenue: 1020'), [prior]), []);
  assert.deepEqual(facts('Income: 12\nIncome: 24'), []);
});
test('editable Excel formulas, caches, cross-sheet references and a missed total', async () => {
  const sheets = [
    {
      name: 'Sales data',
      headers: ['Name', 'Value'],
      rows: [
        ['Monday', 40],
        ['Tuesday', 60],
        ['Total', null],
      ],
      formulas: [{ cell: 'B4', formula: '=SUM(B2:B2)' }],
    },
    {
      name: 'Report',
      headers: ['Line', 'Amount'],
      rows: [
        ['Net revenue', null],
        ['Rate', null],
      ],
      formulas: [
        { cell: 'B2', formula: "=ROUND('Sales data'!$B$4*(1-3%)-60,2)" },
        { cell: 'B3', formula: '=B2-B2' },
      ],
    },
  ];
  const { buffer } = await generateXlsx({ sheets, filename: 'trial' });
  const item = await prepareWorkbook(buffer, sheets);
  assert.deepEqual(item.issues, []);
  assert.equal(item.repairs.length, 1);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(item.buffer as unknown as ExcelJS.Buffer);
  assert.equal(wb.worksheets[0].getCell('B4').formula, 'SUM(B2:B3)');
  assert.equal(wb.worksheets[1].getCell('B2').result, 37);
  assert.equal(wb.worksheets[1].getCell('B3').result, 0);
  assert.equal(wb.worksheets[0].getCell('B2').value, 40);
  assert.equal(sheets[0].formulas[0].formula, '=SUM(B2:B2)');
});
test('circular, missing, unsupported, non-finite formulas never become verified zeros', () => {
  const b = new ExcelJS.Workbook(),
    ws = b.addWorksheet('Data');
  for (const [i, formula] of ['A2', 'A1', '1/0', 'B4+1', 'WEBSERVICE(1)', 'SUM(1,2)*4'].entries())
    ws.getCell(i + 1, 1).value = { formula };
  assert.equal(calculate(b).length, 5);
  assert.equal(ws.getCell('A6').result, 12);
});
test('real PDF keeps the final row, column headings and complete page coverage', async () => {
  const { buffer } = await generatePdf({
    branding: { ...DEFAULT_BRANDING, enabled: false },
    title: 'Sales report',
    content:
      '| Description | Amount |\n|---|---|\n' +
      Array.from(
        { length: 50 },
        (_, i) => '| Printed row ' + i + ' contains a sentence that must wrap across lines | 25 |',
      ).join('\n'),
  });
  const view = await pages(buffer, 'pdf', AbortSignal.timeout(20000));
  assert.ok(view.images.length > 1);
  assert.deepEqual(view.issues, []);
  assert.match(view.text, /row 49/);
  assert.equal(view.text.match(/Description/g)?.length, view.images.length);
});

test('only verified workbook calculations can synchronize an unambiguous labelled scalar', () => {
  const sheet = {
    ...peer('xlsx', 'd', 'Net revenue\t591.84'),
    calculated: [{ label: 'net revenue', value: '591.84' }],
  };
  assert.equal(syncMetric('Net revenue: 592.5', 'Net revenue', [sheet], ''), 'Net revenue: 591.84');
  for (const text of ['Net revenue: 592.5%', 'Net revenue: $592.5', 'Net revenue: 592.5\nNet revenue: 123'])
    assert.throws(() => syncMetric(text, 'Net revenue', [sheet], ''));
  assert.throws(() => syncMetric('Net revenue: 592.5', 'Net revenue', [sheet], 'Use 592.5'));
  assert.throws(() => syncMetric('Net revenue: 592.5', 'Net revenue', [sheet, sheet], ''));
  assert.throws(() =>
    syncMetric('Net revenue: 592.5', 'Net revenue', [peer('md', 'd', 'Net revenue: 591.84')], ''),
  );
});

test('correction across two generated files uses a verified cached calculation and rebuilds the later file', async () => {
  await runWithContextAsync({ organizationId: 3, threadId: 'same' }, async () => {
    await inReviewTurn(async () => {
      const { review: report } = await review(
        {
          ...job('book'),
          format: 'xlsx',
          inspect: async () => ({
            text: 'Income\t24',
            calculated: [{ label: 'income', value: '24' }],
            images: ['jpeg'],
            issues: [],
          }),
        },
        { policy, reviewer: reviewer() },
      );
      return JSON.stringify({ success: true, review: report });
    });
    let calls = 0;
    await inReviewTurn(async () => {
      const result = await review(
        {
          ...job('Income: 26'),
          repair: async (item, edits, _, related) => ({
            buffer: Buffer.from(editDocument(item.buffer.toString(), edits, related)),
          }),
        },
        {
          policy,
          reviewer: reviewer(async (_, input) => {
            assert.match(input.data, /calculated/);
            return reply(calls++ ? clean : { ...fix, edits: [{ op: 'sync', label: 'income' }] });
          }),
        },
      );
      assert.equal(result.review.passed, true);
      assert.equal(result.candidate.buffer.toString(), 'Income: 24');
      return JSON.stringify({ review: result.review, success: true });
    });
    assert.equal(peers(true).length, 2);
  });
});

test('repairs only an unambiguous interior formula gap and preserves input rows', async () => {
  const sheets = [
    {
      name: 'Totals',
      headers: ['Name', 'Quantity', 'Price (£)', 'Line total'],
      rows: [
        ['a', 1, 5, null],
        ['b', 2, 3, null],
        ['c', 5, 5, null],
      ],
      formulas: [
        { cell: 'D2', formula: '=B2*C2' },
        { cell: 'D4', formula: '=B4*C4' },
      ],
    },
  ];
  const { buffer } = await generateXlsx({ sheets, filename: 'trial' });
  const item = await prepareWorkbook(buffer, sheets);
  assert.deepEqual(item.issues, []);
  assert.equal(item.repairs.length, 1);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(item.buffer as unknown as ExcelJS.Buffer);
  assert.equal(wb.worksheets[0].getCell('D3').formula, 'B3*C3');
  assert.equal(wb.worksheets[0].getCell('D3').result, 6);
  assert.match(wb.worksheets[0].getCell('C2').numFmt, /£/);
  assert.equal(sheets[0].rows[1][3], null);
  assert.match((await prepareWorkbook(buffer, sheets, false)).issues.join(), /Missing formula/);
});

test('unusable response or unsupported vision restarts once, preserving costs', async () => {
  for (const failure of ['blank', 'json', 'coverage', 'vision']) {
    const out = await review(
      { ...job('note'), format: 'pdf', inspect: async () => ({ images: ['jpg'], issues: [], text: 'note' }) },
      {
        policy,
        reviewer: reviewer(async (model) => {
          if (model.id === 'backup') return reply(clean);
          if (failure === 'vision')
            throw Object.assign(Error('This model does not support image input'), { status: 400 });
          if (failure === 'coverage') return reply({ ...clean, checkedPages: [] });
          return { content: failure === 'blank' ? null : '{', tokens_used: 30 };
        }),
      },
    );
    assert.ok(out.review.passed, failure);
    assert.equal(out.review.calls, 2);
    assert.equal(out.review.reviewer, 'backup');
    assert.equal(out.review.tokens, failure === 'vision' ? 100 : failure === 'coverage' ? 200 : 130);
  }
});
test('an invalid recheck cannot release an unchecked correction', async () => {
  let calls = 0;
  const out = await review(job('Revnue'), {
    policy,
    reviewer: reviewer(async () => (++calls === 1 ? reply(fix) : reply({ ...clean, checkedPages: [2] }))),
  });
  assert.equal(out.review.passed, false);
  assert.equal(out.review.calls, 3);
  assert.equal(out.candidate.buffer.toString(), 'Revnue');
});
test('review is scoped to this file and its request, without shipping a manifest if disabled', async () => {
  for (const crossFile of [true, false])
    await runWithContextAsync({ threadId: 't' }, async () =>
      runWithContextAsync({ artifactBatch: ['xlsx', 'md'] }, async () => {
        let received: string | undefined;
        const out = await review(job('note'), {
          policy: { ...policy, crossFile },
          reviewer: reviewer(async (_, i) => {
            received = JSON.parse(i.data.split('\n')[1]).batch;
            assert.match(i.system, /Other files/);
            return reply(clean);
          }),
        });
        assert.equal(out.review.passed, true);
        assert.deepEqual(received, crossFile ? ['xlsx', 'md'] : undefined);
      }),
    );
});
