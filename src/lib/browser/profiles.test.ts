import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import type { DB } from '../db/db-types';
import { migrateBrowserSessions,purgeBrowserHistory } from '../db/browser-migration';
import { migrateTaskRuns } from '../db/task-run-migration';
import { createSchedule } from '../task-runs/scheduler';
import { settings } from './settings';
import { adminProfiles,clearProfile,editBrowserPolicy,liveProfile,openProfile,profileList,pruneProfiles,remember } from './profiles';

test('profile storage is opt-in with explicit hosts and a bounded lifetime',()=>{
  const defaults=settings({});
  assert.equal(defaults.profilesEnabled,false);
  assert.equal(defaults.profileHours,24);
  assert.equal(defaults.profileHosts,'');
  for (const patch of [{profileHosts:'*.example.test'},{profileHours:0},{profileHours:169},{profilesEnabled:'true'}])
    assert.throws(()=>settings({...defaults,...patch},true));
});

const socket=process.env.TASK_TEST_SOCKET;
test('consent, scope, revocation and expiry on a disposable PostgreSQL cluster',
  {skip:!socket && 'Set TASK_TEST_SOCKET for a disposable database'},async t=>{
    assert.ok(socket && socket.startsWith('/'));
    const schema='profiles_'+randomUUID().replaceAll('-','');
    const pool=new Pool({host:socket,port:5432,database:'postgres',user:'pilot',options:'-c search_path='+schema});
    const db=new Kysely<DB>({dialect:new PostgresDialect({pool})});
    await pool.query('CREATE SCHEMA '+schema);
    t.after(async()=>{try {await pool.query('DROP SCHEMA '+schema+' CASCADE');} finally {await db.destroy();}});
    await pool.query(readFileSync('src/lib/db/schema/postgres.sql','utf8'));
    await migrateTaskRuns(db);
    await migrateBrowserSessions(db);
    await migrateBrowserSessions(db);
    await pool.query(`
      INSERT INTO organizations(id,name) VALUES(7,'test'),(8,'other');
      INSERT INTO users(id,email,role,active_organization_id) VALUES(1,'one@test','user',7),
        (2,'two@test','user',7),(3,'three@test','admin',8);
      INSERT INTO organization_memberships(organization_id,user_id) VALUES(7,1),(7,2),(8,3),(8,1),(7,3);
      INSERT INTO threads(id,user_id,organization_id,title) VALUES('owned',1,7,'Test'),('other',2,7,'Test'),('next',1,8,'Test');
      INSERT INTO tool_configs(id,tool_name,is_enabled,config_json,updated_by)
        VALUES('a','browser_task_start',1,'{}','test'),('b','browser_task_continue',1,'{}','test');
    `);
    const site='https://account.example.test';
    const config={allowlist:'*.example.test',profileHosts:'account.example.test',profilesEnabled:true,
      backgroundEnabled:true,schedulesEnabled:true};
    const configure=(extra={})=>pool.query("UPDATE tool_configs SET config_json=$1 WHERE id='a'",[JSON.stringify({...config,...extra})]);
    const start={action:'start',origin:site,consent:true,hours:24,threadId:'owned'};
    const sealed='A'.repeat(128);
    const stopped:string[]=[];
    const opened:(string|null)[]=[];
    const worker={
      async ready(){return true;},
      async open(_id:string,_ttl:number,_binding:unknown,encrypted:string|null) {
        opened.push(encrypted);
        return {workerSessionId:randomUUID()};
      },
      async remember() { return {encrypted:sealed}; },
      async terminate(id:string) { stopped.push(id); },
    };
    const create=()=>openProfile(db,1,start,worker);
    await assert.rejects(create());
    await configure();
    for (const patch of [{consent:false},{hours:72},{origin:site+'/logout'},{origin:'https://other.example.test'},{threadId:'other'}])
      await assert.rejects(openProfile(db,1,{...start,...patch},worker));
    await assert.rejects(openProfile(db,1,start,{...worker,ready:async()=>false}));
    assert.equal((await pool.query('SELECT * FROM browser_daily_usage')).rowCount,0);
    const publicId=randomUUID();
    await pool.query(`INSERT INTO browser_sessions(id,user_id,organization_id,thread_id,provider,state,allowlist_json,expires_at)
      VALUES($1,1,7,'owned','cloud','observing',$2,now()+interval '10 minutes')`,
      [publicId,JSON.stringify({blockedHosts:[],threatFeed:true})]);
    await editBrowserPolicy(db,async()=>{},worker);
    assert.equal(stopped.length,0);
    await editBrowserPolicy(db,tx=>tx.updateTable('tool_configs')
      .set({config_json:JSON.stringify({...config,champBlockedHosts:'blocked.test'})}).where('id','=','a').execute(),worker);
    assert.deepEqual(stopped.splice(0),[publicId]);
    assert.equal((await pool.query('SELECT state FROM browser_sessions WHERE id=$1',[publicId])).rows[0].state,'terminated');
    await configure();
    const first=await create();
    const p=await liveProfile(db,1,7,first.sessionId);
    const restore={...start,action:'open',id:p.id};
    const save={sessionId:first.sessionId,consent:true,origin:site,until:new Date(p.expires_at).getTime(),epoch:1};
    await assert.rejects(openProfile(db,1,restore,worker));
    await assert.rejects(remember(db,1,{...save,consent:false},worker));
    await assert.rejects(remember(db,2,save,worker));
    await remember(db,1,save,worker);
    await assert.rejects(remember(db,1,save,worker));
    assert.equal((await profileList(db,1,'owned')).profiles[0].saved,true);
    assert.equal((await profileList(db,2,'other')).profiles.length,0);
    await assert.rejects(openProfile(db,2,{...restore,threadId:'other'},worker));
    await assert.rejects(clearProfile(db,2,p.id,false,worker));
    await pool.query('UPDATE users SET active_organization_id=8 WHERE id=1');
    await assert.rejects(openProfile(db,1,{...restore,threadId:'next'},worker));
    await assert.rejects(liveProfile(db,1,7,first.sessionId));
    await pool.query('UPDATE users SET active_organization_id=7 WHERE id=1');
    await configure({profilesEnabled:false});
    await assert.rejects(liveProfile(db,1,7,first.sessionId));
    await configure();
    const second=await openProfile(db,1,restore,worker);
    assert.deepEqual(opened,[null,sealed]);
    assert.equal((await adminProfiles(db,3)).length,0);
    await assert.rejects(clearProfile(db,3,p.id,true,worker));
    await pool.query('UPDATE users SET active_organization_id=7 WHERE id=3');
    const admin=await adminProfiles(db,3);
    assert.equal(admin.length,1);
    assert.ok(!JSON.stringify([admin,await profileList(db,1,'owned')]).includes(sealed));
    await clearProfile(db,3,p.id,true,worker);
    assert.deepEqual(stopped.sort(),[first.sessionId,second.sessionId].sort());
    await assert.rejects(openProfile(db,1,restore,worker));
    await assert.rejects(liveProfile(db,1,7,second.sessionId));
    await assert.rejects(createSchedule(db,1,{...restore,profileId:p.id,urls:[site,site+'/a'],term:'',rate:0,
      requestId:randomUUID(),start:'2090-01-01T10:00',zone:'UTC',catchUp:true,cadence:'daily'}),/cannot use saved/);
    const pending=await create();
    const next=await liveProfile(db,1,7,pending.sessionId);
    // Clear while the worker is preparing its response. A late save cannot resurrect it.
    await assert.rejects(remember(db,1,{...save,sessionId:pending.sessionId,until:new Date(next.expires_at).getTime()},
      {...worker,async remember(){await clearProfile(db,1,next.id,false,worker);return {encrypted:sealed};}}));
    assert.equal((await profileList(db,1,'owned')).profiles.length,0);
    const expired=await create();
    await pool.query("UPDATE browser_profiles SET expires_at=now()-interval '1 second'");
    await assert.rejects(liveProfile(db,1,7,expired.sessionId));
    await purgeBrowserHistory(db,30);
    assert.equal((await pool.query('SELECT * FROM browser_profiles')).rowCount,0);
    const remaining=await create();
    const ids=await db.transaction().execute(tx=>pruneProfiles(tx,settings({...config,profileHosts:''}),true));
    assert.deepEqual(ids,[remaining.sessionId]);
    const linked=await create();
    await editBrowserPolicy(db,tx=>tx.updateTable('tool_configs').set({is_enabled:0})
      .where('tool_name','=','browser_task_continue').execute(),worker);
    assert.ok(stopped.includes(linked.sessionId));
    await configure();
    await assert.rejects(liveProfile(db,1,7,linked.sessionId));
    assert.ok(!JSON.stringify((await pool.query('SELECT * FROM browser_audit')).rows).includes(sealed));
  });
