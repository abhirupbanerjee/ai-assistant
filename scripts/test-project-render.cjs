// First run the dashboard acceptance script with SOLUTION_TEST_DIR.
const { readFileSync, writeFileSync, mkdtempSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { importWorkbook } = require('../src/lib/projects/workbook');
const { produceBriefing } = require('../src/lib/projects/deck');
const { evaluateRender } = require('../src/lib/projects/render-review');
const { hash } = require('../src/lib/artifact-preview/policy');
const { readSlides, openPackage } = require('../src/lib/projects/office');
const root = process.env.SOLUTION_TEST_DIR;
async function run() {
  const profile = mkdtempSync(join(root, 'office-'));
  let counter = 0;
  const convert = async (bytes) => {
    const name = join(profile, 'export-' + ++counter);
    writeFileSync(name + '.pptx', bytes);
    execFileSync(
      'libreoffice',
      [
        '-env:UserInstallation=' + pathToFileURL(join(profile, 'settings')).href,
        '--headless',
        '--convert-to',
        'pdf',
        '--outdir',
        profile,
        name + '.pptx',
      ],
      { timeout: 60000 },
    );
    return readFileSync(name + '.pdf');
  };
  for (const test of ['pilot', 'operations','bfiu']) {
    const base = join(root, test);
    const file = readFileSync(base + '.xlsx'),
      s = await importWorkbook(file);
    const source = 'Design.xlsx v1 · ' + hash(file),
      head = 'local-' + hash(readFileSync(base + '.html'));
    for (const purpose of ['pitch','review','solution','performance']) {
      const {
        buffer: bytes,
        pdf,
        review,
      } = await produceBriefing(s, source, head, readFileSync(base + '-1280.jpg'), purpose, { convert });
      console.log(test, purpose, review);
      assert.equal(review.verified, 'render');
      const replay = await evaluateRender(s, bytes, pdf, source, head, purpose);
      assert.equal(replay.passed, true, replay.issues.join('\n'));
      assert.equal((await evaluateRender(s, bytes, pdf, source, 'incorrect-version', purpose)).passed, false);
      const slides = readSlides(bytes).map((slide) => slide.text.split('\nNotes\n')[0]);
      const zip = openPackage(bytes);
      const xml = slides.map((_, i) => zip.readAsText('ppt/slides/slide' + (i + 1) + '.xml')).join('');
      assert.ok(xml.includes('c:chart') && xml.includes('a:tbl'));
      assert.ok((xml.match(/<a:hlinkClick/g) || []).length >= slides.length);
      if (purpose === 'pitch') {
        assert.equal((xml.match(/<p:grpSp>/g) || []).length, 4);
        assert.equal((xml.match(/<a:endCxn/g) || []).length, 3);
        assert.equal((xml.match(/<asvg:svgBlip/g) || []).length >= 4, true);
      }
      if (test === 'pilot') {
        assert.match(slides[0], /B\$2m/);
        const scenarios = slides.find((v) => v.includes('Fixed losses'));
        for (const expected of ['25.75%', '22%', 'B$5m', '20% per entity'])
          assert.ok(scenarios?.includes(expected), expected);
      } else if(test==='bfiu'){
        if(purpose==='performance'){
          assert.match(slides.join(' '),/K05/);
          assert.match(slides.join(' '),/K06/);
          assert.match(slides.join(' '),/Timely, late and missing/);
        }
      } else {
        assert.match(slides[0], /East/);
        assert.doesNotMatch(slides.join(' '), /Bank A|CBOB|Capital shortfall/i);
      }
      if(purpose==='performance'||purpose==='solution'){
        assert.ok(xml.includes('a:stCxn')&&xml.includes('a:endCxn'));
        assert.match(slides.join(' '),purpose==='solution'?/Solution architecture/:/KPI tree/);
      }
      const output = base + (purpose === 'pitch' ? '' : '-'+purpose);
      writeFileSync(output + '.pptx', bytes);
      writeFileSync(output + '.pdf', pdf);
      if (test === 'pilot' && purpose === 'pitch') {
        const moved = openPackage(bytes);
        const pageKey = 'ppt/slides/slide2.xml';
        const diagram = moved.readAsText(pageKey);
        const displaced = diagram.replace(/(<p:grpSp>.*?<a:off x=")\d+"/s, (_, prefix) => prefix + '0"');
        assert.notEqual(displaced, diagram);
        moved.updateFile(pageKey, Buffer.from(displaced));
        const rejected = await evaluateRender(s, moved.toBuffer(), pdf, source, head, purpose);
        assert.ok(rejected.issues.some(issue => issue.includes('incorrect layout for Step 1')));
        const chart = 'ppt/charts/chart1.xml';
        zip.updateFile(
          chart,
          Buffer.from(zip.readAsText(chart).replace('<c:v>Overall</c:v>', '<c:v>Wrong entity</c:v>')),
        );
        const changed = await evaluateRender(s, zip.toBuffer(), pdf, source, head, purpose);
        assert.ok(changed.issues.some((issue) => issue.includes('Chart data differs')));
        const page = join(profile, 'missing-%d.pdf');
        execFileSync('pdfseparate', ['-l', '1', output + '.pdf', page]);
        assert.equal(
          (await evaluateRender(s, bytes, readFileSync(page.replace('%d', '1')), source, head, purpose))
            .passed,
          false,
        );
      }
    }
  }
  const { generatePptx } = require('../src/lib/pptxgen/pptx-builder');
  const result = await generatePptx({
    brief: { audience: 'Staff', purpose: 'review', decision: 'Select a workshop' },
    title: 'Workshop agenda',
    convert,
    theme: 'dark',
    slides: [
      { type: 'title', title: 'Choose the next workshop', jump: { label: 'Go to decision', slide: 3 } },
      {
        type: 'table',
        title: 'Session choices',
        evidence: 'Workshop schedule v1',
        tableData: {
          headers: ['Session', 'Facilitator'],
          rows: Array.from({ length: 17 }, (_, i) => ['Session ' + (i + 1), 'Team ' + (i + 1)]),
        },
      },
      { type: 'closing', title: 'Which session should we run?', content: 'Confirm dates\nBook a room' },
    ],
  });
  console.log('Workshop', result.review);
  assert.equal(result.review.verified, 'render');
  assert.ok(result.slideCount > 3);
  assert.ok(
    openPackage(result.buffer)
      .readAsText('ppt/slides/_rels/slide1.xml.rels')
      .includes('slide' + result.slideCount + '.xml'),
  );
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
