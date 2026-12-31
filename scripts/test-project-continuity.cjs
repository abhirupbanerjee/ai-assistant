// Explicit disposable local database only. Run with node -r tsx/cjs.
const { migrateProjectSearch,migrateProjectDelivery } = require('../src/lib/db/project-search-migration');
const { processIndex, maintainIndex } = require('../src/lib/projects/indexer');
const { Pool } = require('pg');
const { Kysely, PostgresDialect, sql } = require('kysely');
const { strict: assert } = require('node:assert');
const { randomUUID } = require('node:crypto');
const { migrateProjects } = require('../src/lib/db/projects-migration');
const {
  actorScope,
  authorize,
  inventory,
  collect,
  content,
  readRange,
} = require('../src/lib/projects/context');
const {
  create,
  change,
  linkChat,
  nameProjectChat,
  saveFile,
  saveDesign,
  current,
  prefer,
  refreshDesign,
  details,
} = require('../src/lib/projects/store');
const { pilot } = require('../src/lib/projects/pilot');
const { workbook } = require('../src/lib/projects/workbook');
const { buffer } = require('node:stream/consumers');
const { Document, Packer, Paragraph } = require('docx');
const PDFDocument = require('pdfkit');
const pptxgen = require('pptxgenjs');
const socket = process.env.PROJECT_TEST_SOCKET;
assert.match(socket || '', /^\/tmp\/[A-Za-z0-9_-]+\/socket$/);
const schema = 'test_' + randomUUID().replaceAll('-', '');
const pool = new Pool({
  host: socket,
  port: Number(process.env.PROJECT_TEST_PORT || 55481),
  user: process.env.PROJECT_TEST_USER || 'cbob',
  database: 'postgres',
  options: '-c search_path=' + schema,
});
const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
async function run() {
  await sql.raw('CREATE SCHEMA ' + schema).execute(db);
  const fs = require('node:fs');
  const root = fs.mkdtempSync('/tmp/project-documents-');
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
    const hosting = require('../src/lib/db/site-hosting-migration');
    for (const name of [
      'migrateSiteHosting',
      'migrateSiteReleaseCoordination',
      'migrateSiteStorageCheckpoint',
      'migrateSiteRevisionInventory',
    ])
      await hosting[name](db);
    await migrateProjects(db);
    await migrateProjects(db);
    await sql`ALTER TABLE thread_uploads ADD COLUMN filepath text; ALTER TABLE thread_outputs ADD COLUMN filepath text`.execute(
      db,
    );
    await migrateProjectSearch(db);
    await migrateProjectDelivery(db);
    await migrateProjectSearch(db);
    const a = await actorScope(db, 1);
    const p = await create(db, a, 'Test', 'a');
    const other = await create(db, a, 'Other', 'e');
    for (const thread of ['c', 'd', 'e']) await assert.rejects(linkChat(db, p, thread));
    for (const actor of [
      { owner: 2, org: 10 },
      { owner: 1, org: 20 },
    ])
      await assert.rejects(authorize(db, actor, p.id));
    const xlsx = await workbook(pilot());
    const docx = await Packer.toBuffer(
      new Document({ sections: [{ children: [new Paragraph('Policy note Cedar')] }] }),
    );
    const pdf = new PDFDocument();
    pdf.text('Report Alpine');
    pdf.addPage().text('Reserve Meadow');
    pdf.end();
    const slide = new pptxgen();
    slide.addSlide().addText('Intro', { x: 1, y: 1, w: 6, h: 1 });
    const page = slide.addSlide();
    page.addText('Board Redwood', { x: 1, y: 1, w: 6, h: 1 });
    page.addNotes('Decision Acorn');
    const docs = {
      123: xlsx,
      7: docx,
      8: await buffer(pdf),
      9: Buffer.from(await slide.write({ outputType: 'nodebuffer' })),
    };
    await sql`ALTER TABLE users ADD COLUMN email text DEFAULT 'tester@example.test'`.execute(db);
    const { createArtifactPreviewRepository } = require('../src/lib/db/compat/artifact-previews');
    const { getArtifactSource } = createArtifactPreviewRepository(async () => db);
    const { readPrivateFile } = require('../src/lib/artifact-preview/source');
    const path = (id) => require('node:path').join(root, String(id));
    for (const [id, bytes] of Object.entries(docs)) {
      fs.writeFileSync(path(id), bytes);
      await sql`UPDATE ${sql.table(id === '123' ? 'thread_outputs' : 'thread_uploads')} SET filepath=${path(id)},file_size=${bytes.length} WHERE id=${Number(id)}`.execute(
        db,
      );
    }
    const resolve = async (owner, kind, id) => {
      const row = await getArtifactSource({ owner, kind, id: Number(id) });
      return { row, bytes: await readPrivateFile(root, row.filepath, 16 * 1024 * 1024) };
    };
    await assert.rejects(resolve(2, 'upload', 7));
    await assert.rejects(resolve(1, 'output', 124));
    const before = await inventory(db, a, 'a');
    assert.equal(before.items.length, 4);
    assert.equal((await inventory(db, a, 'b')).items.length, 0);
    await change(db, a, p.id, 1, 'link', (tx) => linkChat(tx, p, 'b'));
    await sql`UPDATE threads SET title='Test · New chat' WHERE id='b'`.execute(db);
    await nameProjectChat(db, 'b', 2, 'Wrong owner');
    await nameProjectChat(db, 'b', 1, 'Delivery  planning');
    await nameProjectChat(db, 'b', 1, 'Must not overwrite');
    assert.equal(
      (await sql`SELECT title FROM threads WHERE id='b'`.execute(db)).rows[0].title,
      'Test · Delivery planning',
    );
    await assert.rejects(change(db, a, p.id, 1, 'stale', async () => {}));
    const snapshot = await inventory(db, a, 'b');
    assert.equal(snapshot.items.length, 4);
    const load = async (job) => {
      const id = job.output_id || job.upload_id;
      const src = await resolve(1, job.output_id ? 'output' : 'upload', id);
      return { filename: src.row.filename, bytes: src.bytes };
    };
    const encoder = {
      model: 'test-only',
      encode: async (texts) => texts.map((t) => (/Meadow|grassland/i.test(t) ? [1, 0] : [0, 1])),
    };
    const drain = async (loader) => {
      for (let i = 0; i < 40; i++) if (!(await processIndex(db, loader, encoder))) return;
      throw Error('queue did not drain');
    };
    const cold = await collect(db, a, 'b', 'K052 Cedar Meadow Redwood Acorn', resolve);
    assert.equal(cold.stats.unavailable, 0);
    assert.equal(cold.evidence.length, 4);
    console.log('Before indexing from temporary files, ms', cold.stats.durationMs);
    await Promise.all([drain(load), drain(load)]);
    assert.equal(
      (await sql`SELECT * FROM project_index_jobs WHERE state='ready'`.execute(db)).rows.length,
      4,
    );
    await sql`INSERT INTO threads SELECT 'older-'||g,1,10,'Other thread',now() FROM generate_series(1,18) g;
    INSERT INTO messages VALUES('oldest','older-1','user','Lighthouse test decision',null,now()-interval '1 year')`.execute(
      db,
    );
    await sql`INSERT INTO project_chats(thread,project) SELECT id,${p.id}::uuid FROM threads WHERE id LIKE 'older-%'`.execute(
      db,
    );
    assert.match(
      JSON.stringify((await collect(db, a, 'b', 'Lighthouse minimum', resolve)).prior),
      /Lighthouse/,
    );
    assert.match(JSON.stringify((await collect(db, a, 'b', 'minimum', resolve)).prior), /17 percent/);
    const paraphrase = await collect(db, a, 'b', 'grassland', resolve, encoder);
    assert.equal(paraphrase.evidence[0].match, 'semantic');
    assert.match(paraphrase.evidence[0].quote, /Meadow/);
    const query = 'Use Emerald Everglade threshold K052 Cedar Meadow Redwood Acorn';
    for (let i = 0; i < 3; i++) {
      const start = performance.now();
      const data = JSON.stringify(await collect(db, a, 'b', query, resolve));
      console.log('Pass', i + 1, 'ms', Math.round(performance.now() - start), 'characters', data.length);
      for (const term of [
        'Emerald',
        'Everglade',
        '17 percent',
        'K052',
        'Cedar',
        'Meadow',
        'Redwood',
        'Acorn',
      ])
        assert.ok(data.includes(term), term + ' missing in ' + data.slice(-880));
      assert.doesNotMatch(data, /PRIVATE TOOL|CROSS PROJECT|Expired|Other.xlsx/);
    }
    await sql`INSERT INTO thread_uploads VALUES(20,'a','Policy.docx',1000,now()+interval '1 second')`.execute(
      db,
    );
    const duplicate = await collect(db, a, 'b', 'Cedar policy', async (...args) =>
      args[2] === '20'
        ? {
            row: { organization_id: 10, thread_id: 'a', filename: 'Policy.docx' },
            bytes: await Packer.toBuffer(
              new Document({ sections: [{ children: [new Paragraph('Latest Juniper')] }] }),
            ),
          }
        : resolve(...args),
    );
    assert.match(JSON.stringify(duplicate.evidence), /Juniper/);
    assert.doesNotMatch(JSON.stringify(duplicate.evidence), /Cedar/);
    assert.equal(duplicate.stats.alternatives, 1);
    await sql`DELETE FROM thread_uploads WHERE id=20`.execute(db);
    let revoked = false;
    await assert.rejects(
      collect(db, a, 'b', 'Cedar', async (...args) => {
        if (!revoked) {
          revoked = true;
          await sql`INSERT INTO thread_source_policies VALUES ('a','{"mode":"selected"}')`.execute(db);
        }
        return resolve(...args);
      }),
    );
    assert.ok(revoked);
    await sql`DELETE FROM thread_source_policies`.execute(db);
    docs[7] = await Packer.toBuffer(
      new Document({ sections: [{ children: [new Paragraph('New policy Pine')] }] }),
    );
    fs.writeFileSync(path(7), docs[7]);
    const updated = await collect(db, a, 'b', 'Cedar', resolve);
    assert.match(JSON.stringify(updated.evidence), /Pine/);
    assert.doesNotMatch(JSON.stringify(updated.evidence), /Cedar/);
    fs.writeFileSync(path(7), docx);
    await drain(load);
    await sql`INSERT INTO thread_uploads VALUES(21,'b','Temporary.txt',20,now())`.execute(db);
    await drain(async (j) => {
      if (j.upload_id !== 21) return load(j);
      await sql`DELETE FROM thread_uploads WHERE id=21`.execute(db);
      return { filename: 'Temporary.txt', bytes: Buffer.from('Discard this section') };
    });
    assert.equal(
      (await sql`SELECT * FROM project_index_sections WHERE body='Discard this section'`.execute(db)).rows
        .length,
      0,
    );
    await sql`INSERT INTO chat_source_turns VALUES('a')`.execute(db);
    assert.ok((await collect(db, a, 'b', query, resolve)).prior.every((t) => t.chat !== 'a'));
    await sql`DELETE FROM chat_source_turns`.execute(db);
    const book = await content(db, a, snapshot, 'output:123', resolve);
    const range = await readRange(book, { sheet: 'Metrics', cells: 'A1:E2' });
    assert.equal(range.values[5].value, 'K021');
    const read = await readRange(book, { page_start: 1, page_end: 1 });
    assert.ok(read.truncated);
    let whole = read.content,
      part = read;
    while (part.truncated) {
      part = await readRange(book, {
        page_start: 1,
        page_end: 1,
        from_char: part.next_from_char,
        source_version: read.sourceVersion,
      });
      whole += part.content;
    }
    assert.equal(whole.split('\n').filter((r) => r.startsWith('K')).length, 129);
    await assert.rejects(readRange(book, { source_version: 'wrong' }));
    await assert.rejects(content(db, a, snapshot, 'output:125', resolve));
    await sql`INSERT INTO thread_source_policies VALUES ('a','{"mode":"selected"}')`.execute(db);
    assert.equal((await inventory(db, a, 'b')).items.length, 0);
    assert.equal((await inventory(db, a, 'a')).items.length, 0);
    assert.ok((await collect(db, a, 'b', query, resolve)).prior.every((t) => t.chat !== 'a'));
    await sql`DELETE FROM thread_source_policies`.execute(db);
    const file = await change(db, a, p.id, 2, 'retain', (tx) =>
      saveFile(tx, p, 'Catalogue.xlsx', xlsx, 'output:123'),
    );
    await sql`DELETE FROM threads WHERE id='a'`.execute(db);
    assert.equal(
      (await sql`SELECT 1 FROM project_index_jobs WHERE output_id=123 OR upload_id IN (7,8,9)`.execute(db))
        .rows.length,
      0,
    );
    assert.equal((await sql`SELECT 1 FROM thread_outputs WHERE id=123`.execute(db)).rows.length, 1);
    const retained = await inventory(db, a, 'b');
    assert.equal(retained.items.length, 1);
    const retainedDoc = await content(db, a, retained, 'project:' + file.id);
    assert.equal(retainedDoc.sourceVersion, book.sourceVersion);
    assert.equal((await readRange(retainedDoc, { page_start: 1, page_end: 1 })).content, read.content);
    assert.equal(
      (await change(db, a, p.id, 3, 'import', (tx) => saveDesign(tx, p, null, file.id))).report.passed,
      true,
    );
    for (let i = 0; i < 6; i++)
      await saveFile(db, p, 'new' + i + '.txt', Buffer.from('Unrelated content'), 'upload');
    await drain();
    const question =
      'Using only this private project, identify K052 and calculate it for each bank and the sector in Q3 2026';
    const readFacts = (dev) => collect(db, a, 'b', question, resolve, undefined, { dev, sites: true });
    assert.equal((await readFacts(false)).workbookFacts, undefined);
    const draftFacts=await readFacts(true);
    assert.equal(draftFacts.workbookFacts,undefined);
    assert.ok(!draftFacts.evidence.some(e=>e.quote?.includes('K052')));
    await sql`UPDATE project_designs SET approved=now() WHERE project=${p.id} AND revision=1`.execute(db);
    const found = await readFacts(true);
    assert.equal(found.workbookFacts?.documentId, 'project:' + file.id);
    assert.equal(found.workbookFacts.checks[0].expected, 4.8);
    assert.ok(found.evidence.some((e) => e.quote?.includes('K052')));
    const { recordOutput } = require('../src/lib/projects/provenance');
    await sql`INSERT INTO thread_outputs VALUES(800,'b','Executive.txt',10,now(),null)`.execute(db);
    await recordOutput(
      db,
      { threadId: 'b', organizationId: 10, projectOwner: 1, projectEvidence: found },
      800,
      'b',
    );
    const record = (await sql`SELECT manifest FROM project_output_sources WHERE output_id=800`.execute(db))
      .rows[0].manifest;
    assert.ok(record.files.some((r) => r.id === 'project:' + file.id && r.digest === file.digest));
    assert.deepEqual(record.files.find((r) => r.id === 'project:' + file.id).ranges, [
      'Metrics!A4:E4',
      'Rows!A16:D16',
      'Rows!A17:D17',
      'Tests!A5:D5',
    ]);
    assert.doesNotMatch(JSON.stringify(record), /K052|quote/);
    assert.ok((await inventory(db, a, 'b')).items.some((i) => i.documentId === 'output:800'));
    const revised = await saveFile(
      db,
      p,
      'Catalogue.xlsx',
      await workbook(require('../src/lib/projects/pilot').operations()),
      'new version',
    );
    await drain();
    const fresh = await readFacts(true);
    assert.equal(fresh.workbookFacts, undefined);
    assert.ok(!fresh.evidence.some((e) => e.quote?.includes('K052')));
    assert.equal((await current(db, p)).stale, true);
    assert.ok(!fresh.files.some((f) => f.documentId === 'output:800'));
    assert.equal(fresh.files.find((f) => f.filename === 'Catalogue.xlsx').revision, 2);
    await assert.rejects(content(db, a, await inventory(db, a, 'b'), 'project:' + file.id));
    await sql`DELETE FROM project_files WHERE id=${revised.id}`.execute(db);
    assert.equal(
      (await sql`SELECT 1 FROM project_index_jobs WHERE file_id=${revised.id}`.execute(db)).rows.length,
      0,
    );
    const design = await current(db, p);
    assert.equal(design.model.metrics.length, 129);
    assert.equal(design.digest, file.digest);
    await sql`INSERT INTO site_projects(id,draft_revision,owner_id,name,subdomain,brief) VALUES('site','draft',1,'test','test','test')`.execute(
      db,
    );
    await sql`INSERT INTO project_sites(site,project,revision,head,required) VALUES('site',${p.id},1,'draft',true)`.execute(
      db,
    );
    await assert.rejects(
      sql`UPDATE site_projects SET approved_revision='draft'`.execute(db),
      /PROJECT_VERIFICATION_REQUIRED/,
    );
    await sql`UPDATE project_sites SET report='{"passed":true}'`.execute(db);
    await sql`UPDATE site_projects SET approved_revision='draft'`.execute(db);
    await change(db, a, p.id, 4, 'revise', (tx) => saveDesign(tx, p, pilot(2027)));
    await assert.rejects(
      sql`UPDATE site_projects SET live_revision='draft'`.execute(db),
      /PROJECT_VERIFICATION_REQUIRED/,
    );
    const oldSource = (await current(db, p)).workbook;
    const replacement = await saveFile(db, p, 'Design.xlsx', await workbook(pilot(2028)), 'upload');
    assert.equal((await refreshDesign(db, p)).revision, 3);
    assert.equal((await current(db, p)).approved, null);
    await prefer(db, p, oldSource, true);
    assert.equal((await refreshDesign(db, p)).revision, 4);
    assert.equal((await current(db, p)).workbook, oldSource);
    await prefer(db, p, oldSource, false);
    assert.equal((await refreshDesign(db, p)).revision, 5);
    assert.equal((await current(db, p)).workbook, replacement.id);
    assert.equal((await details(db, a, p.id, true, true)).design.revision, 5);
    console.log(
      'Passed history depth, revocation, live hash change, worker deletion race, lineage, refresh and pin tests',
    );
    const { linkedWork } = require('../src/lib/projects/provenance');
    assert.equal(await linkedWork(db, p, { dev: false, sites: false }), undefined);
    assert.equal((await linkedWork(db, p, { dev: true, sites: false })).design.revision, 5);
    const { siteContext, allowedSites, createLinkedSite } = require('../src/lib/projects/site-context');
    const scope = await siteContext(db, 1, 'b', p.id);
    await assert.rejects(siteContext(db, 1, 'e', p.id));
    await createLinkedSite(scope, async (tx) => {
      await sql`INSERT INTO site_projects(id,owner_id,name,subdomain,brief) VALUES('created',1,'example','example','example')`.execute(
        tx,
      );
      return { id: 'created' };
    });
    assert.ok((await allowedSites(scope)).has('created'));
    assert.ok(!(await allowedSites(await siteContext(db, 1, 'e'))).has('created'));
    await assert.rejects(siteContext(db, 2, 'b', p.id), /PROJECT_UNAVAILABLE/);
    await assert.rejects(
      createLinkedSite(scope, async () => ({ id: 'created' })),
      /Project changed/,
    );
    const { mkdtempSync, rmSync } = require('node:fs');
    const staging = mkdtempSync('/tmp/project-hosting-');
    try {
      Object.assign(process.env, {
        DATA_DIR: staging,
        SITE_HOSTING_ENABLED: 'true',
        NEXTAUTH_URL: 'https://assistant.test',
        SITE_BASE_URL: 'https://sites.test',
        SITE_SIGNING_SECRET: randomUUID(),
        ARTIFACT_PREVIEW_ENABLED: 'false',
      });
      const { createWebsite } = require('../src/lib/dev/website-storage');
      const { dashboard } = require('../src/lib/projects/dashboard');
      const { rebuildDrafts, buildDeck } = require('../src/lib/projects/refresh');
      const { readSiteFile } = require('../src/lib/site-hosting/store');
      const original = await current(db, p, 2);
      const site = await db
        .transaction()
        .execute(async (tx) =>
          createWebsite(
            1,
            'Sample',
            'Temporary test',
            await dashboard(original.model, original.source),
            undefined,
            tx,
          ),
        );
      await sql`INSERT INTO project_sites(site,project,revision,head,required) VALUES(${site.site},${p.id},2,${site.revision},true)`.execute(
        db,
      );
      await sql`UPDATE site_projects SET stage='preview' WHERE id='site'; UPDATE project_sites SET head='edited-elsewhere' WHERE site='site'`.execute(
        db,
      );
      await sql`UPDATE project_designs SET approved=now() WHERE project=${p.id} AND revision=5`.execute(db);
      const approved = await current(db, p);
      const created = [];
      await db.transaction().execute((tx) => rebuildDrafts(tx, p, approved, created));
      assert.equal(created.length, 1);
      assert.equal(created[0].site, site.site);
      assert.notEqual(created[0].revision, site.revision);
      assert.equal(
        (await sql`SELECT draft_revision FROM site_projects WHERE id='site'`.execute(db)).rows[0]
          .draft_revision,
        'draft',
      );
      const head = created[0].revision;
      const reloaded = await readSiteFile(site.site, head, 'index.html');
      assert.ok(reloaded.content.toString().includes(approved.digest));
      await assert.rejects(buildDeck(db, p, approved, site.site, head, new AbortController().signal));
      // A linked, pre-project static Site needs an explicit conversion. The
      // same action must also allow an engine-only upgrade on a managed draft.
      const legacy = await db
        .transaction()
        .execute((tx) =>
          createWebsite(
            1,
            'Legacy',
            'Static pilot',
            '<!doctype html><html><head><title>Test</title></head><body><nav>Overview</nav><main>Original</main></body></html>',
            undefined,
            tx,
          ),
        );
      const target = {
        site: legacy.site,
        siteVersion: legacy.version,
        draft: legacy.revision,
        mode: 'adopt',
      };
      const rebuild = (args, project = p, design = approved) =>
        db.transaction().execute((tx) => rebuildDrafts(tx, project, design, created, args));
      await assert.rejects(rebuild(target), /Project changed/);
      await sql`INSERT INTO project_sites(site,project) VALUES(${legacy.site},${p.id})`.execute(db);
      await assert.rejects(rebuild(target, other), /Project changed/);
      await assert.rejects(rebuild(target, p, { ...approved, stale: true }), /Project changed/);
      await assert.rejects(rebuild({ ...target, siteVersion: legacy.version + 1 }), /Project changed/);
      await assert.rejects(rebuild({ ...target, mode: 'refresh' }), /independent changes/);
      const state = async (id) =>
        (
          await sql`SELECT s.*,x.required,x.report,x.head,x.revision FROM site_projects s
        JOIN project_sites x ON x.site=s.id WHERE s.id=${id}`.execute(db)
        ).rows[0];
      await sql`UPDATE site_projects SET live_revision=draft_revision WHERE id=${legacy.site}`.execute(db);
      await assert.rejects(rebuild(target), /Project changed/);
      await sql`UPDATE site_projects SET live_revision=null WHERE id=${legacy.site}`.execute(db);
      assert.equal(created.length, 1);
      await rebuild(target);
      const converted = await state(legacy.site);
      assert.equal(converted.head, converted.draft_revision);
      assert.equal(converted.revision, approved.revision);
      assert.equal(converted.required, true);
      assert.equal(converted.report, null);
      assert.equal(converted.live_revision, null);
      assert.ok(JSON.parse(converted.revision_inventory)[legacy.revision] === false);
      assert.match(
        (await readSiteFile(legacy.site, legacy.revision, 'index.html')).content.toString(),
        /Original/,
      );
      assert.ok(
        (await readSiteFile(legacy.site, converted.head, 'index.html')).content.equals(reloaded.content),
      );
      await assert.rejects(rebuild(target), /Project changed/);
      await assert.rejects(
        rebuild({ ...target, mode: 'refresh', siteVersion: converted.version, draft: converted.head }),
        /already uses/,
      );
      // Simulate an older managed engine with the current design revision.
      await sql`UPDATE project_sites SET revision=${approved.revision},report='{"passed":true}' WHERE site=${site.site}`.execute(
        db,
      );
      await sql`UPDATE site_projects SET draft_revision=${site.revision}
        WHERE id=${site.site}`.execute(db);
      const old = await state(site.site);
      const refresh = { site: site.site, siteVersion: old.version, draft: site.revision, mode: 'refresh' };
      await assert.rejects(rebuild(refresh), /independent changes/);
      await sql`UPDATE project_sites SET head=${site.revision} WHERE site=${site.site}`.execute(db);
      await sql`UPDATE site_projects SET approved_revision=draft_revision,stage='deploy' WHERE id=${site.site}`.execute(
        db,
      );
      await rebuild(refresh);
      const updated = await state(site.site);
      assert.notEqual(updated.head, site.revision);
      assert.equal(updated.revision, approved.revision);
      assert.equal(updated.approved_revision, null);
      assert.equal(updated.report, null);
      assert.equal(updated.stage, 'preview');
      assert.equal((await state(legacy.site)).head, converted.head);
      await assert.rejects(
        sql`UPDATE site_projects SET approved_revision=draft_revision WHERE id=${site.site}`.execute(db),
        /PROJECT_VERIFICATION_REQUIRED/,
      );
      await require('./check-connected-project.cjs')(db,p,approved);
      console.log(
        'Private conversion, same-design rebuild, stale and edited draft guards, release gate and deck checks passed.',
      );
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
    for (const count of [1, 10, 50, 200]) {
      const bytes = Buffer.from('Decision Evergreen');
      const digest = require('../src/lib/artifact-preview/policy').hash(bytes);
      await sql`INSERT INTO project_files(id,project,name,data,digest,origin,revision)
     SELECT gen_random_uuid(),${other.id}::uuid,'fixture-'||i||'.txt',${bytes}::bytea,${digest}::text,'fixture',1
     FROM generate_series(1,${count}::int) i ON CONFLICT DO NOTHING`.execute(db);
      await sql`WITH jobs AS (
     UPDATE project_index_jobs j SET state='ready',digest=f.digest FROM project_files f WHERE f.id=j.file_id AND f.project=${other.id} AND j.state='queued' RETURNING j.id)
     INSERT INTO project_index_sections SELECT id,1,0,'Decision Evergreen',null FROM jobs`.execute(db);
      for (const concurrency of [1, 5, 20]) {
        const start = performance.now();
        const runs = await Promise.all(
          Array.from({ length: concurrency }, () => collect(db, a, 'e', 'Evergreen', resolve)),
        );
        assert.ok(
          runs.every(
            (r) =>
              r.stats.indexed === count && r.evidence[0].quote.includes('Evergreen') && r.files.length <= 16,
          ),
        );
        console.log(
          'Fixture',
          count,
          'indexed files,',
          concurrency,
          'concurrent requests, batch ms',
          Math.round(performance.now() - start),
        );
      }
    }
    await require('./check-project-definitions.cjs')(db,a);
    await require('./check-bfiu.cjs')(db,a);
    await sql`UPDATE organization_memberships SET status='removed' WHERE user_id=1`.execute(db);
    await assert.rejects(authorize(db, await actorScope(db, 1), p.id));
    console.log(
      'Isolation, stale updates, selected sources, expiry, retention, revision gate and four Office/PDF reads passed.',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    await sql.raw('DROP SCHEMA ' + schema + ' CASCADE').execute(db);
  }
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.destroy());
