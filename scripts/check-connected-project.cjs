const assert = require('node:assert/strict');
const { sql } = require('kysely');
const { randomUUID } = require('node:crypto');
const { migrateDefinitions } = require('../src/lib/db/definitions-migration');
const { propose, terms, decide, active } = require('../src/lib/projects/definitions');
const { connect, projection } = require('../src/lib/projects/connected');
const { bindMonitor, monitorCheck } = require('../src/lib/projects/monitor');
const { createWebsite } = require('../src/lib/dev/website-storage');
const { readSiteFile } = require('../src/lib/site-hosting/store');
module.exports = async function (db, p, d) {
  const prior = process.env.PROJECT_DEFINITIONS_ENABLED;
  process.env.PROJECT_DEFINITIONS_ENABLED = 'true';
  try {
    await migrateDefinitions(db);
    await propose(db, p, { design: d.revision });
    const candidate = (await terms(db, p.id)).find((r) => r.alias === 'K021');
    assert.ok(candidate);
    await decide(db, p, { choice: 'approve', reason: 'Validated design', refs: [candidate] });
    const metric = await active(db, p, candidate);
    const data = await projection(db, p, metric);
    const original =
      '<!doctype html><html><head><title>Preserve</title></head><body><nav>Overview</nav><main>Local custom layout</main></body></html>';
    const s = await db
      .transaction()
      .execute((tx) => createWebsite(1, 'Connected', 'Test only', original, undefined, tx));
    await sql`INSERT INTO project_sites(site,project) VALUES(${s.site},${p.id})`.execute(db);
    const created = [];
    const args = { ...metric, site: s.site, draft: s.revision, siteVersion: s.version };
    await db.transaction().execute((tx) => connect(tx, p, args, created));
    const head = created[0].revision;
    assert.notEqual(head, s.revision);
    assert.equal((await readSiteFile(s.site, s.revision, 'index.html')).content.toString(), original);
    assert.match((await readSiteFile(s.site, head, 'index.html')).content.toString(), /Local custom layout/);
    const widget = (await readSiteFile(s.site, head, 'project-metric.js')).content.toString();
    assert.ok(widget.includes(data.name) && !widget.includes('Bank A'));
    await assert.rejects(db.transaction().execute((tx) => connect(tx, p, args, created)));
    const release = () =>
      sql`UPDATE site_projects SET approved_revision=draft_revision WHERE id=${s.site}`.execute(db);
    await assert.rejects(release(), /PROJECT_VERIFICATION_REQUIRED/);
    await sql`UPDATE project_bindings SET details=details||'{"verified":true}'::jsonb WHERE kind='site' AND target=${s.site}`.execute(
      db,
    );
    await release();
    await sql`UPDATE site_projects SET approved_revision=NULL WHERE id=${s.site}`.execute(db);
    await sql`CREATE TABLE task_schedules(id uuid PRIMARY KEY,user_id integer,organization_id integer,thread_id text,revision text,definition jsonb,state text,last_success timestamptz);
 CREATE TABLE task_runs(schedule_id uuid,state text)`.execute(db);
    const schedule = randomUUID();
    await sql`INSERT INTO task_schedules VALUES(${schedule},1,10,(SELECT thread FROM project_chats WHERE project=${p.id} LIMIT 1),'one','{"surface":"champ","champ":{"objective":"Test metric"}}','active',null)`.execute(
      db,
    );
    const settings = { ...metric, schedule, scheduleRevision: 'one', threshold: 100, operator: 'below' };
    await assert.rejects(bindMonitor(db, p, settings));
    await sql`UPDATE task_schedules SET last_success=now()`.execute(db);
    await bindMonitor(db, p, settings);
    const alert = await monitorCheck(db, schedule);
    assert.equal(alert.value, data.values.at(-1).value);
    assert.equal(alert.breach, true);
    await sql`ALTER TABLE task_schedules ADD COLUMN last_digest text, ADD COLUMN last_attempt_digest text,
      ADD COLUMN champ_snapshot jsonb DEFAULT '{}', ADD COLUMN next_at timestamptz;
      CREATE TABLE champ_reports(run_id uuid, coverage text, change text, expires_at timestamptz, audio_state text);
      CREATE TABLE task_run_results(run_id uuid,step int,observed_at timestamptz DEFAULT now(),evidence jsonb)`.execute(
      db,
    );
    const { completeReport, finding } = require('../src/lib/task-runs/champ-report');
    const report = async (status) => {
      const id = randomUUID();
      const evidence = { url: 'https://example.test/', depth: 0, status, excerpt: 'Example' };
      await sql`INSERT INTO task_run_results(run_id,step,evidence) VALUES(${id},0,${JSON.stringify(evidence)}::jsonb)`.execute(
        db,
      );
      const result = await completeReport(db, {
        id,
        schedule_id: schedule,
        definition: { champ: { mode: 'research', flex: 0, output: 'report' } },
      });
      const saved = (await sql`SELECT evidence FROM task_run_results WHERE run_id=${id}`.execute(db)).rows[0]
        .evidence;
      assert.match(finding(saved), /Threshold breached/);
      return result;
    };
    assert.equal(await report('ok'), 'champ_changed');
    assert.equal(await report('ok'), undefined);
    assert.equal(await report('missing'), 'incomplete');
    assert.equal(
      (await sql`SELECT count(*)::int n FROM champ_reports WHERE coverage='partial'`.execute(db)).rows[0].n,
      1,
    );
    await sql`UPDATE task_schedules SET revision='two'`.execute(db);
    await assert.rejects(monitorCheck(db, schedule));
    await sql`UPDATE task_schedules SET revision='one'`.execute(db);
    await sql`UPDATE project_designs SET approved=NULL WHERE project=${p.id} AND revision=${d.revision}`.execute(
      db,
    );
    await assert.rejects(monitorCheck(db, schedule));
    await sql`UPDATE project_designs SET approved=now() WHERE project=${p.id} AND revision=${d.revision}`.execute(
      db,
    );
    console.log(
      'Connected private Site preservation, release gate, CHAMP preflight, calculation and revocation passed.',
    );
  } finally {
    if (prior === undefined) delete process.env.PROJECT_DEFINITIONS_ENABLED;
    else process.env.PROJECT_DEFINITIONS_ENABLED = prior;
  }
};
