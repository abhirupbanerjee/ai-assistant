import test from 'node:test';
import {inspect,ReviewError} from '../../../../services/github-connector/src/review';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Pool} from 'pg';
import {Kysely,PostgresDialect} from 'kysely';
import type {DB} from '../../db/db-types';
import {migrateDevReviews} from '../../db/dev-review-migration';
import {migrateTaskRuns} from '../../db/task-run-migration';
import {catalog} from '../service';
import {reviews} from './service';
import {blank,blockers,type Opened,type Case} from './model';
import {dashboard} from './prototype';
import {validateBuild} from '../../site-hosting/policy';
import {prepareHostedBuild} from '../../site-hosting/assemble';
import {describe} from '../review';
import {pack} from './export';

test('evidence is target-specific, mandatory controls cannot be waived and end dates are exclusive',()=>{
  const draft=blank('cyber');
  draft.cyber.candidate='v2';
  const c:Case={draft,state:'Submitted',revision:1,decisions:{},findings:[],messages:[],runs:[],exceptions:{}};
  for(const control of draft.cyber.controls)Object.assign(control,{status:'Supported',observed:'2026-01-01',expires:'2027-01-01',candidate:'v2',evidence:'attestation'});
  assert.equal(blockers(c,'cyber','2026-10-01').length,0);
  assert.equal(blockers(c,'cyber','2027-01-01').length,6);
  const first=draft.cyber.controls[0];
  first.candidate='v1';
  assert.equal(blockers(c,'cyber','2026-10-01').length,1);
  first.candidate='v2';first.status='Gap';
  c.exceptions[first.area]={reason:'Limited scope',by:3,at:'',revision:1,expires:'2026-12-01',measures:'Manual review'};
  assert.equal(blockers(c,'cyber','2026-10-01').length,1);
  first.required=false;
  assert.equal(blockers(c,'cyber','2026-10-01').length,0);
  assert.equal(blockers(c,'cyber','2026-12-01').length,1);
});

test('the synthetic dashboard is accepted by the private website builder',()=>{
  assert.equal(describe({path:'index.html',head:'sample',base:null,current:dashboard,previous:null}).redacted,false);
  assert.deepEqual(validateBuild(prepareHostedBuild('Demo',{files:{'index.html':dashboard}})).manifest.files,['index.html']);
});
const repository={id:7,full_name:'test/fixture',default_branch:'main'};
test('repository identity survives different discovery pages for owner and reviewer',async()=>{
  const head='a'.repeat(40);
  for(const [hint,actual] of [[1,2],[2,1],[1,1]]){
    const result=await inspect({action:'review',repo:7,page:hint},async url=>{
      if(url.startsWith('/user/repos?')){
        const page=Number(url.split('page=').pop());
        return page===actual?[repository]:page<actual?Array(50).fill({...repository,id:8}):[];
      }
      assert.ok(url.startsWith('/repos/test/fixture/'));
      if(url.endsWith('commits?per_page=1'))return [{sha:head}];
      if(url.includes('/git/commits/'))return {sha:head,tree:{sha:head}};
      if(url.includes('/git/trees/'))return {sha:head,tree:[]};
      if(url.includes('check-runs'))return {total_count:0,check_runs:[]};
      return [];
    });
    assert.equal('head' in result && result.head,head);
  }
  await assert.rejects(inspect({action:'review',repo:7,page:2},async()=>[]),{status:403});
});
const socket=process.env.TASK_TEST_SOCKET;
test('review lifecycle in an isolated tenant with a synthetic PR and dated evidence',{skip:!socket},async t=>{
  assert.ok(socket?.startsWith('/'));
  const schema='review_'+randomUUID().replaceAll('-','');
  const pool=new Pool({host:socket,user:'pilot',database:'postgres',port:5432,options:'-c search_path='+schema});
  const db=new Kysely<DB>({dialect:new PostgresDialect({pool})});
  const old=process.env.CONNECTOR_HMAC_SECRET,original=global.fetch;
  await pool.query('CREATE SCHEMA '+schema);
  t.after(async()=>{
    global.fetch=original;
    if(old===undefined)delete process.env.CONNECTOR_HMAC_SECRET;else process.env.CONNECTOR_HMAC_SECRET=old;
    await pool.query('DROP SCHEMA '+schema+' CASCADE');await db.destroy();
  });
  process.env.CONNECTOR_HMAC_SECRET='y'.repeat(40);
  await pool.query(readFileSync('src/lib/db/schema/postgres.sql','utf8'));
  await pool.query('CREATE TABLE IF NOT EXISTS agent (id text PRIMARY KEY,tool_allowlist jsonb)');
  await migrateTaskRuns(db);
  await pool.query('DROP TABLE dev_review_events,dev_review_projects');
  await migrateDevReviews(db);await migrateDevReviews(db);
  await pool.query(`
    INSERT INTO organizations(id,name) VALUES(7,'Example'),(8,'Other');
    INSERT INTO users(id,email,role,active_organization_id) VALUES
      (1,'a@test','user',7),(2,'b@test','user',7),(3,'c@test','user',7),(4,'d@test','user',8);
    INSERT INTO organization_memberships(user_id,organization_id) VALUES (1,7),(2,7),(3,7),(4,8);
    INSERT INTO tool_configs(id,tool_name,is_enabled,config_json,updated_by) VALUES
      ('a','browser_task_start',1,'{"devEnabled":true,"devReviewsEnabled":true,"devReviewChatEnabled":true,"devAuditsEnabled":true}','test');
    INSERT INTO threads(id,user_id,title,organization_id) VALUES ('first',1,'Discussion',7);
    INSERT INTO messages(id,thread_id,role,content) VALUES ('msg','first','user','Use two providers');
    INSERT INTO categories(id,name,slug,created_by,organization_id) VALUES(9,'Test','test','fixture',7);
    INSERT INTO user_subscriptions(user_id,category_id,subscribed_by) VALUES (1,9,'test'),(2,9,'test'),(3,9,'test');
    INSERT INTO user_connected_accounts(id,user_email,provider,access_token,scopes) VALUES
      ('1','a@test','github','dummy','[]'),('2','b@test','github','dummy','[]'),('3','c@test','github','dummy','[]');`);
  await pool.query(`INSERT INTO function_api_configs(id,name,base_url,auth_type,auth_credentials,tools_schema,endpoint_mappings,created_by)
    VALUES('gh','GitHub Connector','http://github-connector:8091','bearer','mock',$1,'{}','fixture')`,
    [JSON.stringify(['list_repos','list_commits','get_file','list_dir','list_prs','get_pr'].map(op=>({function:{name:'github_'+op}})))]);
  await pool.query("INSERT INTO function_api_categories(api_id,category_id) VALUES ('gh',9)");
  await t.test('a super admin can own a Default review without a second membership, with independent assignments',async()=>{
    await pool.query(`
      INSERT INTO organizations(id,name,type,is_default) VALUES(9,'Default','DEFAULT',true);
      INSERT INTO users(id,email,role,active_organization_id) VALUES
        (5,'root@test','super_admin',9),(6,'reviewer@test','user',9);
      INSERT INTO organization_memberships(user_id,organization_id,role) VALUES
        (5,8,'org_admin'),(6,9,'member');`);
    const id=randomUUID();
    const act=async(user:number,action:string,version:number,extra:object={})=>reviews(db,user,{
      id,action,version,request:randomUUID(),context:(await catalog(db,user)).context,...extra});
    const draft=blank('design','Dashboard');
    draft.scope='Totals';draft.design.target='Dashboard';draft.design.decision='Aggregate by month';
    draft.design.components.push({id:randomUUID(),name:'Report',owner:'QA',location:'Test',responsibility:'Display totals'});
    await act(5,'create',1,{track:'design'});
    await act(5,'save',1,{draft});
    assert.equal((await act(5,'open',2) as Opened).membersActive,true);
    await act(5,'submit',2);
    await assert.rejects(act(5,'approve',3,{track:'design',reason:'Owner cannot approve'}));
    await act(5,'revise',3,{reason:'Independent review'});
    await assert.rejects(act(5,'assign',4,{reviewer:'d@test'}));
    await act(5,'assign',4,{reviewer:'reviewer@test'});
    await pool.query("UPDATE organization_memberships SET status='disabled' WHERE user_id=6");
    await assert.rejects(act(5,'submit',5),/Update inactive assignments/);
    await pool.query("UPDATE organization_memberships SET status='active' WHERE user_id=6");
    await act(5,'submit',5);
    await pool.query("UPDATE users SET active_organization_id=8 WHERE id=5");
    await assert.rejects(act(5,'open',6));
    await pool.query("UPDATE users SET active_organization_id=9 WHERE id=5");
    await act(5,'purge',6);
    assert.deepEqual((await pool.query('SELECT organization_id,role FROM organization_memberships WHERE user_id=5')).rows,
      [{organization_id:8,role:'org_admin'}]);
  });
  const id=randomUUID(),path='calc.ts',target={repo:7,pr:11,page:1};
  const pin={head:'a'.repeat(40),base:'b'.repeat(40),targetTip:'c'.repeat(40)};
  let closed=false,revoked=false,renamed=false,content='const example = true;';
  global.fetch=async (url,options)=>{
    assert.equal(String(url),'http://github-connector:8091/dev-review');
    const input=JSON.parse(String(options?.body));
    assert.equal(input.repo,7);
    if(closed && input.pr===11){
      try{
        return Response.json(await inspect(input,async url=>{
          if(url.startsWith('/user/repos?'))return revoked?[]:[repository];
          assert.ok(url.endsWith('/pulls/11'));
          return {state:'closed',number:11,base:{repo:repository},head:{repo:repository}};
        }));
      }catch(error){
        if(error instanceof ReviewError)return new Response(null,{status:error.status});
        throw error;
      }
    }
    return Response.json(input.action==='file'?{...pin,path:input.path,current:content,previous:null}:
      {...pin,name:'Example',title:'PR',before:[],after:[{path:renamed?'new.ts':path,size:21,sha:'sample'}],pulls:[],checks:{items:[{name:'Unit',status:'passed'}]}});
  };
  let version=1;
  const send=async(user:number,action:string,extra:object={})=>reviews(db,user,{id,version,request:randomUUID(),
    context:(await catalog(db,user)).context,action,...extra});
  const read=(user=1)=>send(user,'open') as Promise<Opened>;
  const write=async(user:number,action:string,extra:object={})=>{await send(user,action,extra);version++;};
  await assert.rejects(send(2,'chat',{track:'design',reason:'two providers',ref:'msg'}));
  const create={track:'design',reason:'two providers',ref:'msg',request:randomUUID()};
  await send(1,'chat',create);
  await send(1,'chat',create);
  await assert.rejects(send(1,'chat',{...create,track:'cyber'}),{status:409});
  assert.equal((await read()).chatAvailable,true);
  await pool.query("DELETE FROM threads WHERE id='first'");
  assert.equal((await read()).chatAvailable,false);
  await assert.rejects(read(4));await assert.rejects(read(2));
  const draft=(await read()).body.draft;
  draft.design.target='Curated cases';draft.design.decision='Use composite key';
  draft.design.components.push({id:randomUUID(),owner:'Data steward',name:'Intake',responsibility:'Validate',location:'Client region'});
  draft.tracks=['design','code','cyber'];
  const races=await Promise.allSettled([send(1,'save',{draft}),send(1,'save',{draft})]);
  assert.equal(races.filter(v=>v.status==='fulfilled').length,1);version++;
  await assert.rejects(send(1,'assign',{reviewer:'d@test'}));
  await write(1,'assign',{reviewer:'b@test',risk:'c@test'});
  await write(1,'pin',{target,pin});
  await write(1,'inspect',{path});
  await write(1,'audit',{paths:[path]});
  const sample=await read();
  assert.equal(sample.body.source?.audit?.paths.length,1);
  assert.doesNotMatch(JSON.stringify(sample),/const example/);
  draft.code={expectation:'Filter duplicates',tests:'2 of 3',limitations:'One file',requireChecks:true};
  draft.cyber.candidate=pin.head;
  for(const item of draft.cyber.controls)Object.assign(item,{owner:'Steward',intent:'Confirm',evidence:'Dated summary',observed:'2020-01-01',expires:'2099-01-01',candidate:pin.head,status:'Supported'});
  const first=draft.cyber.controls[0];first.status='Gap';first.required=false;
  await write(1,'save',{draft});const request=randomUUID();
  await write(1,'submit',{request});await send(1,'submit',{request,version:version-1});
  assert.equal((await read()).version,version);
  const reason='Evidence recorded';
  await assert.rejects(send(1,'approve',{track:'design',reason}));
  await write(2,'finding',{finding:{track:'code',anchor:'C-02',description:'=missing case',verify:'Verify expectation',owner:'Engineering',due:'',
    impact:'High',confidence:'Confirmed',blocking:true,line:{path,side:'head',start:1,end:1}}});
  await assert.rejects(send(2,'approve',{track:'code',reason}));
  await write(2,'request',{track:'code',reason});
  await write(1,'revise',{reason});
  await write(1,'submit');
  const ref=(await read()).body.findings[0].id;
  await assert.rejects(send(1,'verify',{ref,reason}));
  await write(2,'verify',{ref,reason});
  for(const track of ['design','code'])await write(2,'approve',{track,reason});
  await assert.rejects(send(2,'approve',{track:'cyber',reason}));
  const exception={reason,ref:first.area,measures:'Manual oversight',expires:'2090-01-01'};
  await assert.rejects(send(2,'exception',exception));
  await write(3,'exception',exception);
  const pending=async()=> (await send(2,'list') as {pending:number}[])[0].pending;
  assert.equal(await pending(),1);
  await write(2,'approve',{track:'cyber',reason});
  assert.equal(await pending(),0);
  const done=await read();
  assert.equal(done.ready,true);
  assert.match(pack(done,'csv'),/"'=missing case/);
  assert.doesNotMatch(pack(done,'client'),/two providers|calc.ts|Dated summary/);
  assert.equal((await send(1,'list') as unknown[]).length,1);
  assert.equal((await send(1,'open',{history:1}) as Opened).ready,false);
  await t.test('history shows the original record and assignments separately from current access',async()=>{
    const old=await send(2,'open',{history:1}) as Opened;
    assert.equal(old.version,1);
    assert.equal(old.reviewer,null);
    assert.equal(old.risk,null);
    assert.equal(old.updated,old.events.find(e=>e.version===1)?.at);
    assert.equal((await send(1,'open',{history:3}) as Opened).reviewer,2);
    assert.ok(!('_event' in old.body));
  });
  await t.test('a closed PR preserves authorized history and export and permits replacement',async()=>{
    closed=true;
    assert.equal((await read(2)).closed,true);
    assert.equal((await read()).ready,false);
    assert.equal((await send(1,'export') as Opened).live,false);
    assert.equal((await send(1,'open',{history:1}) as Opened).version,1);
    await assert.rejects(send(2,'approve',{track:'code',reason}),{status:409});
    revoked=true;
    for(const action of ['open','export'])await assert.rejects(send(2,action),{status:403});
    await assert.rejects(send(2,'open',{history:1}),{status:403});
    revoked=false;
    await write(1,'revise',{reason});
    await assert.rejects(send(1,'pin',{target,pin}),{status:410});
    pin.head='d'.repeat(40);content='const example = false;';
    await write(1,'pin',{target:{...target,pr:12},pin});
    assert.equal((await read()).live,true);
  });
  await t.test('a replacement revision requires new verification and consistent exports',async()=>{
    await write(1,'inspect',{path});
    const updated=(await read()).body.draft;
    updated.code.tests='Rechecked';
    for(const control of updated.cyber.controls){control.candidate=pin.head;control.status='Supported';}
    await write(1,'save',{draft:updated});await write(1,'submit');
    const open=await read(),digest=open.body.source!.inspected[0].digest;
    assert.notEqual(digest,done.body.source!.inspected[0].digest);
    assert.equal(open.body.findings[0].resolved,undefined);
    assert.equal(open.ready,false);
    assert.match(pack(open,'csv'),/"Open"/);
    assert.match(pack(open,'html'),/missing case/);
    assert.doesNotMatch(pack(open,'html'),/<dt>Resolved/);
    assert.equal(JSON.parse(pack(open,'json')).findings[0].resolved,undefined);
    await assert.rejects(send(2,'approve',{track:'code',reason}),{status:400});
    assert.equal((await send(1,'open',{history:done.version}) as Opened).body.findings[0].resolved?.revision,2);
    await write(2,'verify',{ref,reason});
    for(const track of ['code','design','cyber'])await write(2,'approve',{track,reason});
    const checked=await read();
    assert.equal(checked.ready,true);
    assert.match(pack(checked,'csv'),/"Verified"/);
    assert.match(pack(checked,'html'),/<dt>Resolved/);
    const proof=JSON.parse(pack(checked,'json')).findings[0].resolved;
    assert.equal(proof.digest,digest);assert.equal(proof.pin.head,pin.head);
    assert.deepEqual(proof.line,{path,side:'head',start:1,end:1});
  });
  await t.test('narrowing scope excludes old design and cyber evidence in every format',async()=>{
    await write(1,'revise',{reason});
    const reduced=(await read()).body.draft;
    reduced.tracks=['code'];
    await write(1,'save',{draft:reduced});await write(1,'submit');
    await write(2,'approve',{track:'code',reason});
    const exported=await send(1,'export') as Opened;
    for(const format of ['json','html','csv','client'] as const)
      assert.doesNotMatch(pack(exported,format),/Dated summary|Curated cases/);
    assert.equal(JSON.parse(pack(exported,'json')).draft.code.tests,'Rechecked');
  });
  await t.test('only a matching operation and payload replay successfully',async()=>{
    const original={request:randomUUID(),version,reason:'One comment'};
    await write(1,'comment',original);
    await send(1,'comment',original);
    await assert.rejects(send(1,'revise',original),{status:409});
    await assert.rejects(send(1,'comment',{...original,reason:'Another comment'}),{status:409});
    await assert.rejects(send(2,'comment',original),{status:409});
    assert.equal((await read()).body.messages.length,1);
    assert.equal((await read()).version,version);
  });
  await t.test('a new finding puts the approved track back in the reviewer queue',async()=>{
    assert.equal(await pending(),0);
    await write(2,'finding',{finding:{track:'code',anchor:'C-03',description:'New observation',verify:'Check',owner:'Engineering',due:'',
      impact:'Low',confidence:'Confirmed',blocking:false}});
    assert.equal(await pending(),1);
    await write(2,'approve',{track:'code',reason});
    assert.equal(await pending(),0);
  });
  await t.test('a legacy verification without a pin is historical only',async()=>{
    await pool.query("UPDATE dev_review_projects SET body=body #- '{findings,0,resolved,pin}' WHERE id=$1",[id]);
    assert.equal((await read()).ready,false);
    assert.equal(await pending(),1);
    assert.match(pack(await read(),'csv'),/"Open"/);
    await write(2,'verify',{ref,reason});
    await write(2,'approve',{track:'code',reason});
    assert.equal((await read()).ready,true);
  });
  const run=randomUUID();
  await pool.query(`UPDATE tool_configs SET config_json='{"devEnabled":true,"devReviewsEnabled":true,"devReviewChampEnabled":true,"champEnabled":true,"backgroundEnabled":true,"schedulesEnabled":true,"cloudEnabled":true,"allowlist":"example.test"}' WHERE id='a';
    INSERT INTO tool_configs(id,tool_name,is_enabled,config_json,updated_by) VALUES('next','browser_task_continue',1,'{}','test');
    INSERT INTO threads(id,user_id,title,organization_id) VALUES ('health',1,'Discussion',7)`);
  await pool.query(`INSERT INTO task_runs(id,user_id,organization_id,thread_id,request_id,definition,revision,state)
    VALUES ($1,1,7,'health',$2,'{"surface":"champ","champ":{"mode":"health"}}','fixture','completed')`,[run,randomUUID()]);
  await pool.query(`INSERT INTO champ_reports(run_id,coverage,change,expires_at) VALUES($1,'complete','unchanged',now()+interval '1 day')`,[run]);
  await write(1,'attach',{ref:run});
  await send(1,'attach',{ref:run});
  assert.equal((await read()).reports.length,1);
  assert.equal((await read(2)).reports.length,0);
  assert.equal((await read()).ready,true);
  await pool.query("UPDATE champ_reports SET expires_at=now()-interval '1 hour'");
  assert.equal((await read()).reports.length,0);
  await t.test('a removed source range requires a documented reviewer disposition',async()=>{
    await write(1,'revise',{reason});
    renamed=true;pin.head='f'.repeat(40);
    await write(1,'pin',{target:{...target,pr:12},pin});
    await write(1,'inspect',{path:'new.ts'});
    const update=(await read()).body.draft;
    update.code.tests='Test new path';
    await write(1,'save',{draft:update});await write(1,'submit');
    await assert.rejects(send(2,'verify',{ref,reason}),{status:400});
    await write(2,'verify',{ref,reason:'Old path removed. Checked replacement in new.ts.',removed:true});
    assert.equal((await read()).body.findings[0].resolved?.removed,true);
    await write(2,'approve',{track:'code',reason});
    assert.equal((await read()).ready,true);
  });
  pin.head='e'.repeat(40);
  assert.equal((await read()).ready,false);
  await assert.rejects(send(2,'approve',{track:'code',reason}));
  await t.test('reassignment preserves prior roles and checks current access',async()=>{
    const earlier=version;
    await write(1,'revise',{reason});
    await write(1,'assign',{reviewer:'c@test'});
    await assert.rejects(send(2,'open',{history:earlier}),{status:403});
    const snapshot=await send(3,'open',{history:earlier}) as Opened;
    assert.equal(snapshot.reviewer,2);assert.equal(snapshot.risk,3);
    assert.equal((await read(3)).reviewer,3);
    await write(1,'assign',{reviewer:'b@test'});
  });
  await pool.query("UPDATE user_connected_accounts SET revoked=true WHERE id='2'");
  await assert.rejects(read(2));
  await write(1,'purge');
  assert.equal((await pool.query('SELECT * FROM dev_review_events')).rowCount,0);
  await pool.query("UPDATE tool_configs SET config_json='{\"devEnabled\":true}'");
  await assert.rejects(send(1,'list'));
});
