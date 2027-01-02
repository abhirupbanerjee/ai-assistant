// Run in Node 24 with node --test scripts/test-transitive-dependencies.cjs.
// Use each consumer's dependency tree, including nested copies, without provider access.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Readable } = require('node:stream');

const from = consumer => createRequire(require.resolve(consumer));

test('Transformers decodes and resizes PNGs with the app Sharp', async () => {
  assert.equal(from('@xenova/transformers').resolve('sharp'), require.resolve('sharp'));
  const { RawImage } = await import('@xenova/transformers');
  const bytes = await require('sharp')({
    create: { width: 8, height: 6, channels: 3, background: 'blue' },
  }).png().toBuffer();
  const source = await RawImage.fromBlob(new Blob([bytes]));
  const result = await source.resize(4, 3);
  assert.deepEqual(result.size, [4, 3]);
  assert.deepEqual([...result.data.slice(0, 3)], [0, 0, 255]);
  await assert.rejects(RawImage.fromBlob(new Blob(['not an image'])));
});

test('the ONNX Web schema can encode and decode tensor dimensions and data', () => {
  const { onnx } = from('onnxruntime-web')('onnx-proto');
  const { TensorProto } = onnx;
  const original = TensorProto.create({ dims: [1, 2], dataType: 1, floatData: [0.25, 0.75] });
  const bytes = TensorProto.encode(original).finish();
  const tensor = TensorProto.decode(bytes);
  assert.deepEqual(tensor.dims.map(Number), [1, 2]);
  assert.deepEqual(tensor.floatData, [0.25, 0.75]);
  assert.throws(() => TensorProto.decode(bytes.subarray(0, bytes.length - 1)));
});

test('ExcelJS can generate a workbook and stream it back through unzipper', async () => {
  const Excel = require('exceljs');
  const workbook = new Excel.Workbook();
  const sheet = workbook.addWorksheet('Quarter');
  sheet.addRow(['Region', 'Total']);
  sheet.addRow(['East', 42]);
  const bytes = await workbook.xlsx.writeBuffer();
  const reader = new Excel.stream.xlsx.WorkbookReader(Readable.from([bytes]));
  const rows = [];
  for await (const worksheet of reader) {
    for await (const row of worksheet) rows.push(row.values.slice(1));
  }
  assert.deepEqual(rows, [['Region', 'Total'], ['East', 42]]);
  const uuid = from('exceljs')('uuid');
  assert.equal(uuid.version(uuid.v4()), 4);
});

test('archive expansion and cleanup keep their respective glob APIs', async t => {
  const cwd = await fs.mkdtemp(join(tmpdir(), 'archive-files-'));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  for (const file of ['a.txt', 'b.txt', 'keep.csv']) await fs.writeFile(join(cwd, file), file);
  const file = from('archiver-utils')('./file');
  assert.deepEqual(file.expand({ cwd }, ['{a,b}.txt', '!b.txt']), ['a.txt']);
  const { rimraf } = from('gaxios')('rimraf');
  await rimraf('*.txt', { glob: { cwd } });
  assert.deepEqual(await fs.readdir(cwd), ['keep.csv']);
});

test('Mermaid can render math and PowerPoint accepts a real PNG', async () => {
  const { pathToFileURL } = require('node:url');
  const { default: katex } = await import(pathToFileURL(from('mermaid').resolve('katex')));
  assert.match(katex.renderToString('x^2'), /<math/);
  const PptxGenJS = require('pptxgenjs');
  const deck = new PptxGenJS();
  const png = await require('sharp')({
    create: { width: 3, height: 2, channels: 3, background: 'green' },
  }).png().toBuffer();
  deck.addSlide().addImage({ data: 'data:image/png;base64,' + png.toString('base64'), x: 1, y: 1, w: 3, h: 2 });
  const zip = new (require('adm-zip'))(await deck.write({ outputType: 'nodebuffer' }));
  const image = zip.getEntries().find(entry => entry.entryName.startsWith('ppt/media/') && !entry.isDirectory);
  const { imageSize } = from('pptxgenjs')('image-size');
  const { width, height } = imageSize(image.getData());
  assert.deepEqual([width, height], [3, 2]);
});

test('local scanner and SendGrid share Axios and scanner auth stays on internal requests', async t => {
  const scanner = from('sonarqube-scanner');
  assert.equal(scanner.resolve('axios'), from('@sendgrid/client').resolve('axios'));
  const request = scanner('./request');
  t.after(() => request.resetAxios());
  await request.initializeAxios({
    'sonar.scanner.apiBaseUrl': 'https://scanner.invalid',
    'sonar.token': 'local-fixture',
  });
  const adapter = async config => ({ status: 200, config, data: config.headers.get('Authorization') });
  assert.equal((await request.fetch({ url: '/status', adapter })).data, 'Bearer local-fixture');
  assert.equal((await request.fetch({ url: 'https://assets.invalid/tool', adapter })).data, undefined);
});

test('Azure identity accepts the upgraded MSAL client without fetching a token', () => {
  const { ClientSecretCredential } = require('@azure/identity');
  const credential = new ClientSecretCredential('tenant.invalid', 'test-client', 'fixture');
  assert.equal(typeof credential.getToken, 'function');
});

test('Qdrant can read collections through its Undici dispatcher', async t => {
  const { createServer } = require('node:http');
  const { once } = require('node:events');
  const { QdrantClient } = require('@qdrant/js-client-rest');
  const result = { collections: [{ name: 'fixture' }] };
  const server = createServer((req, res) => {
    const ok = req.url === '/collections' && req.method === 'GET';
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ result, status: 'ok', time: 0 }));
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const client = new QdrantClient({
    host: '127.0.0.1', port: server.address().port, checkCompatibility: false, timeout: 5000,
  });
  assert.deepEqual(await client.getCollections(), result);
});
