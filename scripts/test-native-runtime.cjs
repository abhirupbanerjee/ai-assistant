// Run from the app directory or pipe into node in the standalone image.
// Use only in-memory data. No provider credentials or model downloads are needed.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const app = createRequire(resolve('package.json'));

async function check() {
  const db = app('better-sqlite3')(':memory:');
  try {
    db.exec('CREATE TABLE sample(value INTEGER); INSERT INTO sample VALUES (42)');
    assert.equal(db.prepare('SELECT value FROM sample').get().value, 42);
  } finally {
    db.close();
  }

  const next = createRequire(app.resolve('next/package.json'));
  assert.equal(next.resolve('sharp'), app.resolve('sharp'), 'Next and app should share Sharp');
  const transformers = createRequire(app.resolve('@xenova/transformers'));
  assert.equal(transformers.resolve('sharp'), app.resolve('sharp'), 'Transformers must use the patched Sharp');
  const sharp = app('sharp');
  const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'green' } })
    .resize(4).png().toBuffer();
  assert.equal((await sharp(image).metadata()).width, 4);

  // Verify the standalone image contains ExcelJS and the streaming ZIP reader.
  const Excel = app('exceljs');
  const workbook = new Excel.Workbook();
  workbook.addWorksheet('Check').addRow(['Ready', 42]);
  const bytes = await workbook.xlsx.writeBuffer();
  const input = require('node:stream').Readable.from([bytes]);
  const rows = [];
  for await (const sheet of new Excel.stream.xlsx.WorkbookReader(input)) {
    for await (const row of sheet) rows.push(row.values.slice(1));
  }
  assert.deepEqual(rows, [['Ready', 42]]);

  const canvas = app('@napi-rs/canvas').createCanvas(4, 4);
  assert.ok(canvas.toBuffer('image/png').length > 0);
  const pdf = await import(pathToFileURL(app.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href);
  assert.equal(typeof pdf.getDocument, 'function');
  const ort = app('onnxruntime-node');
  assert.equal(typeof ort.InferenceSession.create, 'function');
  console.log('Native runtime checks passed', process.version, 'ABI', process.versions.modules);
}

check().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
