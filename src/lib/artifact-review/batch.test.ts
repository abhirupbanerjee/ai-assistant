import test from 'node:test';
import assert from 'node:assert/strict';
import { requestedFiles, checkDeliveredSet } from './batch';
import { peer } from './turn';

test('multi-file inference excludes alternatives, source documents and incidental words', () => {
  for (const text of [
    'Generate two files, a Word or Excel report.',
    'Create files from the Excel workbook and Markdown memo.',
    'Create two files for the same PDF format. Use a two-word title.',
    'Make files in Markdown, not Word.',
    'Prepare two files, Word, PDF and Excel.',
    'Create two files by converting the attached PDF into Word and Markdown.',
  ])
    assert.deepEqual(requestedFiles(text), [], text);
  assert.deepEqual(
    requestedFiles(
      'Generate two independent downloadable files. Emit xlsx_gen first and doc_gen second. Use a two-word label. Markdown memo.',
    ),
    ['xlsx', 'md'],
  );
  assert.deepEqual(requestedFiles('Generate four downloadable files. Workbook, Word, PDF, Markdown.'), [
    'xlsx',
    'docx',
    'pdf',
    'md',
  ]);
});

test('final set checks registered receipts, drafts, duplicate use of a peer and conflicting totals', () => {
  const book = peer('xlsx', 'a', 'Seats returned: 60');
  const memo = peer('md', 'b', 'Seats returned: 60');
  const outputs = [book, memo].map(({ format, digest }) => ({
    document: { fileType: format, digest },
    review: { passed: true, digest },
  }));
  assert.equal(checkDeliveredSet(outputs, [memo, book]), '');
  assert.match(checkDeliveredSet(outputs, [book]), /could not/);
  assert.match(checkDeliveredSet([outputs[1], outputs[1]], [book, memo]), /could not/);
  assert.match(checkDeliveredSet(outputs, [book, peer('md', 'b', 'Seats returned: 59')]), /Conflicting/);
  assert.match(
    checkDeliveredSet(outputs, [book, peer('md', 'b', 'Seats returned: 59')]),
    /seats returned.*60 vs 59/,
  );
  outputs[1].review.passed = false;
  assert.match(checkDeliveredSet(outputs, [book, memo]), /could not/);
});
