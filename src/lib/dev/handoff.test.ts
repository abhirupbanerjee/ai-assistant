import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Kysely,PostgresDialect} from 'kysely';
import {Pool} from 'pg';
import type {DB} from '../db/db-types';
import {migrateBrowserSessions} from '../db/browser-migration';
import {migrateTaskRuns} from '../db/task-run-migration';
import {migrateSiteHosting,migrateSiteReleaseCoordination,migrateSiteRevisionInventory,migrateSiteStorageCheckpoint} from '../db/site-hosting-migration';
import {saveSiteBuild,readSiteFile} from '../site-hosting/store';
import {transitionSite} from '../site-hosting/lifecycle-policy';
import {updateOn} from '../db/compat/site-projects';
import {responsibility,getReport} from '../task-runs/champ';
import {dispatchDue} from '../task-runs/scheduler';
import {claim,checkpoint,renew} from '../task-runs/engine';
import {handoff} from './handoff';
import {navigation,repair} from './navigation';

const url='https://news.sites.test/';
const html='<html><body><nav><a title="old" href="/missing.html">News</a></nav><main id="news">Hello</main></body></html>';
test('navigation repairs only a selected literal link and rechecks its destination',()=>{
  const source=html.replace('Hello','<a href="#none">Hello</a><a href="https://outside.test">Elsewhere</a>');
  const pages=['index.html','news.html'];
  const plan=navigation(source,pages,url);
  assert.deepEqual(plan.issues.map(i=>i.href),['/missing.html','#none']);
  assert.equal(plan.skipped,1);
  assert.equal(repair(source,pages,url,1,'#news').draft,source.replace('#none','#news'));
  assert.throws(()=>repair(source,pages,url,0,'//outside.test'));
  assert.throws(()=>navigation('<base href="/">',pages,url));
});

const socket=process.env.TASK_TEST_SOCKET;
test('Champ owner review, Dev private revision, release gates and fenced Champ verification',
  {skip:!socket && 'Requires an isolated PostgreSQL socket'},async t=>{
    assert.ok(socket?.startsWith('/'));
    const schema='handoff_'+randomUUID().replaceAll('-','');
    const pool=new Pool({host:socket,port:5432,user:'pilot',database:'postgres',options:'-c search_path='+schema});
    const db=new Kysely<DB>({dialect:new PostgresDialect({pool})});
    const env={...process.env},dir=await mkdtemp(join(tmpdir(),'handoff-'));
    await pool.query('CREATE SCHEMA '+schema);
    t.after(async()=>{
      try {await pool.query('DROP SCHEMA '+schema+' CASCADE');}
      finally {await db.destroy();await rm(dir,{recursive:true,force:true});process.env=env;}
    });
    Object.assign(process.env,{DATA_DIR:dir,SITE_HOSTING_ENABLED:'true',SITE_SIGNING_SECRET:'x'.repeat(40),
      NEXTAUTH_URL:'https://app.test',SITE_BASE_URL:'https://sites.test'});
    await pool.query(await readFile('src/lib/db/schema/postgres.sql','utf8'));
    await pool.query('CREATE TABLE IF NOT EXISTS agent(id text PRIMARY KEY,tool_allowlist jsonb)');
    for (const migrate of [migrateBrowserSessions,migrateTaskRuns,migrateTaskRuns,migrateSiteHosting,
      migrateSiteReleaseCoordination,migrateSiteStorageCheckpoint,migrateSiteRevisionInventory]) await migrate(db);
    const config={allowlist:'news.sites.test',backgroundEnabled:true,schedulesEnabled:true,cloudStartCents:4,
      champEnabled:true,devEnabled:true,devChangesEnabled:true,devWebsitesEnabled:true,handoffsEnabled:true};
    await pool.query(`INSERT INTO organizations(id,name) VALUES(7,'Team'),(8,'Other');
      INSERT INTO users(id,email,role,active_organization_id) VALUES(1,'a@test','user',7),(2,'b@test','user',7);
      INSERT INTO organization_memberships(organization_id,user_id) VALUES(7,1),(7,2),(8,1);
      INSERT INTO threads(id,user_id,organization_id,title) VALUES('owned',1,7,'test');
      INSERT INTO tool_configs(id,tool_name,is_enabled,config_json,updated_by)
        VALUES('a','browser_task_start',1,'{}','test'),('b','browser_task_continue',1,'{}','test'),('s','site_project',1,'{}','test')`);
    const set=(enabled:boolean)=>pool.query("UPDATE tool_configs SET config_json=$1 WHERE id='a'",
      [JSON.stringify({...config,handoffsEnabled:enabled})]);
    await set(true);
    const site=randomUUID();
    const live=await saveSiteBuild(site,{files:{'index.html':html,'news.html':html.replace('/missing.html','/')}});
    await pool.query(`INSERT INTO site_projects(id,owner_id,name,brief,subdomain,stage,draft_revision,live_revision)
      VALUES ($1,1,'News','brief','news','maintain',$2,$2)`,[site,live.revision]);
    const project=()=>db.selectFrom('site_projects').selectAll().where('id','=',site).executeTakeFirstOrThrow();
    const ok={status:'ok',title:'News',heading:'heading',excerpt:'unrelated evidence'} as const;
    const input={action:'save',context:'1/7',threadId:'owned',mode:'health',urls:[url],objective:'Weekly health',
      term:'',ask:false,rate:4,ceiling:12,zone:'UTC',cadence:'weekly',start:'2090-01-02T07:00',flex:0,
      quietStart:'',quietEnd:'',output:'report',requestId:randomUUID()};
    const saved=await responsibility(db,1,input);
    assert.ok('id' in saved);
    async function runReport() {
      const at=(await pool.query('SELECT next_at FROM task_schedules')).rows[0].next_at;
      assert.ok(await dispatchDue(db,new Date(at).getTime()));
      const first=await claim(db,randomUUID());
      assert.ok(first);
      assert.ok(await checkpoint(db,first,{...ok,missingFragments:1}));
      assert.equal((await getReport(db,1,first.id)).sources[0].evidence.missingFragments,1);
      return first.id;
    }
    let run=await runReport();
    const call=(action:string,extra:object={},actor=1)=>handoff(db,actor,{action,run,...extra});
    const assign=async()=>{
      const review=await call('status');
      assert.equal(review.remaining,8);
      assert.doesNotMatch(JSON.stringify(review),/unrelated evidence/);
      return {approved:true,pin:review.choices![0].pin};
    };
    await assert.rejects(call('status',{},2));
    await assert.rejects(call('assign',{approved:true,credentials:'x'}));
    await pool.query('UPDATE users SET active_organization_id=8 WHERE id=1');
    await assert.rejects(call('status'));
    await pool.query('UPDATE users SET active_organization_id=7 WHERE id=1');
    const stale=await assign();
    await pool.query('UPDATE site_projects SET version=version+1');
    await assert.rejects(call('assign',stale));
    const approval=await assign();
    const race=await Promise.allSettled([call('assign',approval),call('assign',approval)]);
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
    const change={issue:0,destination:'/news.html'};
    async function draft() {
      assert.equal((await call('inspect')).inspection?.issues.length,1);
      const proposal=(await call('preview',change)).proposal!;
      assert.equal(proposal.snapshot.html,html.replace('/missing.html','/news.html'));
      const confirm={...change,approved:true,ticket:proposal.ticket};
      await assert.rejects(call('save',{...confirm,destination:'#news'}));
      const result=await call('save',confirm);
      await assert.rejects(call('save',confirm));
      assert.ok(result.draft);
      assert.equal((await project()).live_revision,live.revision);
      assert.equal((await readSiteFile(site,result.draft,'/')).content.toString(),proposal.snapshot.html);
      return result.draft;
    }
    await draft();
    const failed=await updateOn(db,await project(),{},'smoke_failed',site);
    assert.equal((await call('status')).smoke,'failed');
    assert.throws(()=>transitionSite(failed,'approve',failed.draft_revision,true));
    await assert.rejects(call('verify',{approved:true,pin:approval.pin}));
    await updateOn(db,failed,transitionSite(failed,'feedback'),'feedback');
    assert.equal((await call('status')).state,'declined');
    async function publish() {
      await pool.query("UPDATE site_projects SET stage='maintain',live_revision=$1,draft_revision=$1,version=version+1",[live.revision]);
      run=await runReport();
      await call('assign',await assign());
      const revision=await draft();
      const passed=await updateOn(db,await project(),{},'smoke_passed',site);
      const approved=await updateOn(db,passed,transitionSite(passed,'approve',revision,true),'approved');
      await updateOn(db,approved,transitionSite(approved,'deploy',undefined,true),'deployed');
      const release=await call('status');
      assert.equal(release.state,'published');
      await pool.query('UPDATE task_runs SET cents=12 WHERE id=$1',[run]);
      const exhausted=await call('status');
      assert.equal(exhausted.remaining,0);
      await assert.rejects(call('verify',{approved:true,pin:exhausted.target!.pin}));
      await pool.query('UPDATE task_runs SET cents=4 WHERE id=$1',[run]);
      const verify={approved:true,pin:release.target!.pin};
      assert.equal((await call('verify',verify)).state,'verifying');
      await assert.rejects(call('verify',verify));
      const child=await claim(db,randomUUID());
      assert.ok(child);
      assert.equal(child.handoff_parent,run);
      assert.equal(child.definition.maxCents,4);
      return child;
    }
    const verified=await publish();
    assert.ok(verified.checkFragments);
    assert.ok(await checkpoint(db,verified,{...ok,missingFragments:0}));
    assert.equal((await call('status')).verification?.fragments,0);
    assert.equal((await call('status')).verification?.status,'ok');
    assert.equal((await call('status')).remaining,4);
    await assert.rejects(getReport(db,1,verified.id));
    await assert.rejects(handoff(db,1,{action:'status',run:verified.id}));
    const incomplete=await publish();
    assert.ok(await checkpoint(db,incomplete,{status:'failed'}));
    assert.equal((await call('status')).state,'unverified');
    assert.equal(await claim(db,randomUUID()),undefined);
    const outdated=await publish();
    await pool.query('UPDATE site_projects SET version=version+1');
    assert.equal(await checkpoint(db,outdated,ok),false);
    assert.equal((await call('status')).state,'cancelled');
    const stopped=await publish();
    await call('cancel');
    assert.equal(await checkpoint(db,stopped,ok),false);
    assert.equal((await call('status')).state,'cancelled');
    const revoked=await publish();
    await set(false);
    assert.equal(await renew(db,revoked),false);
    await assert.rejects(call('status'));
    await set(true);
    const suspended=await publish();
    const {generation}=(await pool.query('SELECT generation FROM task_schedules')).rows[0];
    await responsibility(db,1,{...input,id:saved.id,generation,action:'suspend'});
    assert.equal(await checkpoint(db,suspended,ok),false);
    assert.equal((await call('status')).state,'cancelled');
    await pool.query("DELETE FROM champ_reports");
    assert.equal((await pool.query('SELECT * FROM champ_handoffs')).rowCount,0);
    assert.equal((await pool.query('SELECT * FROM task_runs WHERE handoff_parent IS NOT NULL')).rowCount,0);
    assert.doesNotMatch(JSON.stringify((await pool.query('SELECT * FROM task_operations')).rows),/unrelated|missing.html|sites.test/);
  });
