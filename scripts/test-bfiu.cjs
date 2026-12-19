const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const Excel = require('exceljs');
const AdmZip = require('adm-zip');
const { bfiu, questions } = require('./bfiu-fixture.cjs');
const { architectureIntent, architectureIssues } = require('../src/lib/pptxgen/architecture');
const { validateSolution } = require('../src/lib/projects/model');
const { verify } = require('../src/lib/projects/acceptance');
const { reviewFile } = require('../src/lib/projects/file-review');
const { readWorkbook } = require('../src/lib/projects/office');
const { pack, documentation } = require('../src/lib/projects/handover');
const { handover } = require('../services/github-connector/src/handover');
const { catalogue } = require('../src/lib/projects/catalogue');
const engine = require('../public/solution-engine');
test('Q2 and Q3 BFIU values, population, explicit scope and bad observations', () => {
  const model = bfiu();
  const app = engine(model);
  assert.ok(verify(model).passed);
  for (const q of questions) assert.ok(app.ask(q.question).text.includes(q.expected[0]));
  assert.equal(app.calculate('K05', 'Sector', 'Q2 2026') < 90, false);
  assert.equal(app.calculate('K05') < 90, true);
  assert.equal(app.calculate('K06'), 90);
  const unknown = structuredClone(model);
  delete unknown.batches[1].cutoff;
  assert.equal(engine(unknown).calculate('K05'), null);
  assert.equal(engine(unknown).calculate('K06'), 90);
  const incomplete = structuredClone(model);
  incomplete.batches[1].complete = false;
  assert.throws(() => validateSolution(incomplete));
  const reversed = structuredClone(model);
  reversed.periods.reverse();
  assert.deepEqual(validateSolution(reversed).periods, model.periods);
  assert.throws(() => validateSolution({ ...model, periods: ['Q2', 'Q3'] }));
  assert.throws(() => validateSolution({ ...model, rows: [...model.rows, model.rows[0]] }));
  model.rows.at(-1).values.timely = 3;
  assert.equal(app.calculate('K05'), 85);
  assert.equal(verify(model).passed, false);
  model.metrics[0].fields[0] = 'received';
  model.tests = model.tests.filter((t) => t.metric !== 'K05');
  assert.equal(verify(model).passed, false);
  model.rows.at(-1).values.timely = 5;
  assert.throws(() => validateSolution(model));
});
test('PowerPoint defaults are scoped and table-only decks fail', () => {
  assert.deepEqual(architectureIntent('Prepare solution design and architecture'), ['solution']);
  assert.deepEqual(architectureIntent('Create a KPI architecture and an Excel data catalogue'), [
    'performance',
  ]);
  for (const q of [
    'Architecture as PDF only',
    'Give me solution design in Word',
    'Review this existing Word design',
    'Explain solution architecture',
    'Update slide 3',
  ])
    assert.deepEqual(architectureIntent(q), []);
  assert.equal(
    architectureIssues('Performance architecture', Array(4).fill({ type: 'table', title: 'Performance map' }))
      .length,
    2,
  );
});
test('renamed and prefixed workbooks, cache failures and duplicate IDs', async () => {
  const wb = new Excel.Workbook();
  wb.addWorksheet('Submissions to BFIU').addRows([
    ['ID', 'Route / record'],
    ['IN06', 'First'],
    ['IN06', 'Second'],
  ]);
  wb.addWorksheet('Unknown').addRow([{ formula: '1+2' }]);
  const zip = new AdmZip(Buffer.from(await wb.xlsx.writeBuffer()));
  const path = 'xl/worksheets/sheet1.xml';
  zip.updateFile(
    path,
    Buffer.from(
      zip
        .readAsText(path)
        .replace(/<(\/?)(\w+)/g, '<$1x:$2')
        .replace('xmlns=', 'xmlns:x='),
    ),
  );
  const bytes = zip.toBuffer();
  const reports = [];
  assert.equal((await catalogue(bytes, reports)).length, 2);
  assert.equal(reports[0].duplicates, 1);
  assert.match(reports[1].mapping, /Skipped/);
  assert.equal(
    reviewFile('input.xlsx', bytes, await readWorkbook(bytes)).results.find(
      (r) => r.name === 'Formula caches',
    ).status,
    'failed',
  );
});
test('ZIP manifest binds every selected file and rejects unsafe or secret paths', () => {
  const files = documentation(bfiu());
  const a = pack(files, { version: 1 }),
    b = pack(files, { version: 1 });
  assert.ok(a.bytes.equals(b.bytes));
  const zip = new AdmZip(a.bytes);
  const manifest = JSON.parse(zip.readAsText('manifest.json'));
  for (const f of manifest.entries)
    assert.equal(createHash('sha256').update(zip.readFile(f.path)).digest('hex'), f.sha256);
  assert.match(zip.readAsText('docs/performance.md'), /80%/);
  for (const name of ['../bad', 'site/.env', 'site/db.sqlite', 'docs/data.key'])
    assert.throws(() => pack(new Map([[name, Buffer.from('x')]]), {}));
});
test('GitHub policy, private creation, collisions, changed head, checked tree and isolated review branch', async () => {
  const env = { ...process.env };
  process.env.DEV_GITHUB_CREATE_OWNERS = 'tester';
  process.env.DEV_GITHUB_REPOSITORIES = '7';
  try {
    const packet = pack(documentation(bfiu()), { version: 1 });
    const head = 'a'.repeat(40),
      commit = 'b'.repeat(40);
    const job = {
      name: 'tester/project',
      branch: 'project-' + 'e'.repeat(20),
      step: 'handover',
      repo: 0,
      digest: packet.digest,
      files: [...packet.files].map(([path, b]) => ({ path, content: b.toString('base64') })),
    };
    const calls = [];
    const send = async (path, method, data) => {
      calls.push([path, method, data]);
      if (path === '/user') return { login: 'tester' };
      if (path === '/user/repos' || path === '/repos/tester/project')
        return {
          full_name: job.name,
          id: 7,
          default_branch: 'main',
          permissions: { push: true },
          private: true,
        };
      if (path.endsWith('/git/ref/heads/main')) return { object: { sha: head } };
      if (path.endsWith('/commits/' + head)) return { tree: { sha: head } };
      if (path.endsWith('/git/trees')) return { sha: head };
      if (path.endsWith('?recursive=1'))
        return {
          tree: [...packet.files].map(([path, b]) => ({
            path,
            sha: createHash('sha1')
              .update('blob ' + b.length + '\0')
              .update(b)
              .digest('hex'),
          })),
        };
      if (path.endsWith('/git/commits')) return { sha: commit };
      if (path.includes('/git/refs')) return { object: { sha: commit } };
      if (path.endsWith('/pulls')) return { number: 35 };
      throw Error(path);
    };
    await assert.rejects(handover({ ...job, name: 'unlisted/project' }, send));
    assert.equal(calls.length, 0);
    await assert.rejects(
      handover(job, async (path, ...args) => {
        if (path === '/user/repos') throw Error('collision');
        return send(path, ...args);
      }),
      /collision/,
    );
    assert.equal(calls.length, 1);
    assert.equal((await handover(job, send)).commit, commit);
    assert.equal(calls.at(-1)[2].force, false);
    const existing = { ...job, repo: 7, head };
    calls.length = 0;
    const preview = await handover({ ...existing, previewOnly: true }, send);
    assert.ok(preview.changes.every((c) => c.change === 'unchanged'));
    assert.ok(calls.every((c) => !c[1]));
    calls.length = 0;
    await assert.rejects(handover({ ...existing, head: commit }, send));
    assert.ok(calls.every((c) => !c[1]));
    await assert.rejects(
      handover(existing, async (path, ...args) =>
        path.endsWith('?recursive=1') ? { tree: [] } : send(path, ...args),
      ),
    );
    assert.equal((await handover(existing, send)).pull, 35);
    assert.ok(!calls.some((c) => c[1] === 'PATCH'));
  } finally {
    for (const k of ['DEV_GITHUB_CREATE_OWNERS', 'DEV_GITHUB_REPOSITORIES'])
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
  }
});
