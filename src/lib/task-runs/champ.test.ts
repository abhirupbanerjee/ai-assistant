import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import type { DB } from '../db/db-types';
import { migrateBrowserSessions } from '../db/browser-migration';
import { migrateTaskRuns } from '../db/task-run-migration';
import { HOSTED_CONNECTORS_SCHEMA } from '../db/hosted-connectors-migration';
import { draft } from '../../app/champ/draft';
import { slots } from './calendar';
import { dispatchDue, dispatchEvent } from './scheduler';
import { checkpoint, claim } from './engine';
import { control } from './store';
import { badge } from './inbox';
import { dispatchAudio, narrate } from './champ-audio';
import { quietUntil } from './champ-report';
import { download } from './champ-files';
import { chatRequest, getReport, myDay, prepare, responsibility } from './champ';

const input={context:'1/7',action:'save',requestId:randomUUID(),threadId:'owned',objective:'Daily announcements',term:'price',
  urls:['https://example.test/first'],mode:'research',pages:2,depth:1,ask:false,rate:4,ceiling:24,quietStart:'',quietEnd:'',
  start:'2090-01-02T07:00',zone:'America/Nassau',cadence:'daily',flex:15,output:'podcast'};
const ok={status:'ok',title:'News',heading:'June',excerpt:'price 42'} as const;

test('a chat draft suggests a weekday briefing and never adds account permissions',()=>{
  const d=draft('Every weekday at 7 a.m. America/Nassau read https://example.test/news and prepare a podcast','UTC');
  assert.equal(d.cadence,'weekdays');
  assert.equal(d.output,'podcast');
  for(const output of ['mermaid','infographic']) {
    assert.equal(draft('Check https://example.test/podcast and make a '+output,'UTC').output,output);
    assert.equal(prepare({...input,output},Date.now()).plan.champ?.output,output);
  }
  assert.throws(()=>prepare({...input,output:'constructor'},Date.now()));
  assert.equal(d.urls,'https://example.test/news');
  assert.equal(d.zone,'America/Nassau');
  assert.ok(d.start.endsWith('T07:00'));
  const {due,next}=slots('2026-12-11T07:00','UTC','weekdays',Date.parse('2026-12-13T15:00Z'));
  assert.equal(due,Date.parse('2026-12-11T07:00Z'));
  assert.equal(next,Date.parse('2026-12-14T07:00Z'));
  const quiet={zone:'America/Nassau',quietStart:'22:00',quietEnd:'06:00'};
  assert.equal(quietUntil(quiet,Date.parse('2026-12-14T04:30Z')),Date.parse('2026-12-14T11:00Z'));
  for (const patch of [{ceiling:23},{pages:11},{depth:3},{flex:121},{cookies:[]},{quietStart:'23:00'},
    {urls:['https://localhost/']},{cadence:'event'},{mode:'publish'}]) assert.throws(()=>prepare({...input,...patch},Date.now()));
});

// Hold one worker inside the candidate scan until another has committed.
// A view in this test's private schema supplies the barrier without production hooks.
async function staleDispatch(db:Kysely<DB>, pool:Pool, schema:string) {
  const gate=await pool.connect();
  const {rows:[{pid}]}=await gate.query<{pid:number}>('SELECT pg_backend_pid() AS pid');
  const worker=new Kysely<DB>({dialect:new PostgresDialect({pool:new Pool({
    host:socket,port:5432,database:'postgres',user:'pilot',options:'-c search_path='+schema,
    application_name:'paused_'+pid,
  })})});
  try {
    await gate.query(`ALTER TABLE knowledge_runs RENAME TO sync_input;
      CREATE VIEW knowledge_runs AS SELECT * FROM sync_input
        WHERE CASE WHEN current_setting('application_name')='paused_${pid}'
          THEN pg_advisory_xact_lock(84427,${pid}) IS NOT NULL ELSE true END`);
    await gate.query('SELECT pg_advisory_lock(84427,$1)',[pid]);
    const pending=dispatchEvent(worker);
    try {
      const deadline=Date.now()+15000;
      while (!(await gate.query(`SELECT 1 FROM pg_locks WHERE locktype='advisory'
        AND classid=84427 AND objid=$1 AND NOT granted`,[pid])).rowCount) {
        assert.ok(Date.now()<deadline,'Worker did not reach the candidate scan');
        await delay(10);
      }
      assert.equal(await dispatchEvent(db),true);
    } finally {
      await gate.query('SELECT pg_advisory_unlock(84427,$1)',[pid]);
      assert.equal(await pending,false);
    }
    await gate.query('DROP VIEW knowledge_runs; ALTER TABLE sync_input RENAME TO knowledge_runs');
  } finally {
    gate.release();
    await worker.destroy();
  }
}

const socket=process.env.TASK_TEST_SOCKET;
test('Champ admission, recovery, reports, connector consent and deletion',
  {skip:!socket && 'Set TASK_TEST_SOCKET to a disposable PostgreSQL socket directory'},async t=>{
    assert.ok(socket?.startsWith('/'));
    const schema='champ_'+randomUUID().replaceAll('-','');
    const pool=new Pool({host:socket,port:5432,database:'postgres',user:'pilot',options:'-c search_path='+schema});
    const db=new Kysely<DB>({dialect:new PostgresDialect({pool})});
    await pool.query('CREATE SCHEMA '+schema);
    t.after(async()=>{try {await pool.query('DROP SCHEMA '+schema+' CASCADE');} finally {await db.destroy();}});
    await pool.query(readFileSync('src/lib/db/schema/postgres.sql','utf8'));
    await migrateTaskRuns(db);
    await migrateTaskRuns(db);
    await migrateBrowserSessions(db);
    await pool.query(HOSTED_CONNECTORS_SCHEMA);
    await pool.query(`INSERT INTO organizations(id,name) VALUES(7,'fixture'),(8,'other');
      INSERT INTO users(id,email,role,active_organization_id) VALUES(1,'a@test','user',7),(2,'b@test','user',7);
      INSERT INTO organization_memberships(organization_id,user_id) VALUES (7,1),(7,2);
      INSERT INTO threads(id,user_id,organization_id,title) VALUES('owned',1,7,'fixture'),('personal',1,NULL,'personal');
      INSERT INTO messages(id,thread_id,role,content) VALUES ('one','owned','user','check weather');
      INSERT INTO tool_configs(id,tool_name,is_enabled,config_json,updated_by)
        VALUES('a','browser_task_start',1,'{}','test'),('b','browser_task_continue',1,'{}','test');`);
    const set=(champEnabled:boolean)=>pool.query("UPDATE tool_configs SET config_json=$1 WHERE id='a'",[JSON.stringify({
      allowlist:'example.test',cloudStartCents:4,backgroundEnabled:true,comparisonsEnabled:false,schedulesEnabled:true,champEnabled})]);
    await set(false);
    await assert.rejects(responsibility(db,1,input));
    await set(true);
    assert.equal((await chatRequest(db,1,'owned')).content,'check weather');
    await assert.rejects(chatRequest(db,2,'owned'));
    await responsibility(db,1,{...input,action:'preview',threadId:'personal'});
    await assert.rejects(responsibility(db,1,{...input,context:'1/8',action:'preview',threadId:'personal'}));
    const preview=await responsibility(db,1,{...input,action:'preview'});
    assert.ok('next' in preview && preview.next);
    assert.equal((await myDay(db,1)).responsibilities.length,0);
    const saved=await responsibility(db,1,input);
    assert.ok('id' in saved);
    assert.deepEqual(await responsibility(db,1,input),saved);
    const current=async()=>(await myDay(db,1)).responsibilities[0];
    const edit={...input,...saved,generation:0,objective:'Revised brief'};
    await responsibility(db,1,edit);
    await assert.rejects(responsibility(db,1,edit));
    assert.equal((await myDay(db,1)).responsibilities.length,1);
    assert.equal((await myDay(db,2)).responsibilities.length,0);
    async function run(missing:boolean) {
      const time=new Date((await current()).next_at!).getTime();
      assert.equal(await dispatchDue(db,time),true);
      const first=await claim(db,randomUUID());
      assert.ok(first);
      assert.equal(await checkpoint(db,first,{...ok,links:['https://other.test/b','https://example.test/first',
        'https://example.test/?token=x','https://example.test/second','https://example.test/third']}),true);
      assert.equal(await claim(db,randomUUID()),undefined);
      await pool.query("UPDATE task_runs SET ready_at=now() WHERE state='queued'");
      const second=await claim(db,randomUUID());
      assert.ok(second);
      assert.deepEqual(second.champ_pages,[{url:'https://example.test/second',depth:1}]);
      await checkpoint(db,second,missing?{status:'failed'}:ok);
      return getReport(db,1,first.id);
    }
    const first=await run(false);
    assert.equal(first.change,'baseline');
    assert.equal(new Date((await current()).next_at!).getUTCMinutes(),15);
    // Simulate replay of an already admitted slot. It must not jam the queue.
    await pool.query('UPDATE task_schedules SET next_at=$1 WHERE id=$2',[preview.next,saved.id]);
    await dispatchDue(db,preview.next.getTime());
    assert.equal((await myDay(db,1)).activity.length,1);
    assert.equal((await badge(db,1)).unread,1);
    await assert.rejects(getReport(db,2,first.id,true));
    const graph=await download({...first,brief:{...first.brief,objective:'Bad"]\nclick A "https://example.test" %%{init}%%'}},'mermaid');
    assert.match(graph.headers.get('Content-Disposition')!,/\.mmd/);
    const source=await graph.text();
    assert.match(source,/flowchart LR/);
    assert.doesNotMatch(source,/\nclick|%%|https:/);
    assert.match(source,/page2/);
    const image=await download(first,'infographic');
    assert.equal(image.headers.get('Content-Type'),'image/png');
    assert.equal(image.headers.get('Cache-Control'),'private, no-store');
    assert.equal(Buffer.from(await image.arrayBuffer()).toString('hex',0,8),'89504e470d0a1a0a');
    for (const format of ['pdf','slides','xlsx']) {
      const response=await download(first,format);
      const bytes=Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.toString('ascii',0,2),format==='pdf'?'%P':'PK');
      if (format==='pdf') assert.equal(bytes.toString('latin1').match(/\/Type \/Page\b/g)?.length,2);
    }
    await dispatchAudio(db,async()=>{throw Error('no speech');});
    assert.equal((await getReport(db,1,first.id)).audioState,'failed');
    const second=await run(false);
    assert.equal(second.change,'unchanged');
    assert.equal(second.sources[0].evidence.comparison,'unchanged');
    assert.equal((await badge(db,1)).unread,1);
    if (process.env.ESPEAK_DATA_PATH) {
      assert.ok((await narrate('test')).length>44);
      await dispatchAudio(db);
      assert.equal((await getReport(db,1,second.id,true)).audio?.toString('ascii',0,4),'RIFF');
    }
    assert.equal((await run(true)).coverage,'partial');
    assert.equal((await run(true)).sources[1].evidence.status,'missing');
    assert.equal((await badge(db,1)).unread,2);
    assert.equal((await run(false)).change,'unchanged');
    assert.equal((await badge(db,1)).unread,3);
    await pool.query("UPDATE task_alerts SET available_at=now()+interval '1 hour'");
    assert.equal((await badge(db,1)).unread,0);
    await pool.query('UPDATE organization_memberships SET organization_id=8 WHERE user_id=1');
    assert.equal((await myDay(db,1)).activity.length,0);
    await assert.rejects(getReport(db,1,first.id));
    await pool.query('UPDATE organization_memberships SET organization_id=7 WHERE user_id=1');
    await dispatchDue(db,new Date((await current()).next_at!).getTime());
    const leased=await claim(db,randomUUID());
    assert.ok(leased);
    await responsibility(db,1,{...edit,action:'suspend',generation:(await current()).generation});
    assert.equal(await checkpoint(db,leased,ok),false);
    assert.equal((await current()).next_at,null);
    // Resuming with a new brief retains earlier reports unless the owner opts to forget.
    await responsibility(db,1,{...edit,generation:(await current()).generation,ask:true,mode:'health',cadence:'once',start:'2091-01-02T07:00'});
    assert.equal((await getReport(db,1,first.id)).coverage,'complete');
    await dispatchDue(db,new Date((await current()).next_at!).getTime());
    const approval=await claim(db,randomUUID());
    assert.ok(approval);
    await checkpoint(db,approval,{status:'waiting',reason:'login'});
    const retry={action:'retry',id:approval.id,threadId:'owned',generation:approval.generation+1};
    await assert.rejects(control(db,2,retry));
    await control(db,1,retry);
    await assert.rejects(control(db,1,retry));
    const approved=await claim(db,randomUUID());
    assert.ok(approved);
    assert.equal(approved.definition.champ?.depth,0);
    await checkpoint(db,approved,ok);
    assert.equal((await getReport(db,1,approved.id)).coverage,'complete');
    await pool.query(`INSERT INTO mcp_connections(id,owner_id,organization_id,resource,issuer,status)
      VALUES('c',1,7,'https://mcp.notion.com/mcp','https://mcp.notion.com','connected');
      INSERT INTO knowledge_bindings(id,connection_id,owner_id,organization_id,revision,contract) VALUES('b','c',1,7,1,'{}')`);
    await responsibility(db,1,{...edit,forget:true,generation:(await current()).generation,cadence:'event',binding:'b',bindingRevision:1,connectionGeneration:1});
    await assert.rejects(getReport(db,1,first.id));
    await pool.query(`INSERT INTO knowledge_runs(id,binding_id,owner_id,organization_id,submission_id,contract,status)
      VALUES('e','b',1,7,'s','{}','succeeded')`);
    const schedule=await current();
    const dispatchers=async()=>(
      await Promise.all(Array.from({length:8},()=>dispatchEvent(db)))
    ).filter(Boolean).length;
    const receipts=async()=>(await pool.query(
      'SELECT event_id FROM champ_events WHERE schedule_id=$1 ORDER BY event_id',[schedule.id]
    )).rows.map(row=>row.event_id);
    await staleDispatch(db,pool,schema);
    assert.deepEqual(await receipts(),['e']);
    assert.equal((await current()).generation,schedule.generation+1);
    const trigger=await claim(db,randomUUID());
    assert.ok(trigger);
    // A new sync must wait for the current run, then be consumed exactly once.
    await pool.query(`INSERT INTO knowledge_runs(id,binding_id,owner_id,organization_id,submission_id,contract,status)
      VALUES('e2','b',1,7,'s2','{}','succeeded')`);
    assert.equal(await dispatchers(),0);
    assert.deepEqual(await receipts(),['e']);
    await checkpoint(db,trigger,ok);
    assert.equal(await dispatchers(),1);
    const nextTrigger=await claim(db,randomUUID());
    assert.ok(nextTrigger);
    assert.notEqual(nextTrigger.id,trigger.id);
    await checkpoint(db,nextTrigger,ok);
    assert.equal(await dispatchers(),0);
    assert.deepEqual(await receipts(),['e','e2']);
    assert.equal((await current()).generation,schedule.generation+2);
    await pool.query("UPDATE mcp_connections SET status='disconnected'");
    await dispatchEvent(db);
    assert.equal((await current()).state,'blocked');
    await assert.rejects(getReport(db,1,trigger.id));
    await set(false);
    await responsibility(db,1,{...edit,action:'delete',generation:(await current()).generation});
    assert.equal((await myDay(db,1)).responsibilities.length,0);
    assert.equal((await myDay(db,1)).activity.length,0);
    assert.equal((await badge(db,1)).unread,0);
  });
