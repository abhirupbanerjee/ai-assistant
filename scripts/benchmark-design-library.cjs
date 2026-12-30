// Deterministic, offline workload. Supply the frozen Last Call story as an optional second argument.
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { produce } = require('../src/lib/pptxgen/produce');
const { parseMarkdownToSlides } = require('../src/lib/pptxgen/markdown');
const { extractPdfPages } = require('../src/lib/artifact-preview/validation');
const { choose, starters, packs } = require('../src/lib/design-library/catalog');
const { freeze } = require('../src/lib/design-library/store');
const { pageSignatures } = require('../src/lib/pptxgen/revisions');
const { specimen, referenceLayouts } = require('../src/lib/design-library/examples');
const PDF = require('pdfkit');
const dir = path.resolve(process.argv[2] || 'artifacts/benchmarks');
fs.mkdirSync(dir, { recursive: true });
const source = Array.from(
  { length: 50 },
  (_, i) =>
    '# Office ' +
    (i + 1) +
    ' service review\nReview the permit queue for district ' +
    (i + 1) +
    '.\nRecord the number of incomplete requests.',
);
async function pdfSlides() {
  const doc = new PDF({ autoFirstPage: false }),
    chunks = [];
  const pdf = new Promise((resolve, reject) =>
    doc
      .on('data', (b) => chunks.push(b))
      .on('error', reject)
      .on('end', () => resolve(Buffer.concat(chunks))),
  );
  for (const s of source) doc.addPage().text(s);
  doc.end();
  const pages = await extractPdfPages(await pdf);
  return pages.map((p, i) => ({
    type: i ? 'content' : 'title',
    title: 'District ' + (i + 1),
    content: p.text.replace(/^#\s*/, ''),
  }));
}
async function check(name, story, count) {
  const convert = async (bytes) => {
    const file = path.join(dir, name + '.pptx');
    fs.writeFileSync(file, bytes);
    execFileSync(
      'libreoffice',
      [
        '-env:UserInstallation=' + pathToFileURL(dir + '/office').href,
        '--headless',
        '--convert-to',
        'pdf',
        '--outdir',
        dir,
        file,
      ],
      { timeout: 100000 },
    );
    return fs.readFileSync(path.join(dir, name + '.pdf'));
  };
  const r = await produce(story, { convert });
  console.log(name, r.plan.pages.length, r.review.verified, r.review.issues);
  assert.equal(r.plan.pages.length, count);
  assert.equal(r.review.verified, 'render');
  assert(r.review.passed);
  if (story.designLibrary) assert(r.plan.pages.some((f) => f.design));
  return r;
}
(async () => {
  const md = parseMarkdownToSlides(source.join('\n'));
  for (const [name, slides] of [
    ['markdown', md],
    ['pdf', await pdfSlides()],
  ]) {
    const s = { title: 'Executive briefing', slides };
    await check(name, { ...s, designLibrary: choose(s, starters) }, 50);
  }
  if (process.argv[3]) {
    const s = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
    await check('last-call-control', structuredClone(s), 10);
    await check('last-call-library', { ...s, designLibrary: choose(s, starters) }, 10);
  }
  const a = specimen(referenceLayouts(packs[2].layouts)),
    b = structuredClone(a);
  const before = await check('prior', a, a.slides.length);
  b.designLibrary = freeze(a.designLibrary, before.review);
  b.slides[5].content = b.slides[5].content.replace('8 years', '9 years');
  const after = await check('revised', b, b.slides.length);
  const x = pageSignatures(before.buffer, a.slides.length),
    y = pageSignatures(after.buffer, b.slides.length);
  assert.deepEqual(
    x.flatMap((v, i) => (v !== y[i] ? [i + 1] : [])),
    [6],
  );
  console.log('Scoped CV revision preserved ' + (a.slides.length - 1) + ' untouched pages.');
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
