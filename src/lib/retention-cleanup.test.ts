import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { Kysely, PostgresDialect } from 'kysely';
import type { DB } from './db/db-types';
import { migrateTaskRuns } from './db/task-run-migration';
import { migrateBrowserSessions } from './db/browser-migration';
import { migrateRetentionCleanup } from './db/retention-cleanup-migration';
import { migrateChatRetention, RetentionError, runRetention } from './chat-retention';
import { defaults, type CleanupPreview } from './retention-policy';
import { cleanupStatus, cleanRunFiles, requestCleanup, runCleanupBatch } from './retention-cleanup';

const socket=process.env.TASK_TEST_SOCKET;
test('workspace cleanup with a fixed review and durable file work',
  {skip:!socket && 'Set TASK_TEST_SOCKET to a private PostgreSQL socket'},async t=>{
  assert.ok(socket?.startsWith('/'));
  const schema='admin_cleanup_'+randomUUID().replaceAll('-','');
  const pool=new Pool({host:socket,port:5432,database:'postgres',user:'pilot',options:'-c search_path='+schema});
  const db=new Kysely<DB>({dialect:new PostgresDialect({pool})});
  const sql=(query:string)=>pool.query(query);
  await sql('CREATE SCHEMA '+schema);
  t.after(async()=>{try {await sql('DROP SCHEMA '+schema+' CASCADE');} finally {await db.destroy();}});
  for (const key of ['CHAT_RETENTION_CLEANUP_ENABLED','CHAT_RETENTION_EARLY_CLEANUP_ENABLED']) {
    const old=process.env[key];
    t.after(()=>{if (old===undefined) delete process.env[key]; else process.env[key]=old;});
    delete process.env[key];
  }
  await sql(readFileSync('src/lib/db/schema/postgres.sql','utf8'));
  await migrateTaskRuns(db);
  await migrateBrowserSessions(db);
  await migrateChatRetention(db);
  await migrateRetentionCleanup(db);
  await migrateRetentionCleanup(db);
  await sql(`
    CREATE TABLE project_chats(thread text PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE);
    INSERT INTO organizations(id,name) VALUES(7,'Alpha'),(8,'Beta');
    INSERT INTO users(id,email,role,active_organization_id) VALUES
      (1,'admin@test','user',7),(2,'owner@test','user',7),(3,'super@test','super_admin',7);
    INSERT INTO organization_memberships(organization_id,user_id,role) VALUES
      (7,1,'org_admin'),(7,2,'member'),(8,2,'member');
    INSERT INTO categories(id,organization_id,name,slug,created_by) VALUES
      (1,7,'first','first','admin@test'),(2,8,'second','second','owner@test'),(3,7,'third','third','admin@test');
    INSERT INTO threads(id,title,user_id,organization_id,created_at,updated_at,is_pinned)
      SELECT name,'private title',2,CASE WHEN name='other' THEN 8 ELSE 7 END,
        now()-interval '300 days',now()-interval '300 days',CASE WHEN name LIKE 'pin%' THEN 1 ELSE 0 END
      FROM unnest(ARRAY['pin1','pin2','pin3','pin4','pin5','other','project','manual']) AS name;
    INSERT INTO thread_categories(thread_id,category_id)
      SELECT id,CASE WHEN id='other' THEN 2 ELSE 1 END FROM threads WHERE id<>'manual';
    INSERT INTO project_chats VALUES('project');
  `);
  await pool.query(`INSERT INTO chat_retention_policies(scope,organization_id,rules,grace_until,next_check)
    VALUES(7,7,$1,now()+interval '7 days',now()+interval '8 days')`,[{...defaults,enabled:true}]);
  const seed=(count:number)=>sql(`
    INSERT INTO threads(id,title,user_id,organization_id,created_at,updated_at)
      SELECT 'case-'||i,'sensitive',1+i%2,7,now()-interval '300 days',now()-interval '300 days'
      FROM generate_series(1,${count}) i;
    INSERT INTO thread_categories(thread_id,category_id) SELECT id,1 FROM threads WHERE id LIKE 'case-%';
    INSERT INTO thread_categories VALUES ('case-1',3);`);
  const preview=async (mode='normal',user=1)=>await requestCleanup(db,user,{action:'preview',scope:7,mode}) as CleanupPreview;
  const confirm=(p:CleanupPreview,user=1,patch={})=>requestCleanup(db,user,
    {action:'confirm',id:p.id,scope:p.scope,reason:'Test run',phrase:p.phrase,...patch});
  const status=async (p:CleanupPreview)=>(await cleanupStatus(db,1,7,p.id))!;
  const policy=async ()=>(await sql('SELECT * FROM chat_retention_policies WHERE scope=7')).rows[0];
  const drain=async()=>{for(let i=0;i<30 && await runCleanupBatch(db);i++) {}};
  await seed(190);
  await t.test('disabled controls, access checks, grace and all protected exclusions',async()=>{
    await assert.rejects(preview(),RetentionError);
    process.env.CHAT_RETENTION_CLEANUP_ENABLED='true';
    await assert.rejects(preview('normal',2),RetentionError);
    await assert.rejects(preview('early',3),RetentionError);
    await assert.rejects(requestCleanup(db,3,{action:'preview',mode:'normal',scope:0}),RetentionError);
    await assert.rejects(requestCleanup(db,1,{action:'preview',mode:'normal',scope:7,ids:['other']}),RetentionError);
    const p=await preview();
    assert.equal(p.eligible,0);
    assert.equal(p.blocked,190);
    assert.equal(p.protected,5);
    assert.equal(p.projects,1);
    assert.equal(p.uncategorized,1);
    await assert.rejects(confirm(p),RetentionError);
    process.env.CHAT_RETENTION_EARLY_CLEANUP_ENABLED='true';
    await assert.rejects(preview('early'),RetentionError);
    const early=await preview('early',3);
    assert.equal(early.owners,2);
    assert.doesNotMatch(JSON.stringify(early),/case-|sensitive|@test/);
    await assert.rejects(confirm(early,3),RetentionError);
    await assert.rejects(confirm(early,1,{ackEarly:true}),RetentionError);
    await assert.rejects(confirm(early,3,{ackEarly:true,phrase:'DELETE 190 FROM Alpha'}),RetentionError);
    await assert.rejects(confirm(early,3,{ackEarly:true,reason:' '}),RetentionError);
    await sql("UPDATE chat_retention_policies SET grace_until=grace_until+interval '1 minute'");
    await assert.rejects(confirm(early,3,{ackEarly:true}),RetentionError);
    await sql("UPDATE chat_retention_policies SET grace_until=now()-interval '1 hour'");
    await assert.rejects(preview('early',3),RetentionError);
  });
  await t.test('expired, edited and equal-count substituted memberships fail closed',async()=>{
    const expired=await preview();
    await sql("UPDATE retention_runs SET expires=now() WHERE state='preview'");
    await assert.rejects(confirm(expired),RetentionError);
    const first=await preview();
    await sql("UPDATE thread_categories SET thread_id='manual' WHERE thread_id='case-2'");
    assert.equal((await preview()).eligible,first.eligible);
    await assert.rejects(confirm(first),RetentionError);
    await sql("UPDATE thread_categories SET thread_id='case-2' WHERE thread_id='manual'");
    const p=await preview();
    await sql('UPDATE chat_retention_policies SET revision=revision+1');
    await assert.rejects(confirm(p),RetentionError);
  });
  await t.test('190 rows, two tabs, 50/50/50/40, audit rollback, leased retries',async()=>{
    const before=await policy();
    const p=await preview(), duplicate=await preview();
    assert.equal(p.eligible,190);
    await Promise.all([confirm(p),confirm(p)]);
    await assert.rejects(confirm(duplicate),RetentionError);
    await assert.rejects(cleanupStatus(db,2,7,p.id),RetentionError);
    await assert.rejects(cleanupStatus(db,3,8,p.id),RetentionError);
    await sql("ALTER TABLE chat_retention_audit ADD CHECK(event<>'Cleanup batch')");
    assert.equal(await runCleanupBatch(db),false);
    assert.equal((await status(p)).deleted,0);
    assert.equal((await sql("SELECT count(*)::int AS n FROM threads WHERE id LIKE 'case-%'")).rows[0].n,190);
    await sql('ALTER TABLE chat_retention_audit DROP CONSTRAINT chat_retention_audit_event_check');
    const locker=await pool.connect();
    try {
      await locker.query('BEGIN');
      await locker.query("SELECT id FROM threads WHERE id='case-1' FOR UPDATE");
      assert.equal(await runCleanupBatch(db),false);
      assert.equal((await status(p)).deleted,0);
    } finally {
      await locker.query('ROLLBACK');
      locker.release();
    }
    await Promise.all([runCleanupBatch(db),runCleanupBatch(db)]);
    await drain();
    assert.deepEqual((await sql("SELECT deleted FROM chat_retention_audit WHERE event='Cleanup batch' ORDER BY id")).rows.map(r=>r.deleted),[50,50,50,40]);
    assert.equal((await status(p)).state,'completed');
    assert.equal((await status(p)).pendingFiles,190);
    assert.deepEqual(await policy(),before);
    assert.equal((await sql('SELECT count(*)::int AS n FROM threads')).rows[0].n,8);
    await cleanRunFiles(db,async()=>{throw Error('storage offline');});
    assert.ok((await status(p)).fileErrors>0);
    await sql('UPDATE retention_items SET retry_at=now() WHERE email IS NOT NULL');
    // Simulate a process that claimed work and died before reporting back.
    await sql("UPDATE retention_items SET retry_at=now()+interval '5 minutes',lease=gen_random_uuid() WHERE email IS NOT NULL AND thread='case-1'");
    const cleaned=new Set<string>();
    for (let i=0;i<25 && await cleanRunFiles(db,async(email,ids)=>{
      for(const id of ids) {
        assert.equal(email,Number(id.split('-')[1])%2?'owner@test':'admin@test');
        assert.ok(!cleaned.has(id));
        cleaned.add(id);
      }
    });i++) {}
    assert.equal(cleaned.size,189);
    assert.equal((await status(p)).pendingFiles,1);
    await sql("UPDATE retention_items SET retry_at=now() WHERE email IS NOT NULL");
    await cleanRunFiles(db,async(_,ids)=>{assert.deepEqual(ids,['case-1']);cleaned.add(ids[0]);});
    assert.equal(cleaned.size,190);
    assert.equal((await status(p)).pendingFiles,0);
    await confirm(p);
    assert.equal(await runCleanupBatch(db),false);
  });
  await t.test('policy and execution switches stop future batches without undoing committed work',async()=>{
    await seed(51);
    const p=await preview();
    await confirm(p);
    assert.ok(await runCleanupBatch(db));
    assert.equal((await status(p)).deleted,50);
    await sql('UPDATE chat_retention_policies SET revision=revision+1');
    await drain();
    const partial=await status(p);
    assert.equal(partial.state,'stopped');
    assert.equal(partial.deleted,50);
    assert.equal(partial.failed,1);
    assert.equal(partial.remaining,0);
    const paused=await preview();
    await confirm(paused);
    process.env.CHAT_RETENTION_CLEANUP_ENABLED='false';
    await drain();
    assert.equal((await status(paused)).state,'stopped');
    assert.equal((await status(paused)).deleted,0);
    process.env.CHAT_RETENTION_CLEANUP_ENABLED='true';
    const retry=await preview();
    await confirm(retry);
    await drain();
    assert.equal((await status(retry)).deleted,1);
    while (await cleanRunFiles(db,async()=>{})) { /* drain committed files */ }
    await sql("UPDATE chat_retention_policies SET rules=jsonb_set(rules,'{enabled}','false')");
    await assert.rejects(preview(),RetentionError);
    await sql("UPDATE chat_retention_policies SET rules=jsonb_set(rules,'{enabled}','true')");
  });
  await t.test('early exception preserves grace, excludes pins and skips changed rows after confirmation',async()=>{
    await seed(6);
    await sql(`UPDATE chat_retention_policies SET grace_until=now()+interval '1 day',
      revision=revision+1,rules=jsonb_set(rules,'{protectPinned}','false');`);
    const before=await policy();
    const paused=await preview('early',3);
    await confirm(paused,3,{ackEarly:true});
    process.env.CHAT_RETENTION_EARLY_CLEANUP_ENABLED='false';
    await drain();
    assert.equal((await status(paused)).state,'stopped');
    assert.equal((await status(paused)).deleted,0);
    process.env.CHAT_RETENTION_EARLY_CLEANUP_ENABLED='true';
    const p=await preview('early',3);
    assert.equal(p.eligible,6);
    assert.equal(p.excludedPins,5);
    await confirm(p,3,{ackEarly:true});
    await sql(`UPDATE threads SET is_pinned=1 WHERE id='case-1';
      UPDATE threads SET user_id=2 WHERE id='case-2';
      INSERT INTO messages(id,thread_id,role,content) VALUES('new','case-3','user','hi');
      INSERT INTO thread_shares(id,thread_id,share_token,created_by) VALUES('s','case-4','t',1);
      INSERT INTO task_plans(id,thread_id,user_id,tasks_json) VALUES('work','case-5','owner@test','[]');`);
    await drain();
    assert.equal((await status(p)).deleted,1);
    assert.equal((await status(p)).skipped,5);
    assert.deepEqual(await policy(),before);
    await sql("UPDATE chat_retention_policies SET grace_until=NULL");
    const normal=await preview();
    assert.equal(normal.pinned,5);
    await assert.rejects(confirm(normal),RetentionError);
    await confirm(normal,1,{ackPins:true});
    await sql("UPDATE organization_memberships SET role='member' WHERE user_id=1");
    await drain();
    assert.equal((await cleanupStatus(db,3,7,normal.id))?.state,'stopped');
    await sql("UPDATE organization_memberships SET role='org_admin' WHERE user_id=1");
    const later=await preview();
    await confirm(later,1,{ackPins:true});
    await sql("UPDATE chat_retention_policies SET next_check=now()");
    await Promise.all([runRetention(db,async()=>{}),runCleanupBatch(db)]);
    assert.equal((await status(later)).deleted+(await status(later)).skipped,later.eligible);
    assert.equal((await sql("SELECT count(*)::int AS n FROM threads WHERE id IN ('manual','other')")).rows[0].n,2);
  });
});
