// Explicit disposable local database only. Run with node -r tsx/cjs.
const {
  migrateProjectSearch,
} = require("../../src/lib/db/project-search-migration");
const { processIndex } = require("../../src/lib/projects/indexer");
const { Pool } = require("pg");
const { Kysely, PostgresDialect, sql } = require("kysely");
const { strict: assert } = require("node:assert");
const { randomUUID } = require("node:crypto");
const { migrateProjects } = require("../../src/lib/db/projects-migration");
const { actorScope, collect } = require("../../src/lib/projects/context");
const {
  create,
  linkChat,
  saveFile,
  saveDesign,
} = require("../../src/lib/projects/store");
const socket = process.env.PROJECT_TEST_SOCKET;
assert.match(socket || "", /^\/tmp\/[A-Za-z0-9_-]+\/socket$/);
const schema = "test_" + randomUUID().replaceAll("-", "");
const pool = new Pool({
  host: socket,
  port: 55481,
  user: "cbob",
  database: "postgres",
  options: "-c search_path=" + schema,
});
const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
async function run() {
  await sql.raw("CREATE SCHEMA " + schema).execute(db);
  const fs = require("node:fs");
  const root = fs.mkdtempSync("/tmp/project-documents-");
  try {
    await sql`CREATE TABLE organizations(id integer primary key,status text);
CREATE TABLE users(id integer primary key,role text,active_organization_id integer);
CREATE TABLE organization_memberships(user_id integer,organization_id integer,role text,status text);
CREATE TABLE threads(id text primary key,user_id integer,organization_id integer,title text,updated_at timestamptz default now());
CREATE TABLE thread_source_policies(thread_id text,policy text);
CREATE TABLE messages(id text,thread_id text,role text,content text,metadata_json text,created_at timestamptz default now());
CREATE TABLE archived_messages(id text,thread_id text,role text,content text,created_at timestamptz);
CREATE TABLE chat_source_turns(thread_id text);
CREATE TABLE thread_summaries(id serial,thread_id text,summary text,created_at timestamptz default now());
CREATE TABLE thread_outputs(id integer primary key,thread_id text,filename text,file_size integer,created_at timestamptz default now(),expires_at timestamptz);
CREATE TABLE thread_uploads(id integer primary key,thread_id text,filename text,file_size integer,uploaded_at timestamptz default now());
CREATE TABLE agent(id text,tool_allowlist jsonb);
CREATE TABLE dev_review_projects(id uuid primary key,version int,body jsonb,updated timestamptz,org integer,owner integer);
INSERT INTO organizations VALUES (10,'active'),(20,'active');
INSERT INTO users VALUES(1,'user',10),(2,'user',10);
INSERT INTO organization_memberships VALUES(1,10,'member','active'),(2,10,'member','active');
INSERT INTO threads VALUES('a',1,10,'Research'),('b',1,10,'Delivery'),('c',2,10,'Other owner'),('d',1,20,'Other org'),('e',1,10,'Separate project');
INSERT INTO messages VALUES('m','a','user','Use the accepted threshold of 17 percent.',null,now()),('tool','a','tool','PRIVATE TOOL TRACE',null,now()),('secret','e','user','CROSS PROJECT',null,now());
INSERT INTO archived_messages VALUES ('old','a','user','Archived agreement Emerald',now()-interval '1 month');
INSERT INTO messages SELECT 'history-'||g, 'a','assistant','Update '||g,null,now()+g*interval '1 second' FROM generate_series(1,420) g;
INSERT INTO thread_summaries(thread_id,summary) VALUES('a','Prior decision was called Everglade.');
INSERT INTO thread_outputs VALUES(123,'a','Catalogue.xlsx',200000,now(),null),(124,'a','Expired.xlsx',203,now(),now()-interval '1 day'),(125,'e','Other.xlsx',200,now(),null);
INSERT INTO thread_uploads VALUES(7,'a','Policy.docx',1000),(8,'a','Report.pdf',1000),(9,'a','Board.pptx',1000);`.execute(
      db,
    );
    const hosting = require("../../src/lib/db/site-hosting-migration");
    for (const name of [
      "migrateSiteHosting",
      "migrateSiteReleaseCoordination",
      "migrateSiteStorageCheckpoint",
      "migrateSiteRevisionInventory",
    ])
      await hosting[name](db);
    await migrateProjects(db);
    await migrateProjects(db);
    await sql`ALTER TABLE thread_uploads ADD COLUMN filepath text; ALTER TABLE thread_outputs ADD COLUMN filepath text`.execute(
      db,
    );
    await migrateProjectSearch(db);
    await migrateProjectSearch(db);
    const a = await actorScope(db, 1);
    const output = require("node:path").join(__dirname, "../bfiu-20261219");
    const file = (name) => fs.readFileSync(output + "/" + name);
    const {
      propose,
      terms,
      decide,
      active,
      definitionContext,
      bindReview,
      guardReview,
      impactReport,
    } = require("../../src/lib/projects/definitions");
    const { projection, connect } = require("../../src/lib/projects/connected");
    const {
      monitorCheck,
      bindMonitor,
    } = require("../../src/lib/projects/monitor");
    const { recordAnswer } = require("../../src/lib/projects/provenance");
    const { createWebsite } = require("../../src/lib/dev/website-storage");
    const { readSiteFile } = require("../../src/lib/site-hosting/store");
    const model = JSON.parse(file("BFIU-design.json"));
    const html = file("BFIU-Intelligence.html").toString();
    const Excel = require("exceljs"),
      { catalogue } = require("../../src/lib/projects/catalogue");
    const bytes = file("BFIU-catalogue.xlsx");
    const book = new Excel.Workbook();
    await book.xlsx.load(bytes);
    model.rows.forEach(({ entity, period, evidence, values }, i) => {
      assert.deepEqual(
        book
          .getWorksheet("Synthetic snapshot")
          .getRow(i + 2)
          .values.slice(1),
        [entity, period, evidence, ...Object.values(values)],
      );
    });
    const entries = await catalogue(bytes);
    assert.equal(entries.length, 160);
    const counts = {};
    for (const e of entries) counts[e.kind] = (counts[e.kind] || 0) + 1;
    console.log("Workbook", counts);
    book.worksheets[0].name = "Submissions to BFIU";
    console.log(
      "With BFIU sheet label",
      (await catalogue(Buffer.from(await book.xlsx.writeBuffer()))).length,
    );
    Object.assign(process.env, {
      PROJECT_DEFINITIONS_ENABLED: "true",
      PRIVATE_PROJECTS_ENABLED: "true",
      DATA_DIR: root,
      SITE_HOSTING_ENABLED: "true",
      NEXTAUTH_URL: "https://assistant.test",
      SITE_BASE_URL: "https://sites.test",
      SITE_SIGNING_SECRET: randomUUID(),
      ARTIFACT_PREVIEW_ENABLED: "false",
    });
    await require("../../src/lib/db/definitions-migration").migrateDefinitions(
      db,
    );
    await sql`INSERT INTO threads VALUES('bf1',1,10,'BFIU research'),('bf2',1,10,'BFIU delivery');
    INSERT INTO messages VALUES('source','bf1','user','Use the Coral decision for K05. Include nil returns and confirm the portal close.',null,now());
    CREATE TABLE task_schedules(id uuid PRIMARY KEY,user_id integer,organization_id integer,thread_id text,revision text,definition jsonb,state text,last_success timestamptz);
    CREATE TABLE task_runs(schedule_id uuid,state text)`.execute(db);
    const p = await create(db, a, "BFIU", "bf1");
    await linkChat(db, p, "bf2");
    const f = await saveFile(db, p, "BFIU-catalogue.xlsx", bytes, "Research");
    await propose(db, p, { file: f.id });
    const list = () => terms(db, p.id);
    const action = (choice, refs) =>
      decide(db, p, {
        choice,
        refs,
        reason: "Synthetic pilot, checked against S05 and D11",
      });
    await action("approve", await list());
    const query =
      "Using only this project, explain K05 in Q3 2026 and recall the Coral decision.";
    const chat = (dev = true) =>
      collect(db, a, "bf2", query, undefined, undefined, { dev, sites: true });
    const first = await chat();
    assert.ok(JSON.stringify(first.prior).includes("Coral"));
    assert.equal(first.definitions[0].location, "KPI definitions!A6:I6");
    const v1 = await active(db, p, first.definitions[0]);
    console.log("Second chat recovered Coral and", v1.body.rule);
    await assert.rejects(projection(db, p, v1));
    const design = await db
      .transaction()
      .execute((tx) => saveDesign(tx, p, model));
    assert.equal(design.report.passed, true);
    await sql`UPDATE project_designs SET approved=now() WHERE project=${p.id} AND revision=1`.execute(
      db,
    );
    await propose(db, p, { design: 1 });
    const conflicts = (await list()).filter((r) => r.state === "conflict");
    console.log("Design conflicts", conflicts.length);
    assert.equal(conflicts.length, 10);
    assert.ok((await chat()).definitions.every((r) => !r.rule));
    for (const row of conflicts) {
      const m = model.metrics.find((x) => x.id === row.alias);
      assert.equal(row.body.name, m.name);
      assert.equal(row.body.unit, m.unit);
      assert.equal(m.decision, entries.find((e) => e.alias === m.id).body.rule);
      await action("revise", [row]);
    }
    await action(
      "approve",
      (await list()).filter((r) => r.state === "draft"),
    );
    const metric = await active(
      db,
      p,
      conflicts.find((r) => r.alias === "K05"),
    );
    console.log(
      "Executable version",
      metric.version,
      metric.body.rule,
      metric.body.inputs,
    );
    const snap = await projection(db, p, metric);
    assert.deepEqual(
      snap.values.map((x) => x.value),
      [80, 90, 80],
    );
    for (let n = 0; n < 12 && (await processIndex(db)); n++) {}
    const ctx = await chat();
    console.log(
      "Chat",
      ctx.definitions.map((r) => [r.location, r.rule]),
      ctx.workbookFacts?.rows,
    );
    assert.equal(ctx.definitions[0].version, metric.version);
    assert.deepEqual(
      ctx.workbookFacts.rows.map((r) => r.slice(2, 4)),
      [
        [9, 10],
        [5, 6],
        [2, 4],
      ],
    );
    const app = require("../../public/solution-engine")(model);
    for (const q of [
      "K05",
      "And for Gaming?",
      "K05 on time?",
      "K05 for Abaco?",
      "K05 by geography",
    ])
      console.log(q, app.ask(q, "Sector", "Q3 2026", "K05").text);
    assert.equal((await chat(false)).workbookFacts, undefined);
    console.log(
      "Lookup by route",
      (await definitionContext(db, p, "Explain IN06")).length,
    );
    await sql`INSERT INTO messages(id,thread_id,role,content) VALUES('ans','bf2','assistant','K05')`.execute(
      db,
    );
    await recordAnswer(
      db,
      {
        threadId: "bf2",
        projectOwner: 1,
        organizationId: 10,
        projectEvidence: ctx,
      },
      "ans",
      "bf2",
    );
    const rev = randomUUID();
    const {
      blank,
      draftSchema,
      submissionErrors,
    } = require("../../src/lib/dev/reviews/model");
    const draft = blank("design", "BFIU coverage");
    draft.scope = "TPR dashboard";
    Object.assign(draft.design, {
      metric: "K05 · TPR window coverage",
      numerator: "All valid receipts including late",
      denominator: "Expected filers",
      quality: "Reconcile unique filers",
      confirmation: "Simulation",
      target: "Aggregate view",
      decision: "Check exceptions",
      components: [
        {
          id: randomUUID(),
          owner: "Compliance",
          name: "TPR register",
          location: "Private",
          responsibility: "Receipts",
        },
      ],
    });
    const body = { revision: 1, draft: draftSchema.parse(draft) };
    assert.deepEqual(submissionErrors(body), []);
    await sql`INSERT INTO dev_review_projects(id,owner,org,version,body) VALUES(${rev},1,10,1,${JSON.stringify(body)}::jsonb)`.execute(
      db,
    );
    await sql`INSERT INTO project_reviews VALUES(${p.id},${rev})`.execute(db);
    const checkGuard = async () =>
      guardReview(db, rev).then(
        () => "accepted",
        (e) => "blocked: " + e.message,
      );
    const originalLabel = body.draft.design.metric;
    body.draft.design.metric = metric.body.name;
    await sql`UPDATE dev_review_projects SET body=${JSON.stringify(body)}::jsonb WHERE id=${rev}`.execute(
      db,
    );
    console.log(
      "Name only, unbound",
      await checkGuard(),
      (await impactReport(db, p, true, true)).bindings.filter(
        (b) => b.kind === "review",
      ).length,
    );
    body.draft.design.metric = originalLabel;
    await sql`UPDATE dev_review_projects SET body=${JSON.stringify(body)}::jsonb WHERE id=${rev}`.execute(
      db,
    );
    await assert.rejects(guardReview(db, rev));
    const bind = () =>
      bindReview(db, p, { ...metric, review: rev, reviewVersion: 1 });
    await bind();
    await guardReview(db, rev);
    console.log("Dev accepted correct label with incompatible numerator");
    body.draft.design.numerator = "First valid by approved portal close";
    await sql`UPDATE dev_review_projects SET body=${JSON.stringify(body)}::jsonb WHERE id=${rev}`.execute(
      db,
    );
    await assert.rejects(guardReview(db, rev));
    await bind();
    await guardReview(db, rev);
    const schedule = randomUUID(),
      settings = {
        ...metric,
        schedule,
        scheduleRevision: "one",
        operator: "below",
        threshold: 90,
      };
    await sql`INSERT INTO task_schedules VALUES(${schedule},1,10,'bf2','one','{"surface":"champ","champ":{"objective":"Check K05"}}','active',null)`.execute(
      db,
    );
    await assert.rejects(bindMonitor(db, p, settings));
    await sql`UPDATE task_schedules SET last_success=now()`.execute(db);
    await bindMonitor(db, p, settings);
    const alert = await monitorCheck(db, schedule);
    console.log("Champ", alert);
    assert.equal(alert.value, 80);
    assert.equal(alert.breach, true);
    const { validateSolution } = require(
      process.cwd() + "/src/lib/projects/model",
    );
    const { verify } = require(process.cwd() + "/src/lib/projects/acceptance");
    const mixed = validateSolution({
      ...model,
      periods: ["Q1 2026", "Q3 2026", "Q2 2026"],
    });
    console.log(
      "Out-of-order accepted?",
      verify(mixed).passed,
      "last listed period and rate",
      mixed.periods.at(-1),
      require(process.cwd() + "/public/solution-engine")(mixed).calculate(
        "K05",
      ),
    );
    const noTest = validateSolution({
      ...model,
      tests: model.tests.filter((t) => t.metric !== "K05"),
      metrics: model.metrics.map((m) =>
        m.id === "K05" ? { ...m, fields: ["received", "expected"] } : m,
      ),
    });
    console.log(
      "Wrong formula without K05 test",
      verify(noTest).passed,
      require(process.cwd() + "/public/solution-engine")(noTest).calculate(
        "K05",
      ),
    );
    const s = await db
      .transaction()
      .execute((tx) =>
        createWebsite(1, model.name, "Local simulation", html, undefined, tx),
      );
    await sql`INSERT INTO project_sites(site,project) VALUES(${s.site},${p.id})`.execute(
      db,
    );
    const created = [];
    await db.transaction().execute((tx) =>
      connect(
        tx,
        p,
        {
          ...metric,
          site: s.site,
          draft: s.revision,
          siteVersion: s.version,
        },
        created,
      ),
    );
    const read = async (path) =>
      (
        await readSiteFile(s.site, created[0].revision, path)
      ).content.toString();
    const widget = await read("project-metric.js"),
      page = await read("index.html");
    assert.ok(
      page.includes("Ask Intelligence") &&
        widget.includes(JSON.stringify(snap)) &&
        !widget.includes("Gaming"),
    );
    assert.ok(!widget.includes("SIM-"));
    await assert.rejects(
      sql`UPDATE site_projects SET approved_revision=draft_revision WHERE id=${s.site}`.execute(
        db,
      ),
      /PROJECT_VERIFICATION_REQUIRED/,
    );
    const impact = async () =>
      Object.fromEntries(
        (await impactReport(db, p, true, true)).bindings.map((x) => [
          x.kind,
          x.affected,
        ]),
      );
    console.log("Initial links", await impact());
    const alt = new Excel.Workbook();
    alt.addWorksheet("KPI definitions").addRows([
      ["ID", "Proposed measure", "Unit", "Calculation / inclusion rule"],
      [
        "K05",
        "TPR window coverage",
        "%",
        "All valid receipts including late divided by expected",
      ],
    ]);
    const competing = await saveFile(
      db,
      p,
      "Alternate.xlsx",
      Buffer.from(await alt.xlsx.writeBuffer()),
      "QA",
    );
    await propose(db, p, { file: competing.id });
    assert.ok((await chat()).definitions.every((r) => !r.rule));
    await assert.rejects(guardReview(db, rev));
    await assert.rejects(monitorCheck(db, schedule));
    const result = await impact();
    console.log("Conflicting definition", result);
    assert.deepEqual(result, {
      chat: true,
      review: true,
      monitor: true,
      site: true,
    });
    await action("existing", [
      (await list()).find((t) => t.source === competing.id),
    ]);
    await guardReview(db, rev);
    assert.equal((await monitorCheck(db, schedule)).value, 80);
    const stageOnly = structuredClone(model);
    stageOnly.rows.at(-1).values.timely = 3;
    const revert = Error("test transaction rollback");
    await db
      .transaction()
      .execute(async (tx) => {
        const saved = await saveDesign(tx, p, stageOnly);
        for (let n = 0; n < 12 && (await processIndex(tx)); n++) {}
        const g = await collect(tx, a, "bf2", query, undefined, undefined, {
          dev: true,
          sites: true,
        });
        console.log(
          "Draft only, unchanged catalogue",
          saved.report.passed,
          g.work.design.approved,
          g.definitions.length,
          g.workbookFacts?.rows,
        );
        throw revert;
      })
      .catch((e) => {
        if (e !== revert) throw e;
      });
    await db
      .transaction()
      .execute(async (tx) => {
        const saved = await saveDesign(tx, p, mixed);
        assert.equal(saved.report.passed, true);
        await sql`UPDATE project_designs SET approved=now() WHERE project=${p.id} AND revision=${saved.revision}`.execute(
          tx,
        );
        await propose(tx, p, { design: saved.revision });
        const proposed = (await terms(tx, p.id)).find(
          (r) => r.alias === "K05" && r.state === "conflict",
        );
        for (const choice of ["revise", "approve"])
          await decide(tx, p, {
            choice,
            refs: [proposed],
            reason: "Synthetic chronology check",
          });
        const ordered = await active(tx, p, proposed);
        await bindMonitor(tx, p, { ...settings, ...ordered });
        console.log(
          "Reordered periods Champ actual",
          await monitorCheck(tx, schedule),
        );
        throw revert;
      })
      .catch((e) => {
        if (e !== revert) throw e;
      });
    console.log("Replacing only the IN06 timing cell");
    book.worksheets[0].name = "Other reporting routes";
    book.worksheets[0].getCell("E7").value =
      "Test only. Replace the TPR filing window.";
    await saveFile(
      db,
      p,
      "BFIU-catalogue.xlsx",
      Buffer.from(await book.xlsx.writeBuffer()),
      "QA replacement",
    );
    assert.ok((await list()).some((x) => x.alias === "IN06" && x.stale));
    console.log(
      "Replaced catalogue",
      await impact(),
      "Champ value",
      (await monitorCheck(db, schedule))?.value,
    );
    console.log(
      "After catalogue replacement Dev",
      await checkGuard(),
      "Site projection",
      (await projection(db, p, await active(db, p, metric))).values.at(-1),
    );
    const changed = structuredClone(model);
    changed.rows.at(-1).values.timely = 3;
    const resultDraft = await saveDesign(db, p, changed);
    for (let n = 0; n < 12 && (await processIndex(db)); n++) {}
    const peek = await chat();
    console.log(
      "Changed draft scenario pass",
      resultDraft.report.passed,
      "approval",
      peek.work?.design?.approved,
      "definitions",
      peek.definitions.length,
      "draft facts",
      peek.workbookFacts?.rows,
    );
    console.log(
      "Draft included in formatted context?",
      require(process.cwd() + "/src/lib/projects/context")
        .formatReferences(peek)
        .includes('"workbookFacts":{'),
    );
    await assert.rejects(guardReview(db, rev));
    await assert.rejects(monitorCheck(db, schedule));
    console.log("Revised design blocks Dev and Champ. BFIU run complete.");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    await sql.raw("DROP SCHEMA " + schema + " CASCADE").execute(db);
  }
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.destroy());
