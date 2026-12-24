// Run with tsx and HTML_TEST_SOCKET pointing to a private disposable PostgreSQL
// Unix socket. The script only uses its own randomly named test schema.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Kysely, PostgresDialect, sql } = require('kysely');
const { Pool } = require('pg');
const { migrateHtmlRecovery, migrateArtifactRecovery, migrateChatStops } = require('../src/lib/db/html-recovery-migration');
const socket = process.env.HTML_TEST_SOCKET;
assert.match(socket || '', /^\/tmp\/[A-Za-z0-9_-]+\/socket$/);
const schema = 'html_' + randomUUID().replaceAll('-', '');
const pool = new Pool({
  host: socket,
  user: 'ebook',
  database: 'postgres',
  port: 55316,
  options: '-c search_path=' + schema,
});
const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
const moduleId = require.resolve('../src/lib/db/kysely');
require.cache[moduleId] = {
  id: moduleId,
  filename: moduleId,
  loaded: true,
  exports: { getReadyDb: async () => db },
};
const { HtmlRecovery, pendingHtml } = require('../src/lib/docgen/html/recovery');

async function run() {
  await sql.raw('CREATE SCHEMA ' + schema).execute(db);
  try {
    await sql`CREATE TABLE organizations(id int primary key);
      CREATE TABLE users(id int primary key);
      CREATE TABLE threads(id text primary key,user_id int);
      CREATE TABLE messages(id text primary key,thread_id text,role text,created_at timestamptz default now());
      CREATE TABLE thread_outputs(id serial primary key,thread_id text,message_id text);
      INSERT INTO organizations VALUES(1),(2);
      INSERT INTO users VALUES(1),(2);
      INSERT INTO threads VALUES('a',1),('b',2);
      INSERT INTO messages VALUES('m','a','user'),('n','b','user')`.execute(db);
    await migrateHtmlRecovery(db);
    await migrateHtmlRecovery(db);
    await migrateArtifactRecovery(db);
    await migrateArtifactRecovery(db);
    await migrateChatStops(db);
    await migrateChatStops(db);
    const { watchStop, requestStop, validAttempt } = require('../src/lib/chat-stop');
    const attempt = randomUUID();
    assert.ok(validAttempt(attempt));
    assert.equal(validAttempt('not-a-uuid'), false);
    const active = watchStop('a', attempt);
    const other = watchStop('b', attempt);
    const resume = watchStop('a', randomUUID());
    try {
      await active.check();
      await requestStop('a', attempt);
      await requestStop('a', attempt);
      await assert.rejects(active.check(), /Generation stopped/);
      assert.ok(active.signal.aborted);
      await other.check();
      await resume.check();
      await sql`UPDATE chat_stops SET created_at=now()-interval '2 hours'`.execute(db);
      const expired = watchStop('a', attempt);
      try { await expired.check(); } finally { expired.close(); }
    } finally { active.close(); other.close(); resume.close(); }
    console.log('PASS: Stop isolates attempts, threads, Resume and expired markers');
    const who = { owner: 1, organization: 1, threadId: 'a', messageId: 'm', categories: [4, 5] };
    const plan = { title: 'Test', outline: 'outline', kind: 'book', model: 'model', total: 2 };
    const first = new HtmlRecovery(who);
    await first.claim(plan);
    const chapter = { title: 'A', sections: [{ heading: 'A', content: 'example' }] };
    await first.append(chapter, 0);
    await assert.rejects(new HtmlRecovery(who).claim());
    await sql`UPDATE html_checkpoints SET lease_until=now()-interval '1 minute'`.execute(db);
    for (const other of [
      { owner: 2 },
      { organization: 2 },
      { threadId: 'b' },
      { messageId: 'n' },
      { categories: [] },
    ]) {
      await assert.rejects(new HtmlRecovery({ ...who, ...other }).claim());
    }
    assert.equal(await pendingHtml('a', 'm', 2), null);
    const second = new HtmlRecovery({ ...who, categories: [5, 4] });
    const saved = await second.claim();
    assert.deepEqual(saved.chapters, [chapter]);
    await assert.rejects(first.append(chapter, 1));
    await first.close();
    await assert.rejects(second.append(chapter, 0));
    await second.append({ ...chapter, title: 'B' }, 1);
    const publish = (worker) =>
      db.transaction().execute(async (tx) => {
        const out = await tx
          .insertInto('thread_outputs')
          .values({ thread_id: 'a' })
          .returning('id')
          .executeTakeFirstOrThrow();
        await worker.register(tx, out.id);
        return out.id;
      });
    const output = await publish(second);
    await assert.rejects(publish(second));
    await second.close();
    const third = new HtmlRecovery(who);
    assert.equal((await third.claim()).output_id, output);
    await assert.rejects(db.transaction().execute((tx) => third.finish(tx, 'answer', [])));
    await db.transaction().execute((tx) => third.finish(tx, 'answer', [output]));
    await third.close();
    assert.equal(await pendingHtml('a', 'm', 1), null);
    assert.deepEqual((await sql`SELECT * FROM thread_outputs`.execute(db)).rows, [
      { id: output, thread_id: 'a', message_id: 'answer' },
    ]);
    const batch = new HtmlRecovery(who);
    const steps = [
      {name:'xlsx_gen',raw:'{"filename":"pilot.xlsx"}'},
      {name:'chart_gen',raw:'{"title":"Pilot"}'},
    ];
    await batch.prepare(steps, 'model', 'exports');
    const registerStep = worker => db.transaction().execute(async tx => {
      const row = await tx.insertInto('thread_outputs').values({thread_id:'a'})
        .returning('id').executeTakeFirstOrThrow();
      await worker.mark(0,{output:row.id},tx);
      return row.id;
    });
    await sql`UPDATE html_checkpoints SET lease_until=now()-interval '1 minute'`.execute(db);
    const replacement = new HtmlRecovery(who);
    await replacement.claim();
    await assert.rejects(registerStep(batch));
    await batch.close();
    const file = await registerStep(replacement);
    await replacement.close();
    const final = new HtmlRecovery(who);
    const state = await final.claim();
    assert.equal(state.steps[0].output,file);
    assert.equal((await pendingHtml('a','m',1)).completed,1);
    await assert.rejects(registerStep(final));
    const render = () => final.execute(1,'chart_gen',steps[1].raw,async () =>
      JSON.stringify({success:true,visualizationHint:{chartType:'bar'}}));
    const chart = await render();
    assert.equal(await final.execute(1,'chart_gen',steps[1].raw,async()=>assert.fail('repeated chart')),chart);
    assert.equal((await pendingHtml('a','m',1)).completed,2);
    await assert.rejects(db.transaction().execute(tx=>final.finish(tx,'wrong',[])));
    await db.transaction().execute(tx=>final.finish(tx,'batch',[file]));
    await final.close();
    assert.equal((await sql`SELECT * FROM thread_outputs`.execute(db)).rows.length,2);
    assert.equal(await pendingHtml('a','m',1),null);
    console.log('PASS mixed batch, fenced output, replay, chart cache and exact attachment IDs');
    const transient = new HtmlRecovery(who);
    await transient.prepare([{name:'xlsx_gen',raw:'{}'}], 'model', 'Excel');
    await transient.execute(0,'xlsx_gen','{}',async()=>JSON.stringify({success:false,errorCode:'MEMORY_LIMIT'}));
    await transient.close();
    const retry = new HtmlRecovery(who);
    const pending = await retry.claim();
    assert.equal(pending.steps[0].failed,undefined);
    await assert.rejects(db.transaction().execute(tx=>retry.finish(tx,'invalid',[])));
    await retry.execute(0,'xlsx_gen','{}',async()=>JSON.stringify({success:false,errorCode:'INVALID_INPUT'}));
    assert.equal(await pendingHtml('a','m',1),null);
    await db.transaction().execute(tx=>retry.finish(tx,'failed',[]));
    await retry.close();
    console.log('PASS memory pressure retained the checkpoint and invalid input did not offer a dead resume button');
    const expiring = new HtmlRecovery(who);
    await expiring.claim(plan);
    await expiring.close();
    await sql`UPDATE html_checkpoints SET expires_at=now()-interval '1 day'`.execute(db);
    await assert.rejects(new HtmlRecovery(who).claim());
    await sql`DELETE FROM messages WHERE id='m'`.execute(db);
    assert.equal((await sql`SELECT * FROM html_checkpoints`.execute(db)).rows.length, 0);
    console.log(
      'PASS migration, lease, takeover, scope, stale writer, ordering, duplicate registration, receipt recovery, completion, expiry and deletion',
    );
  } finally {
    await sql.raw('DROP SCHEMA ' + schema + ' CASCADE').execute(db);
    await db.destroy();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
