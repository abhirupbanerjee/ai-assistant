// Offline regression for the shared XML parser and the scanner's ZIP override.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Document, Packer, Paragraph } = require('docx');
const mammoth = require('mammoth');
const { openPackage } = require('../src/lib/projects/office');

test('generated Office packages are readable by both the app and Mammoth', async () => {
  const text = 'R&D <Review> — valid text';
  const doc = new Document({ sections: [{ children: [new Paragraph(text)] }] });
  const buffer = await Packer.toBuffer(doc);
  const part = openPackage(buffer).readAsText('word/document.xml');
  assert.match(part, /R&amp;D &lt;Review&gt;/);
  const result = await mammoth.extractRawText({ buffer });
  assert.equal(result.value.trim(), text);
  assert.throws(() => openPackage(Buffer.from('invalid package')));
  for (const consumer of ['mammoth', 'officeparser']) {
    const fromConsumer = createRequire(require.resolve(consumer));
    assert.equal(fromConsumer.resolve('@xmldom/xmldom'), require.resolve('@xmldom/xmldom'));
  }
});

test('the local Sonar scanner can still unpack tools using the app ZIP library', async t => {
  const fromScanner = createRequire(require.resolve('sonarqube-scanner'));
  assert.equal(fromScanner.resolve('adm-zip'), require.resolve('adm-zip'));
  const { extractArchive } = fromScanner('./file');
  const Zip = require('adm-zip');
  const folder = await fs.mkdtemp(join(tmpdir(), 'scanner-zip-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const source = join(folder, 'fixture.zip');
  const dest = join(folder, 'output');
  const zip = new Zip();
  zip.addFile('bin/fixture.txt', Buffer.from('ok'));
  zip.writeZip(source);
  await extractArchive(source, dest);
  assert.equal(await fs.readFile(join(dest, 'bin/fixture.txt'), 'utf8'), 'ok');
});
