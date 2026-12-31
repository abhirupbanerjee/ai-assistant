import { imageInspection } from './media';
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

test('a clean file review cannot clear unresolved team findings', async () => {
  const teamDelivery = {
    issues: () => ['The team reported unresolved review items.'],
    writer: () => '',
    requirements: () => [],
  };
  const output = await runWithContextAsync({ teamDelivery }, () =>
    review(job('Current proposal'), { policy, reviewer: reviewer() }));
  assert.equal(output.review.passed, false);
  assert.equal(output.review.verified, 'draft');
  assert.match(output.review.issues.join(' '), /unresolved review items/);
});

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
    reviewer: reviewer(async () =>
      reply(n++ ? { ...clean, resolutions: [{ id: 1, evidence: 'Revenue now spelled correctly.' }] } : fix),
    ),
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
  assert.match(item.repairs[0], /B4.*SUM\(B2:B2\).*SUM\(B2:B3\)/);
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
            if (calls++) {
              assert.match(input.data, /priorFindings/);
              return reply({
                ...clean,
                resolutions: [{ id: 1, evidence: 'Income now matches the verified workbook at 24.' }],
              });
            }
            return reply({
              ...fix,
              issues: ['Income differs from workbook.'],
              edits: [{ op: 'sync', label: 'income' }],
            });
          }),
        },
      );
      assert.equal(result.review.passed, true);
      assert.equal(result.candidate.buffer.toString(), 'Income: 24');
      assert.match(result.review.correctedIssues!.join(' '), /from 26 to 24/);
      assert.match(result.review.correctedIssues!.join(' '), /Income differs/);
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

test('standalone images use the actual brief while embedded images retain slide context', async () => {
  const sharp = (await import('sharp')).default;
  const buffer = await sharp({ create: { width: 48, height: 48, channels: 3, background: 'red' } })
    .png()
    .toBuffer();
  const item = {
    success: true,
    provider: 'gemini' as const,
    model: 'example',
    enhancedPrompt: '',
    buffer,
    metadata: { width: 48, height: 48, format: 'png', sizeBytes: buffer.length },
  };
  const args = { prompt: 'Print at 4K with white border', aspectRatio: '16:9' as const };
  await runWithContextAsync({ userMessage: 'Draw a red square' }, async () => {
    const view = await imageInspection(item, args);
    assert.equal(view.source, undefined);
    assert.deepEqual(view.issues, ['Incorrect aspect ratio.']);
    assert.ok(view.images[0].length);
    assert.match((await imageInspection(item, args, true)).source!, /white border/);
  });
  assert.match((await imageInspection(item, args)).source!, /white border/);
});

const cosmetic = { page: 1, kind: 'spacing', area: 'body' };
test('cosmetic differences have no acceptance limit and cannot waive material problems', async () => {
  const result = async (minor: unknown[], issues: string[] = []) =>
    review(job('Example'), { policy, reviewer: reviewer(async () => reply({ ...clean, minor, issues })) });
  const notes = Array(35).fill(cosmetic);
  assert.equal((await result(notes)).review.minorCount, 35);
  assert.equal((await result(notes)).review.passed, true);
  assert.equal((await result(notes, ['Wrong price'])).review.passed, false);
  for (const minor of [
    { ...cosmetic, kind: 'accuracy' },
    { ...cosmetic, page: 9 },
    { ...cosmetic, message: 'wrong price' },
  ]) {
    const draft = await result([minor]);
    assert.equal(draft.review.passed, false);
    assert.equal(draft.review.backup, undefined);
  }
  const failed = await review(
    { ...job('Example'), inspect: async () => ({ text: 'Example', issues: ['Table overflow'], images: [] }) },
    { policy, reviewer: reviewer(async () => reply({ ...clean, minor: [cosmetic] })) },
  );
  assert.equal(failed.review.passed, false);
  assert.ok(failed.review.issues.includes('Table overflow'));
});

test('cosmetic requests cannot trigger edits, reinspection or image regeneration in any format', async () => {
  for (const format of ['md', 'docx', 'pdf', 'html', 'xlsx', 'chart', 'diagram', 'image'] as const) {
    let builds = 0;
    const out = await review(
      {
        ...job('sample'),
        format,
        inspect: async () => ({ text: 'sample', images: ['jpeg'], issues: [] }),
        repair: async (v) => {
          builds++;
          return v;
        },
      },
      {
        policy,
        reviewer: reviewer(async () =>
          reply({
            ...clean,
            minor: [cosmetic, { page: 1, kind: 'precision' }],
            edits: [{ op: 'regenerate', instruction: 'Align design' }],
          }),
        ),
      },
    );
    assert.equal(out.review.passed, true, format);
    assert.equal(out.review.calls, 1);
    assert.equal(out.review.checks, 1);
    assert.equal(out.review.edits, 0);
    assert.equal(builds, 0);
    const blocked = await review(
      { ...job('sample'), format, inspect: async () => ({ text: 'sample', images: ['jpeg'], issues: [] }) },
      {
        policy,
        reviewer: reviewer(async () =>
          reply({ ...clean, minor: [cosmetic], issues: ['Wrong currency', 'Wrong date'] }),
        ),
      },
    );
    assert.equal(blocked.review.passed, false, format);
    assert.deepEqual(blocked.review.issues, ['Wrong currency', 'Wrong date']);
  }
});

test('a clean-looking second pass cannot erase a discrepancy or hide a new one', async () => {
  for (const second of [
    clean,
    { ...clean, issues: ['Wrong period'] },
    { ...clean, resolutions: [{ id: 9, evidence: 'Unknown id' }] },
  ]) {
    let n = 0;
    const out = await review(job('Revnue'), {
      policy,
      reviewer: reviewer(async () => reply(n++ ? second : { ...fix, issues: ['Net income is incorrect'] })),
    });
    assert.equal(out.review.passed, false);
    assert.equal(out.candidate.buffer.toString(), 'Revnue');
    assert.ok(out.review.issues.includes('Net income is incorrect'));
    if (second.issues.length) assert.ok(out.review.issues.includes('Wrong period'));
    assert.deepEqual(out.review.correctedIssues, []);
  }
});

test('cosmetic findings accumulate across batches and cannot be erased by backup', async () => {
  for (const fail of [false, true]) {
    const out = await review(
      {
        ...job('body'),
        format: 'pdf',
        inspect: async () => ({ text: 'body', issues: [], images: Array(11).fill('jpeg') }),
      },
      {
        policy,
        reviewer: reviewer(async (_, input) => {
          const pages = input.data.split('\n')[0].match(/\d+/g)!.map(Number);
          if (fail && pages[0] === 11) throw Object.assign(Error('busy'), { status: 429 });
          return reply({ ...clean, checkedPages: pages, minor: [{ ...cosmetic, page: pages[0] }] });
        }),
      },
    );
    assert.equal(out.review.passed, !fail);
    assert.equal(out.review.calls, 2);
    assert.equal(out.review.backup, undefined);
    if (!fail) assert.equal(out.review.minorCount, 2);
  }
});

test('duplicate scalar statements and discrepancies between visible and native data prevent approval', async () => {
  for (const [source, visibleFacts] of [
    ['Income: 26\nIncome: 24', []],
    ['Income: 26', ['Income: 24']],
    ['Report', ['Income: 26', 'Income: 24']],
  ] as const) {
    const out = await review(job(source), {
      policy,
      reviewer: reviewer(async () => reply({ ...clean, visibleFacts })),
    });
    assert.equal(out.review.verified, 'draft');
    assert.match(out.review.issues.join(' '), /income.*(26.*24|24.*26)/);
  }
});

test('stale cached workbook values are disclosed when recalculated', async () => {
  const book = new ExcelJS.Workbook();
  const ws = book.addWorksheet('Sales');
  ws.getCell('B2').value = { formula: '3*4', result: 21 };
  const changed: string[] = [];
  assert.deepEqual(calculate(book, changed), []);
  assert.deepEqual(changed, ['Sales!B2 cached result changed from 21 to 12.']);
  assert.equal(ws.getCell('B2').result, 12);
  calculate(book, changed);
  assert.equal(changed.length, 1);
});

test('the report retains every valid discrepancy even if the response also contains an unsafe edit', async () => {
  const issues = Array.from({ length: 25 }, (_, i) => 'Row ' + (i + 1) + ' has the wrong currency');
  for (const edits of [[], [{ op: 'unsafe' }]]) {
    const out = await review(job('Results'), {
      policy,
      reviewer: reviewer(async () => reply({ ...clean, issues, edits })),
    });
    assert.equal(out.review.verified, 'draft');
    assert.equal(out.review.calls, 1);
    for (const issue of issues) assert.ok(out.review.issues.includes(issue));
  }
});

test('HTML review sends template context but keeps explicit exclusions enforceable', async () => {
  const metadata = ['Formal report · December 24, 2026', 'Generated December 24, 2026'];
  let recorded = false;
  const result = await runWithContextAsync({ userMessage: 'No dates or footer' }, () =>
    review({
      ...job('Example'), format: 'html',
      inspect: async () => ({
        text: metadata.join('\n'), source: 'Example', templateMetadata: metadata, images: ['image'], issues: [],
      }),
    }, {
      policy,
      reviewer: reviewer(async (_, input) => {
        const data = JSON.parse(input.data.slice(input.data.indexOf('{')));
        assert.deepEqual(data.templateMetadata, metadata);
        assert.match(input.system, /enforcing explicit restrictions on dates/);
        assert.equal(data.request, 'No dates or footer');
        recorded = true;
        return reply({ ...clean, issues: ['The footer includes a prohibited date.'] });
      }),
    }),
  );
  assert.ok(recorded);
  assert.equal(result.review.passed, false);
  assert.match(result.review.issues.join(' '), /prohibited date/);
});

test('image reviewer switch checks identical pixels, records both models and spends no regeneration', async()=>{
  const bytes=await (await import('sharp')).default({create:{width:80,height:45,channels:3,background:'#006688'}}).png().toBuffer();
  const calls:string[]=[];
  let edits=0;
  const candidate={buffer:bytes,success:true,model:'generator',provider:'gemini' as const,enhancedPrompt:'',
    metadata:{width:80,height:45,format:'png',sizeBytes:bytes.length}};
  const result=await review({
    original:candidate,format:'image',author:'generator',title:'Network',
    inspect:async v=>imageInspection(v,{prompt:'Network'}),
    repair:async()=>{edits++;return candidate;},
  },{policy:{...policy,reviewers:{image:'primary'},backupPinned:true},reviewer:reviewer(async(m,input)=>{
    calls.push(input.images[0]);
    if(m.id==='primary')throw Object.assign(Error('rate limit'),{status:429});
    return reply(clean);
  })});
  assert.equal(result.review.passed,true);
  assert.equal(result.review.requestedReviewer,'primary');
  assert.equal(result.review.reviewer,'backup');
  assert.equal(result.review.backup,'rate_limit');
  assert.equal(result.review.digest,digest(bytes));
  assert.ok(calls[0].length>50);
  assert.deepEqual(calls,[calls[0],calls[0]]);
  assert.equal(edits,0);
});
