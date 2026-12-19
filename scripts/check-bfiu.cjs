const { sql } = require('kysely');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const Excel = require('exceljs');
const { create, saveFile, saveDesign } = require('../src/lib/projects/store');
const {
  inspectCatalogue,
  propose,
  terms,
  decide,
  active,
  bindReview,
  guardReview,
  definitionContext,
  bind,
} = require('../src/lib/projects/definitions');
const { monitorCheck } = require('../src/lib/projects/monitor-check');
const { projection } = require('../src/lib/projects/connected');
const { preparePackage } = require('../src/lib/projects/handover');
const { bfiu } = require('./bfiu-fixture.cjs');
module.exports = async (db, a) => {
  const old = process.env.PROJECT_DEFINITIONS_ENABLED;
  process.env.PROJECT_DEFINITIONS_ENABLED = 'true';
  try {
    const project = await create(db, a, 'BFIU synthetic');
    const p = { ...project, ...a };
    const sheet = async (name, rows) => {
      const book = new Excel.Workbook();
      book.addWorksheet(name).addRows(rows);
      return saveFile(db, p, name + '.xlsx', Buffer.from(await book.xlsx.writeBuffer()), 'Fixture');
    };
    const rule = (close) =>
      sheet('Submissions to BFIU', [
        ['ID', 'Route / record', 'Timing'],
        ['IN06', 'Quarterly reports', close],
      ]);
    const obligation = await rule('Approved close');
    const kpi = await sheet('KPI definitions', [
      ['ID', 'Proposed measure', 'Calculation / inclusion rule'],
      ['K05', 'Timely coverage', 'IN06 by close'],
    ]);
    const action = (choice, refs) => decide(db, p, { choice, refs, reason: 'Test source review' });
    for (const file of [obligation, kpi]) {
      assert.equal((await inspectCatalogue(db, p, file.id)).report[0].count, 1);
      await propose(db, p, { file: file.id });
      await action(
        'approve',
        (await terms(db, p.id)).filter((t) => t.source === file.id),
      );
    }
    assert.equal((await definitionContext(db, p, 'Explain IN06'))[0].location, 'Submissions to BFIU!A2:C2');
    const design = await saveDesign(db, p, bfiu());
    assert.equal(design.report.passed, true);
    await sql`UPDATE project_designs SET approved=now() WHERE project=${p.id}`.execute(db);
    await propose(db, p, { design: 1 });
    const rows = await terms(db, p.id);
    const mapping = rows.find((r) => r.alias === 'K05' && r.body.executable);
    const other = rows.find((r) => r.alias === 'K06');
    assert.equal(mapping.body.business.digest, kpi.digest);
    assert.ok(mapping.body.inputs.includes('IN06'));
    await action('revise', [mapping]);
    await action('approve', [mapping, other]);
    const current = await active(db, p, mapping);
    const review = randomUUID();
    const body = {
      revision: 1,
      draft: {
        design: {
          metric: 'Timely coverage',
          numerator: 'received',
          denominator: 'expected',
          confirmation: 'Reviewed',
        },
      },
    };
    await sql`INSERT INTO dev_review_projects(id,owner,org,version,body) VALUES(${review},1,10,1,${JSON.stringify(body)}::jsonb)`.execute(
      db,
    );
    await sql`INSERT INTO project_reviews VALUES(${p.id},${review})`.execute(db);
    const reconcile = () => bindReview(db, p, { ...current, review, reviewVersion: 1 });
    await assert.rejects(guardReview(db, review));
    await assert.rejects(reconcile(), /field IDs/);
    body.draft.design.numerator = 'timely';
    await sql`UPDATE dev_review_projects SET body=${JSON.stringify(body)}::jsonb WHERE id=${review}`.execute(
      db,
    );
    await reconcile();
    await guardReview(db, review);
    assert.equal((await projection(db, p, current)).values.at(-1).value, 80);
    const thread = randomUUID(),
      schedule = randomUUID();
    await sql`INSERT INTO threads(id,user_id,organization_id,title) VALUES(${thread},1,10,'BFIU')`.execute(
      db,
    );
    await sql`INSERT INTO project_chats(thread,project) VALUES(${thread},${p.id})`.execute(db);
    await sql`INSERT INTO task_schedules(id,user_id,organization_id,thread_id,revision,definition,state,last_success) VALUES(${schedule},1,10,${thread},'pilot','{}','active',now())`.execute(
      db,
    );
    await bind(db, p, current, 'monitor', schedule, 'pilot', { operator: 'below', threshold: 90, design: 1 });
    assert.equal((await monitorCheck(db, schedule)).breach, true);
    const packet = () => preparePackage(db, p, { design: true, verified: true }, { dev: true, sites: false });
    assert.equal((await packet()).digest, (await packet()).digest);
    const { delivery } = require('../src/lib/projects/delivery');
    const request = new Request('http://localhost/api/projects');
    const scope = { org: a.org, features: { reviews: true } };
    const payload = {
      action: 'packagePreview',
      selection: { design: true, verified: true },
      destination: { kind: 'zip' },
    };
    const preview = await (await delivery(db, p, payload, request, scope, {})).json();
    const confirm = {
      ...payload,
      ticket: preview.ticket,
      digest: preview.digest,
      approved: true,
      action: 'packageDeliver',
    };
    await assert.rejects(delivery(db, p, { ...confirm, digest: 'changed' }, request, scope, {}));
    const zip = await delivery(db, p, confirm, request, scope, {});
    assert.equal(zip.headers.get('Content-Type'), 'application/zip');
    assert.ok(Buffer.from(await zip.arrayBuffer()).equals((await packet()).bytes));
    await assert.rejects(delivery(db, p, confirm, request, scope, {}));
    for (const kind of ['drive', 'onedrive']) {
      const flag = 'PROJECT_HANDOVER_' + kind.toUpperCase();
      const before = process.env[flag];
      process.env[flag] = 'true';
      const seen = [];
      const adapter = {
        account: async () => kind + '-local',
        upload: async (req) => {
          const data = await req.json();
          assert.equal(data.convertToGoogleFormat, false);
          assert.equal(data.conflictBehavior, 'fail');
          seen.push(data.filename);
          if (seen.length === 2) return Response.json({ code: 'RATE_LIMIT' }, { status: 429 });
          return Response.json({ fileId: 'fake-' + seen.length });
        },
      };
      const send = async (retry) => {
        const selection = {
          ...payload,
          destination: { kind, mode: 'documents', folder: 'Synthetic' },
          retry,
        };
        const pre = await (await delivery(db, p, selection, request, scope, {}, adapter)).json();
        return (
          await delivery(
            db,
            p,
            {
              ...selection,
              action: 'packageDeliver',
              ticket: pre.ticket,
              digest: pre.digest,
              approved: true,
            },
            request,
            scope,
            {},
            adapter,
          )
        ).json();
      };
      try {
        const partial = await send();
        assert.equal(partial.state, 'incomplete');
        const complete = await send(partial.retry);
        assert.equal(complete.complete, true);
        assert.equal(seen.filter((f) => f === seen[0]).length, 1);
        assert.equal(seen[1], seen[2]);
        await assert.rejects(send(partial.retry));
      } finally {
        if (before === undefined) delete process.env[flag];
        else process.env[flag] = before;
      }
    }
    await rule('Changed close');
    await assert.rejects(active(db, p, mapping));
    await assert.rejects(guardReview(db, review));
    await assert.rejects(monitorCheck(db, schedule));
    await assert.rejects(projection(db, p, current));
    await assert.rejects(packet());
    assert.equal((await definitionContext(db, p, 'Explain K05')).length, 0);
    assert.equal((await active(db, p, other)).alias, 'K06');
    console.log(
      'BFIU source-only change blocked Chat, Dev, Champ, Sites and approved handover. K06 remained current.',
    );
  } finally {
    if (old === undefined) delete process.env.PROJECT_DEFINITIONS_ENABLED;
    else process.env.PROJECT_DEFINITIONS_ENABLED = old;
  }
};
