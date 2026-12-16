import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { Kysely, PostgresDialect } from 'kysely';
import type { DB } from './db/db-types';
import { migrateBrowserSessions } from './db/browser-migration';
import { migrateTaskRuns } from './db/task-run-migration';
import { migrateChatRetention, deleteReviewedChats, personalView, protectChat, retentionWarnings, runRetention, adminView, reviewPolicy, RetentionError } from './chat-retention';

import { defaults, validPolicy } from './retention-policy';

const socket=process.env.TASK_TEST_SOCKET;
test('chat cleanup rechecks ownership, dates, categories, sharing, pinned state and administrator policies',
  {skip:!socket && 'Set TASK_TEST_SOCKET to a private PostgreSQL socket'},async t=>{
    assert.ok(socket?.startsWith('/'));
    const schema='cleanup_'+randomUUID().replaceAll('-','');
    const pool=new Pool({host:socket,port:5432,database:'postgres',user:'pilot',options:'-c search_path='+schema});
    const db=new Kysely<DB>({dialect:new PostgresDialect({pool})});
    await pool.query('CREATE SCHEMA '+schema);
    t.after(async()=>{try {await pool.query('DROP SCHEMA '+schema+' CASCADE');} finally {await db.destroy();}});
    await pool.query(readFileSync('src/lib/db/schema/postgres.sql','utf8'));
    await migrateTaskRuns(db);
    await migrateBrowserSessions(db);
    await migrateChatRetention(db);
    await migrateChatRetention(db);

    await pool.query(`
      INSERT INTO organizations(id,name) VALUES(7,'one'),(8,'two');
      INSERT INTO users(id,email,role,active_organization_id) VALUES(1,'a@test','user',7),(2,'b@test','user',7);
      INSERT INTO organization_memberships(organization_id,user_id) VALUES(7,1),(7,2),(8,1);
      UPDATE organization_memberships SET role='org_admin' WHERE user_id=1 AND organization_id=7;
      INSERT INTO categories(id,organization_id,name,slug,created_by)
        VALUES(1,7,'First','first','a@test'),(2,8,'Second','second','a@test');
      INSERT INTO threads(id,title,user_id,organization_id,created_at,updated_at)
        SELECT id,id,CASE WHEN id='other' THEN 2 ELSE 1 END,
          CASE WHEN id='legacy' THEN NULL WHEN id='foreign' THEN 8 ELSE 7 END,
          now()-interval '200 days',now()-interval '1 day' *
          CASE id WHEN 'young' THEN 29 WHEN 'recent' THEN 179 WHEN 'changed' THEN 31 ELSE 200 END
          FROM unnest(ARRAY['old','young','legacy','other','foreign','changed','new_message','pin','shared',
            'working','categorized','recent','mixed','protected','current','manual_only','copy','scheduled']) AS id;
      UPDATE threads SET is_pinned=1 WHERE id IN ('pin','protected');
      UPDATE threads SET thread_kind='shared_copy' WHERE id='copy';
      INSERT INTO thread_categories(thread_id,category_id)
        VALUES('categorized',1),('mixed',1),('mixed',2),('protected',1),('recent',1);
      INSERT INTO messages(id,thread_id,role,content) VALUES ('latest','new_message','user','Hi');
      INSERT INTO thread_shares(id,thread_id,share_token,created_by) VALUES('link','shared','test',1);
      INSERT INTO task_schedules(id,request_id,user_id,organization_id,thread_id,definition,revision,cadence,local_start,zone,catch_up)
        VALUES (gen_random_uuid(),gen_random_uuid(),1,7,'scheduled','{}','v1','daily','09:00','UTC',false);
      INSERT INTO task_plans(id,thread_id,user_id,tasks_json) VALUES('plan','working','a@test','[]');
    `);
    const removed:string[]=[];
    const cleanup=async (email:string,ids:string[])=>{
      for (const id of ids) assert.equal(email,id==='other'?'b@test':'a@test');
      removed.push(...ids);
    };
    const view=()=>adminView(db,1,7);
    const setup=async (patch:Partial<typeof defaults>)=>{
      const {revision,graceUntil,...current}=(await view()).policy;
      const request={scope:7,policy:{...current,...patch},revision};
      const preview=await reviewPolicy(db,1,{...request,action:'preview'});
      await reviewPolicy(db,1,{...request,action:'save',token:preview.token});
      return preview;
    };
    const due=()=>pool.query("UPDATE chat_retention_policies SET next_check=now(),grace_until=now()-interval '1 minute'");
    assert.equal((await view()).policy.enabled,false);
    assert.equal((await view()).policy.uncategorizedDays,30);
    assert.equal((await view()).policy.categorizedDays,180);
    await assert.rejects(adminView(db,2,7),RetentionError);
    await assert.rejects(adminView(db,1,8),RetentionError);
    await assert.rejects(adminView(db,1,0),RetentionError);
    const first={scope:7,revision:0,policy:{...defaults,enabled:true},action:'save'};
    await assert.rejects(reviewPolicy(db,1,first),RetentionError);
    await assert.rejects(reviewPolicy(db,2,first),RetentionError);
    const manual=(ids:string[],scope=7)=>deleteReviewedChats(db,1,scope,ids,cleanup);
    const list=async()=> (await personalView(db,1,false,0)).chats.map(c=>c.id).sort();
    assert.deepEqual(await list(),['changed','current','manual_only','old']);
    assert.deepEqual((await personalView(db,1,false,0,true)).chats,[]);
    for (const blocked of ['young','new_message','categorized','other','pin','shared','working','copy','scheduled','foreign','legacy']) {
      await assert.rejects(manual(['old',blocked]),RetentionError);
    }
    await assert.rejects(manual(['old','old']),RetentionError);
    await assert.rejects(manual(['old'],8),RetentionError);
    assert.equal(removed.length,0);
    assert.deepEqual((await setup({enabled:true})).counts,{uncategorized:5,categorized:1,protected:7});
    assert.ok((await view()).policy.graceUntil);
    await assert.rejects(reviewPolicy(db,1,first),RetentionError);
    await pool.query('UPDATE chat_retention_policies SET next_check=now()');
    await runRetention(db,cleanup);
    assert.equal(removed.length,0);
    // Only categorized chats generate warnings, including one crossing the limit during grace.
    assert.equal((await retentionWarnings(db,1)).count,2);
    assert.equal((await retentionWarnings(db,2)).count,0);
    assert.equal((await personalView(db,1,false,0)).canManage,true);
    assert.equal((await personalView(db,2,false,0)).canManage,false);
    assert.equal((await personalView(db,1,false,0)).chats.some(c=>c.id==='other'),false);
    assert.deepEqual((await personalView(db,1,true,0)).chats.map(c=>c.id),['legacy']);

    // Fresh message, new category assignment, and pin between preview and sweep.
    await assert.rejects(protectChat(db,1,7,'other'),RetentionError);
    await protectChat(db,1,7,'current');
    await protectChat(db,1,7,'current');
    await pool.query(`
      INSERT INTO messages(id,thread_id,role,content) VALUES ('fresh','manual_only','user','new');
      INSERT INTO thread_categories(thread_id,category_id) VALUES ('changed',1);
      UPDATE organization_memberships SET status='disabled' WHERE user_id=2;
      UPDATE users SET active_organization_id=8 WHERE id=1`);
    await due();
    await Promise.all([runRetention(db,cleanup),runRetention(db,cleanup)]);
    assert.deepEqual(removed,['categorized']);
    assert.equal((await view()).audit[0].deleted,1);
    await pool.query("UPDATE organization_memberships SET status='active' WHERE user_id=2");
    await due();
    await runRetention(db,cleanup);
    assert.deepEqual(removed,['categorized']);
    await pool.query('UPDATE users SET active_organization_id=7 WHERE id=1');
    assert.deepEqual(await list(),['old']);
    for (const stale of ['manual_only','changed','current']) await assert.rejects(manual(['old',stale]),RetentionError);
    assert.deepEqual(await list(),['old']);
    assert.deepEqual(await manual(['old']),{deleted:1});
    assert.equal((await view()).audit[0].event,'Manual cleanup');
    assert.equal((await setup({uncategorizedDays:20})).grace,false);
    const shortened=await setup({uncategorizedDays:20,categorizedDays:100,notify:false});
    assert.equal(shortened.grace,true);
    assert.equal((await retentionWarnings(db,1)).count,0);
    await runRetention(db,cleanup);
    assert.equal(removed.length,2);
    await due();
    await runRetention(db,cleanup);
    assert.deepEqual(removed,['categorized','old','recent']);
    assert.deepEqual(await list(),['young']);
    assert.equal((await setup({categorizedDays:200})).grace,false);
    await setup({enabled:false});
    await pool.query("INSERT INTO threads(id,title,user_id,organization_id,created_at,updated_at) VALUES('off','off',1,7,now()-interval '45 days',now()-interval '45 days')");
    await runRetention(db,cleanup);
    assert.equal(removed.length,3);
    assert.deepEqual(await manual(['young','off']),{deleted:2});
    assert.equal(removed.length,5);
    await pool.query(`INSERT INTO threads(id,title,user_id,organization_id,is_pinned,created_at,updated_at)
      VALUES ('pinned-category','Pin',1,7,1,now()-interval '201 days',now()-interval '201 days');
      INSERT INTO thread_categories(thread_id,category_id) VALUES ('pinned-category',1)`);
    assert.equal((await setup({enabled:true,protectPinned:false})).grace,true);
    await due();
    await runRetention(db,async()=>{throw Error('fixture cleanup failed');});
    assert.equal((await view()).audit[0].event,'Cleanup failed');
    assert.equal((await pool.query("SELECT count(*)::int n FROM threads WHERE id IN ('legacy','foreign','mixed','shared','working','copy')")).rows[0].n,6);

    // Unassigned chats also require personal review, even with an enabled platform policy.
    await pool.query(`
      UPDATE users SET role='super_admin' WHERE id=1;
      INSERT INTO threads(id,title,user_id,created_at,updated_at)
        SELECT 'unassigned-'||n,'Unassigned',1,now()-interval '31 days',now()-interval '31 days'
        FROM generate_series(1,51) n;
    `);
    const platform={...first,scope:0};
    const preview=await reviewPolicy(db,1,{...platform,action:'preview'});
    assert.equal(preview.counts?.uncategorized,52);
    await reviewPolicy(db,1,{...platform,token:preview.token});
    assert.equal((await personalView(db,1,true,0)).hasMore,true);
    const platformDue=()=>pool.query("UPDATE chat_retention_policies SET next_check=now(),grace_until=NULL WHERE scope=0");
    await platformDue();
    const before=removed.length;
    await runRetention(db,cleanup);
    assert.equal(removed.length,before);
    const reviewed=(await personalView(db,1,true,0)).chats.map(c=>c.id);
    await assert.rejects(manual([...reviewed,'unassigned-51'],0),RetentionError);
    assert.deepEqual(await manual(reviewed,0),{deleted:50});
    assert.equal((await personalView(db,1,true,0)).chats.length,2);
    await platformDue();
    await runRetention(db,cleanup);
    assert.equal(removed.length-before,50);
    assert.equal(removed.includes('legacy'),true);
    assert.equal((await pool.query("SELECT id FROM threads WHERE id='foreign'")).rowCount,1);

    // Elapsed hours avoid daylight-saving shifts around the threshold.
    await setup({enabled:true,uncategorizedDays:30,categorizedDays:180,protectPinned:true});
    await pool.query(`
      INSERT INTO threads(id,title,user_id,organization_id,created_at,updated_at)
      SELECT id,id,1,7,now()-hours*interval '1 hour',now()-hours*interval '1 hour'
      FROM (VALUES ('u719',719),('u721',721),('c4319',4319),('c4320',4320),('c4321',4321)) AS x(id,hours);
      INSERT INTO thread_categories(thread_id,category_id) VALUES ('c4319',1),('c4320',1),('c4321',1);
    `);
    await due();
    await runRetention(db,cleanup);
    assert.deepEqual((await pool.query("SELECT id FROM threads WHERE id IN ('u719','u721','c4319','c4320','c4321') ORDER BY id")).rows.map(r=>r.id),['c4319','u719','u721']);
    await assert.rejects(manual(['u719']),RetentionError);
    await manual(['u721']);
  });

test('reject partial, fractional, invalid and out-of-range retention values',()=>{
  assert.ok(validPolicy(defaults));
  for (const n of [0,1.2,366,NaN,'30',null]) {
    assert.equal(validPolicy({...defaults,uncategorizedDays:n}),false);
    assert.equal(validPolicy({...defaults,categorizedDays:n}),false);
  }
  assert.equal(validPolicy({...defaults,enabled:'true'}),false);
  assert.equal(validPolicy({enabled:true}),false);
});
