import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCSVBuffer } from './csv-handler';

test('CSV imports keep quoted fields, types, empty cells and short rows', () => {
  const parsed = parseCSVBuffer(Buffer.from(
    'Report\r\ncity;active;note\r\n"Nassau; NP";yes;"line 1\nline 2"\r\nFreeport;no\r\nAndros;;\r\n',
  ), { delimiter: ';', skipRows: 1 });
  assert.equal(parsed.rowCount, 3);
  assert.deepEqual(parsed.data, [
    { city: 'Nassau; NP', active: true, note: 'line 1\nline 2' },
    { city: 'Freeport', active: false, note: null },
    { city: 'Andros', active: null, note: null },
  ]);
  assert.deepEqual(parsed.sampleData, parsed.data);
});

test('CSV headers are own fields and short rows never inherit missing values', () => {
  const { data } = parseCSVBuffer(Buffer.from('city,constructor,toString,__proto__\nNassau,one,two,three\nFreeport'));
  assert.deepEqual(data[0], { city: 'Nassau', constructor: 'one', toString: 'two', ['__proto__']: 'three' });
  assert.deepEqual(data[1], { city: 'Freeport', constructor: null, toString: null, ['__proto__']: null });
});

test('CSV imports support headerless data and reject incomplete quotes', () => {
  assert.deepEqual(parseCSVBuffer(Buffer.from('Nassau,yes'), { hasHeader: false }).data, [{ 0: 'Nassau', 1: true }]);
  assert.throws(() => parseCSVBuffer(Buffer.from('city,active\n"Nassau,yes')), { code: 'CSV_QUOTE_NOT_CLOSED' });
});
