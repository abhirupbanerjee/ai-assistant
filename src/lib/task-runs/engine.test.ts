import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { readFileSync } from 'node:fs';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import type { DB } from '../db/db-types';
import { migrateBrowserSessions } from '../db/browser-migration';
import { migrateTaskRuns, purgeTaskRuns } from '../db/task-run-migration';
import { settings } from '../browser/settings';
import { comparison, parseOutcome, publicUrl } from './definition';
import { enqueue, control, listRuns, hasRuns } from './store';
import { slots, firstInstant } from './calendar';
import { createSchedule, disableSchedule, dispatchDue } from './scheduler';
import { preferences, badge, overview } from './inbox';
import { operations, intervene } from './operations';
import { checkpoint, claim, renew, runOne, expire } from './engine';

const input = () => ({requestId:randomUUID(),threadId:'owned',term:'price',rate:4,
  urls:['https://example.test/first','https://example.test/second']});
const result = {status:'ok',title:'fixture',heading:'Test',excerpt:'price 27'} as const;

test('fixed read-only plan rejects unsafe URLs, duplicate pages and stale rates',()=>{
  assert.equal(settings({}).backgroundEnabled,false);
  for (const url of ['http://example.test','https://10.1.1.1','https://[::1]','https://user@a.test',
    'https://abc.internal','https://example.test?token=foo','https://a.test:8000','https://a.test/#secret']) {
    assert.throws(()=>publicUrl(url));
  }
  assert.throws(()=>comparison({...input(),urls:['https://a.test','https://a.test/']},4));
  assert.throws(()=>comparison(input(),5));
  assert.equal(comparison(input(),4).maxCents,24);
});

test('only correlated, bounded evidence is accepted',()=>{
  assert.deepEqual(parseOutcome({...result,nonce:'x',cookie:'secret'},'x'),result);
  assert.deepEqual(parseOutcome({...result,nonce:'bad'},'x'),{status:'failed'});
  assert.deepEqual(parseOutcome({...result,excerpt:'x'.repeat(401),nonce:'x'},'x'),{status:'failed'});
});

test('calendar preserves wall time across gaps, folds and non-hour offsets',()=>{
  const zone='America/New_York';
  assert.throws(()=>firstInstant('2026-03-08T02:30',zone));
  assert.throws(()=>firstInstant('2026-02-30T14:00',zone));
  assert.throws(()=>firstInstant('2026-04-01T10:00','invalid/zone'));
  const spring=slots('2026-03-07T02:30',zone,'daily',Date.parse('2026-03-08T12:00Z'));
  assert.equal(spring.due,Date.parse('2026-03-07T07:30Z'));
  assert.equal(spring.next,Date.parse('2026-03-09T06:30Z'));
  const fall=slots('2026-10-25T01:30',zone,'weekly',Date.parse('2026-11-01T06:10Z'));
  assert.equal(fall.due,Date.parse('2026-11-01T05:30Z'));
  assert.equal(fall.next,Date.parse('2026-11-08T06:30Z'));
  assert.equal(firstInstant('2027-02-01T10:00','Asia/Kathmandu'),Date.parse('2027-02-01T04:15Z'));
});

// Opt in only with a private PostgreSQL Unix socket. Never use DATABASE_URL.
// The fixture creates a separate schema and limits search_path to that schema.
const socket = process.env.TASK_TEST_SOCKET;
test('durable claims, approval replay, lease loss, budgets, policy and private results',
  {skip:!socket && 'Set TASK_TEST_SOCKET to a disposable PostgreSQL socket directory'},async t=>{
    assert.ok(socket && socket.startsWith('/'));
    const schema='runs_'+randomUUID().replaceAll('-','');
    const pool=new Pool({host:socket,port:5432,database:'postgres',user:'pilot',options:'-c search_path='+schema});
    const db=new Kysely<DB>({dialect:new PostgresDialect({pool})});
    await pool.query('CREATE SCHEMA '+schema);
    t.after(async()=>{try {await pool.query('DROP SCHEMA '+schema+' CASCADE');} finally {await db.destroy();}});
    await pool.query(readFileSync('src/lib/db/schema/postgres.sql','utf8'));
    await migrateTaskRuns(db);
    await migrateTaskRuns(db);
    await migrateBrowserSessions(db);
    await pool.query(`
      INSERT INTO organizations(id,name) VALUES(7,'fixture');
      INSERT INTO users(id,email,role,active_organization_id) VALUES(1,'a@test','user',7),(2,'b@test','user',7);
      INSERT INTO organization_memberships(organization_id,user_id) VALUES (7,1),(7,2);
      INSERT INTO threads(id,user_id,organization_id,title) VALUES('owned',1,7,'fixture');
      INSERT INTO tool_configs(id,tool_name,is_enabled,config_json,updated_by)
        VALUES('a','browser_task_start',1,'{}','test'),('b','browser_task_continue',1,'{}','test');
    `);
    await assert.rejects(enqueue(db,1,input()));
    const config={allowlist:'',cloudStartCents:4,backgroundEnabled:true,backgroundConcurrency:1};
    const set = (extra={})=>pool.query("UPDATE tool_configs SET config_json=$1 WHERE id='a'",[JSON.stringify({...config,...extra})]);
    await set({champBlockedHosts:'example.test'});
    await assert.rejects(enqueue(db,1,input()),/blocked by browser/);
    await set();
    assert.equal((await badge(db,1)).dev,false);
    assert.equal((await overview(db,1)).canSchedule,false);
    await set({devEnabled:true,schedulesEnabled:true});
    assert.equal((await badge(db,1)).dev,true);
    assert.equal((await overview(db,1)).canSchedule,true);
    await set();
    await pool.query("INSERT INTO task_plans(id,thread_id,user_id,title,tasks_json) VALUES('plan','owned','a@test','Fixture','[]')");
    await assert.rejects(enqueue(db,1,{...input(),planId:'missing'}));
    const req={...input(),planId:'plan'};
    const id=await enqueue(db,1,req);
    assert.equal(await enqueue(db,1,req),id);
    assert.equal((await pool.query('SELECT source_plan_id FROM task_runs WHERE id=$1',[id])).rows[0].source_plan_id,'plan');
    await pool.query("UPDATE task_plans SET status='failed' WHERE id='plan'");
    await assert.rejects(enqueue(db,2,req));
    await assert.rejects(listRuns(db,2,'owned'));
    assert.equal(await hasRuns(db,1,'owned'),true);
    assert.equal(await hasRuns(db,2,'owned'),false);
    const first=randomUUID(),other=randomUUID();
    const claims=await Promise.all([claim(db,first),claim(db,other)]);
    assert.equal(claims.filter(Boolean).length,1);
    const initial=claims.find(Boolean)!;
    assert.equal(await renew(db,initial),true);
    assert.equal(await checkpoint(db,initial,result),true);
    const lost=(await claim(db,first))!;
    assert.equal(lost.next_step,1);
    await pool.query("UPDATE task_runs SET lease_until=now()-interval '1 minute' WHERE id=$1",[id]);
    assert.equal(await renew(db,lost),false);
    const replacement=(await claim(db,other))!;
    assert.equal(replacement.next_step,1);
    assert.equal(await checkpoint(db,lost,result),false);
    assert.equal(await checkpoint(db,replacement,result),true);
    assert.equal(await checkpoint(db,replacement,result),false);
    const list=async()=> (await listRuns(db,1,'owned')).runs[0];
    const completed=await list();
    assert.equal(completed.state,'completed');
    assert.equal(completed.results.length,2);
    assert.equal(completed.cents,12);
    await assert.rejects(control(db,1,{...completed,threadId:'owned',action:'resume'}));
    await set({dailyBudgetCents:16});
    await assert.rejects(enqueue(db,1,input()),/budget/);
    await set({backgroundUserStarts:4});
    await assert.rejects(enqueue(db,1,input()),/budget/);
    await set();
    const next=await enqueue(db,1,input());
    const active=(await claim(db,first))!;
    await checkpoint(db,active,{status:'waiting',reason:'login'});
    const approval={threadId:'owned',id:next,action:'retry',generation:(await list()).generation};
    await assert.rejects(control(db,2,approval));
    await control(db,1,approval);
    await assert.rejects(control(db,1,approval));
    const resumed=(await claim(db,first))!;
    await control(db,1,{...approval,generation:resumed.generation,action:'pause'});
    assert.equal(await checkpoint(db,resumed,result),false);
    await control(db,1,{...approval,generation:(await list()).generation,action:'resume'});
    const running=(await claim(db,other))!;
    await set({backgroundEnabled:false});
    assert.deepEqual((await list()).urls,[]);
    await control(db,1,{...approval,generation:running.generation,action:'cancel'});
    await set();
    assert.equal(await checkpoint(db,running,result),false);
    assert.equal((await list()).state,'cancelled');
    await enqueue(db,1,input());
    await runOne(db,first,async()=>({status:'retry'}),new AbortController().signal);
    assert.equal((await list()).state,'recovering');
    await pool.query("UPDATE task_runs SET ready_at=now() WHERE state='recovering'");
    const revoked=(await claim(db,other))!;
    await pool.query("UPDATE organization_memberships SET status='disabled' WHERE user_id=1");
    assert.equal(await checkpoint(db,revoked,result),false);
    await assert.rejects(listRuns(db,1,'owned'));
    await pool.query("UPDATE organization_memberships SET status='active' WHERE user_id=1");
    assert.equal((await list()).state,'paused');
    await pool.query("UPDATE task_runs SET deadline=now()-interval '1 second' WHERE state='paused'");
    assert.equal((await list()).state,'failed'); // even with no worker to sweep
    await expire(db);
    assert.equal((await list()).state,'failed');
    assert.doesNotMatch(JSON.stringify((await pool.query('SELECT * FROM task_run_events')).rows),/price|example.test|fixture/);
    for (const reason of ['threat','feed'] as const) {
      await enqueue(db,1,input());
      await runOne(db,first,async(_url,_term,_signal,_discover,_fragments,reader,feed)=>{
        assert.equal(reader,undefined);
        assert.equal(feed,true);
        return {status:'failed',reason};
      },new AbortController().signal);
      assert.equal((await list()).reason,reason);
    }
    const bin = process.env.TASK_WORKER_BIN;
    if (bin) await t.test('replacement process resumes the interrupted page without repeating verified work',async()=>{
      const token=randomUUID();
      const hits:string[]=[];
      const server=createServer(async(req,res)=>{
        if (req.url!=='/comparison-read' || req.headers.authorization!=='Bearer '+token) {
          res.writeHead(403).end();
          return;
        }
        let data='';
        for await (const part of req) data+=part;
        const {url,nonce,threatFeed}=JSON.parse(data);
        assert.equal(threatFeed,true);
        hits.push(url);
        if (hits.length!==2) res.end(JSON.stringify({...result,nonce}));
      });
      server.listen(0,'127.0.0.1');
      await once(server,'listening');
      const addr=server.address();
      assert.ok(addr && typeof addr==='object');
      const connection = new URL('postgresql://pilot@localhost:5432/postgres');
      connection.searchParams.set('host',socket);
      connection.searchParams.set('options','-c search_path='+schema);
      const start=()=>spawn(process.execPath,[bin],{stdio:'inherit',env:{
        NODE_ENV:'test',DATABASE_URL:connection.href,BROWSER_WORKER_SHARED_SECRET:token,
        BROWSER_WORKER_URL:'http://127.0.0.1:'+addr.port
      }});
      const task=input();
      await set({schedulesEnabled:true});
      const schedule=await createSchedule(db,1,{...task,start:'2090-01-01T10:00',zone:'UTC',cadence:'once',catchUp:true});
      // Advance the fixture's one-time slot to the current minute before startup.
      await pool.query("UPDATE task_schedules SET next_at=date_trunc('minute',now()),local_start=to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI') WHERE id=$1",[schedule]);
      let proc=start();
      const until=async(check:()=>Promise<boolean>)=>{
        for (let i=0;i<120;i++) {
          if (await check()) return;
          await sleep(100);
        }
        assert.fail('Worker did not reach expected checkpoint');
      };
      try {
        await until(async()=>hits.length===2);
        const interrupted=await list();
        assert.equal(interrupted.done,1);
        assert.equal(interrupted.scheduleId,schedule);
        const runId=interrupted.id;
        const exited=once(proc,'exit');
        proc.kill('SIGKILL');
        await exited;
        await pool.query("UPDATE task_runs SET lease_until=now()-interval '1 second' WHERE id=$1",[runId]);
        proc=start();
        await until(async()=>(await list()).state==='completed');
        assert.deepEqual(hits,[...task.urls,task.urls[1]]);
        const history=await overview(db,1);
        assert.equal(history.runs.filter(r=>r.schedule_id===schedule).length,1);
        assert.equal(history.alerts.filter(a=>a.run_id===runId).length,1);
        assert.equal((await list()).results.length,2);
      } finally {
        server.close();
        server.closeAllConnections();
        if (proc.exitCode===null && proc.signalCode===null) {
          const exited=once(proc,'exit');
          proc.kill('SIGTERM');
          await exited;
        }
      }
    });
    await set();
    const planned={...input(),start:'2090-03-02T09:00',zone:'UTC',cadence:'daily',catchUp:true};
    const day=86400000;
    const start=firstInstant(planned.start,planned.zone);
    const tick=(n:number)=>dispatchDue(db,start+n*day);
    await t.test('deduplicates catch-up, blocks overlap and redelivers only changed results when muted',async()=>{
      await assert.rejects(createSchedule(db,1,planned));
      await set({schedulesEnabled:true});
      const id=await createSchedule(db,1,planned);
      assert.equal(await createSchedule(db,1,planned),id);
      assert.equal(await tick(-1),false);
      const race=await Promise.all([tick(5),tick(5)]);
      assert.equal(race.filter(Boolean).length,1);
      assert.equal(await tick(4),false);
      assert.equal(await tick(6),true);
      const runs=await pool.query('SELECT * FROM task_runs WHERE schedule_id=$1',[id]);
      assert.equal(runs.rowCount,1);
      assert.equal(runs.rows[0].occurrence.getTime(),start+5*day);
      assert.equal((await overview(db,2)).schedules.length,0);
      assert.equal((await listRuns(db,1,'owned',runs.rows[0].id)).runs.length,1);
      assert.equal((await badge(db,2)).unread,0);
      const finish=async(excerpt:string)=>{
        for (let n=0;n<2;n++) assert.equal(await checkpoint(db,(await claim(db,first))!,{...result,excerpt}),true);
      };
      await finish('price 12');
      const saved=await overview(db,1);
      assert.ok(saved.schedules[0].last_success);
      assert.equal(new Date(saved.schedules[0].next_at!).getTime(),start+7*day);
      assert.equal(saved.alerts[0].kind,'completed');
      const before=(await badge(db,1)).unread;
      const read={action:'read',id:saved.alerts[0].id};
      await preferences(db,2,read);
      assert.equal((await badge(db,1)).unread,before);
      await preferences(db,1,read);
      await preferences(db,1,{action:'mute',muted:true});
      await tick(7);
      await finish('price 12');
      assert.equal((await badge(db,1)).unread,before-1);
      await tick(8);
      await finish('price 13');
      assert.equal((await overview(db,1)).alerts[0].kind,'changed');
      assert.equal((await badge(db,1)).unread,before);
      const stop={id,threadId:'owned',generation:(await overview(db,1)).schedules[0].generation};
      await assert.rejects(disableSchedule(db,2,stop));
      await disableSchedule(db,1,stop);
      assert.equal(await tick(9),false);
    });
    await t.test('one-time missed window, schedule revocation and scoped administrative intervention',async()=>{
      const once={...planned,cadence:'once',catchUp:false,requestId:randomUUID()};
      await createSchedule(db,1,once);
      await tick(1);
      assert.equal((await overview(db,1)).alerts[0].kind,'missed');
      await createSchedule(db,1,{...once,requestId:randomUUID()});
      await set({schedulesEnabled:false});
      await tick(0);
      assert.equal((await overview(db,1)).alerts[0].kind,'schedule_blocked');
      await set({schedulesEnabled:true});
      const scheduleId=await createSchedule(db,1,{...planned,requestId:randomUUID()});
      await tick(0);
      const leased=(await claim(db,first))!;
      assert.equal(leased.schedule_id,scheduleId);
      assert.equal(await operations(db,2),null);
      await pool.query("INSERT INTO organizations(id,name) VALUES(8,'other'); INSERT INTO organization_memberships(organization_id,user_id) VALUES(8,2); UPDATE users SET role='admin',active_organization_id=8 WHERE id=2");
      assert.equal((await operations(db,2))!.items.length,0);
      await assert.rejects(intervene(db,2,'cancelRun',leased.id,leased.generation));
      await pool.query("UPDATE users SET active_organization_id=7 WHERE id=2");
      const admin=(await operations(db,2))!;
      assert.equal(admin.items.length,2);
      await intervene(db,2,'cancelRun',leased.id,leased.generation);
      assert.equal(await checkpoint(db,leased,result),false);
      await intervene(db,2,'stopSchedule',scheduleId,admin.items.find(s=>s.scheduled)!.generation);
      assert.equal(await tick(1),false);
      const audit=(await operations(db,2))!.audit;
      assert.equal(audit.filter(a=>a.outcome==='allowed').length,2);
      assert.ok(audit.some(a=>a.outcome==='schedule_blocked'));
      assert.doesNotMatch(JSON.stringify(await operations(db,2)),/price|example.test|fixture/);
    });
    await pool.query("UPDATE task_run_results SET observed_at=now()-interval '25 hours'");
    await purgeTaskRuns(db,30);
    assert.equal((await pool.query('SELECT * FROM task_run_results')).rowCount,0);
  });
