// For locally generated, trusted export bundles only. Run with the shared
// basename of .pptx, .pdf and -review.json. Never follow URLs from the deck.
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { resolve } = require('node:path');
const sharp = require('sharp');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function review(base) {
  const report = JSON.parse(fs.readFileSync(base + '-review.json', 'utf8'));
  const pptx = fs.readFileSync(base + '.pptx'),
    pdf = fs.readFileSync(base + '.pdf');
  const count = report.pages;
  if (
    report.digest !== hash(pptx) ||
    report.production?.pdfDigest !== hash(pdf) ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 100 ||
    report.manifest?.length !== count
  )
    throw Error('Stale or incomplete presentation preview.');
  const output = base + '-images-' + report.digest.slice(0, 12);
  fs.mkdirSync(output, { recursive: true, mode: 0o700 });
  const pages = [],
    tiles = [];
  for (let i = 0; i < count; i++) {
    const bytes = execFileSync(
      'pdftoppm',
      ['-singlefile', '-f', String(i + 1), '-l', String(i + 1), '-scale-to', '1280', '-png', base + '.pdf'],
      { timeout: 12000, maxBuffer: 8 * 1024 * 1024 },
    );
    const png = sharp(bytes, { limitInputPixels: 1800000 });
    if ((await png.stats()).channels.slice(0, 3).every((c) => c.max - c.min < 8))
      throw Error('Blank page ' + (i + 1));
    const name = String(i + 1).padStart(2, '0') + '.png';
    fs.writeFileSync(output + '/' + name, bytes);
    pages.push({ id: report.manifest[i].id, name, digest: hash(bytes) });
    tiles.push({
      input: await png.resize(484, 272, { fit: 'contain', background: '#ffffff' }).png().toBuffer(),
      left: (i % 3) * 492 + 4,
      top: Math.floor(i / 3) * 280 + 4,
    });
  }
  const sheet = await sharp({
    create: { width: 1476, height: Math.ceil(count / 3) * 280, channels: 3, background: '#CBD1D2' },
  })
    .composite(tiles)
    .jpeg({ quality: 94 })
    .toBuffer();
  fs.writeFileSync(output + '/overview.jpg', sheet);
  fs.writeFileSync(
    output + '/index.json',
    JSON.stringify({ pptx: report.digest, pdf: hash(pdf), overview: hash(sheet), pages }, null, 2),
  );
  console.log(output);
}
(async () => {
  for (const input of process.argv.slice(2)) await review(resolve(input));
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
