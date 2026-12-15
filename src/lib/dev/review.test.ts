import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Kysely,PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import type { DB } from '../db/db-types';
import { migrateTaskRuns } from '../db/task-run-migration';
import { migrateSiteHosting,migrateSiteReleaseCoordination } from '../db/site-hosting-migration';
import { saveSiteBuild,readSiteFile } from '../site-hosting/store';
import { inspect,ReviewError,reviewRequest } from '../../../services/github-connector/src/review';
import { TOOLS } from '../../../services/github-connector/src/tools';
import {auditProject} from './audit';
import {authorizeLoad} from './load-approval';
import {changeStep} from './changes';
import {change,verifyChange} from '../../../services/github-connector/src/changes';
import { catalog,review } from './service';
import { allowedPath,compare,describe,planFor,summarize,type Detail,type Project,type ProjectData } from './review';

const base='b'.repeat(40), head='a'.repeat(40), merge='c'.repeat(40);
const target={repo:4,page:1,pr:12};
const path='src/app.ts';
const source='export function load() {\n  return fetch("/news");\n}';
const blob=createHash('sha1').update('blob '+Buffer.byteLength(source)+'\0'+source).digest('hex');
const repo={id:4,full_name:'sample/news',default_branch:'main'};
const pull={number:12,state:'open',title:'Changes',head:{sha:head,repo},base:{sha:base,repo}};
const root='/repos/sample/news';
const fixture=async (url:string):Promise<unknown>=>{
  if (url.startsWith('/user/repos?')) return [repo];
  if (url===root+'/pulls/12') return pull;
  if (url===root+'/commits?per_page=1') return [{sha:head}];
  if (url===root+'/compare/'+base+'...'+head+'?per_page=1') return {merge_base_commit:{sha:merge}};
  if (url.includes('/git/commits/')) {
    const sha=url.split('/').pop();
    return {sha,tree:{sha}};
  }
  if (url.includes('/git/trees/')) {
    const sha=url.split('/').pop()?.split('?')[0];
    return {sha,truncated:false,tree:sha===head?[
      {path,mode:'100644',type:'blob',size:source.length,sha:blob},
      {path:'link',mode:'120000',type:'blob',size:0,sha:blob},
      {path:'.env',mode:'100644',type:'blob',size:4,sha:blob},
    ]:[]};
  }
  if (url.endsWith('/git/blobs/'+blob)) return {encoding:'base64',content:Buffer.from(source).toString('base64')};
  if (url.includes('/check-runs?')) return {total_count:2,check_runs:[
    {head_sha:head,name:'Tests',conclusion:'failure'},{head_sha:merge,name:'Old',conclusion:'success'},
  ]};
  if (url.includes('/pulls?')) return [pull];
  throw Error('Unrecognized fixture request');
};

test('only a listed repository, matching pull request and verified text blob are usable',async()=>{
  const input={...target,action:'review'};
  const project=summarize(await inspect(input,fixture) as ProjectData);
  assert.equal(project.base,merge);
  assert.equal(project.head,head);
  assert.deepEqual(project.files.map(f=>f.path),[path]);
  assert.equal(project.files[0].change,'added');
  assert.equal(project.hidden,1);
  assert.deepEqual(project.checks.items,[{name:'Tests',status:'failure'}]);
  const file={...target,action:'file',path,head,targetTip:base,base:merge};
  assert.deepEqual(await inspect(file,fixture),{path,head,targetTip:base,base:merge,current:source,previous:null});
  for (const patch of [{repo:2},{action:'github_create_issue'},{pr:'12'},{base:head},{head:merge},{targetTip:merge},{path:'link'},{path:'../no'}])
    await assert.rejects(inspect({...file,...patch},fixture),ReviewError);
  await assert.rejects(inspect(file,async url=>url.endsWith('/pulls/12')?{...pull,head:{sha:head,repo:{id:5}}}:fixture(url)),ReviewError);
  await assert.rejects(inspect(file,async url=>url.includes('/blobs/')?{encoding:'base64',content:'QQ=='}:fixture(url)),ReviewError);
  await assert.rejects(inspect(input,async url=>url.includes('/trees/')?{truncated:true}:fixture(url)),ReviewError);
  const missing=await inspect(input,async url=>url.includes('check-runs')?Promise.reject(Error()):fixture(url)) as ProjectData;
  assert.ok(missing.checks.unavailable);
});

test('change evidence cites both revisions and keeps source text out of plans',async()=>{
  const detail=describe({path,head,targetTip:base,base:merge,previous:'export function removed() {}',
    current:source+'\nconst token="fixture_secret_value";\n// TODO review'});
  assert.ok(detail.redacted);
  assert.doesNotMatch(JSON.stringify(detail),/fixture_secret_value/);
  const project=summarize(await inspect({...target,action:'review'},fixture) as ProjectData);
  const text=planFor(project,[detail],'Update the news page');
  assert.ok(text.includes('src/app.ts:1 @ '+merge));
  assert.ok(text.includes('src/app.ts:2 @ '+head));
  assert.ok(text.includes('Investigate Tests'));
  assert.doesNotMatch(text,/fixture_secret_value|fetch\("\/news"/);
  for (const blocked of ['.git/config','a/.env.staging','credentials.json','../../a','/a','foo.pem','a\\b','config/.npmrc'])
    assert.equal(allowedPath(blocked),false);
  for (const [a,b] of [['a\nb\nc','a\nx\nc\nd'],['1\n2\n2','1\n1\n2'],['',null],[null,''],['a\n'.repeat(1200),'b\n'.repeat(1000)]]) {
    const rows=compare(a,b);
    for (const [key,value] of [['before',a],['after',b]] as const)
      assert.deepEqual(rows.filter(r=>r[key]).map(r=>r.text),value===null?[]:value.split('\n'));
  }
});

const socket=process.env.TASK_TEST_SOCKET;
test('real site snapshots, category and owner isolation, stale pins and connector revocation',
  {skip:!socket && 'Requires an isolated test PostgreSQL socket'},async t=>{
    assert.ok(socket?.startsWith('/'));
    const schema='dev_'+randomUUID().replaceAll('-','');
    const pool=new Pool({host:socket,port:5432,database:'postgres',user:'pilot',options:'-c search_path='+schema});
    const db=new Kysely<DB>({dialect:new PostgresDialect({pool})});
    await pool.query('CREATE SCHEMA '+schema);
    const dir=await mkdtemp(join(tmpdir(),'dev-review-'));
    const env={...process.env};
    t.after(async()=>{
      try {await pool.query('DROP SCHEMA '+schema+' CASCADE');}
      finally {await db.destroy();await rm(dir,{recursive:true,force:true});process.env=env;}
    });
    Object.assign(process.env,{DATA_DIR:dir,SITE_HOSTING_ENABLED:'true',SITE_SIGNING_SECRET:'x'.repeat(40),
      NEXTAUTH_URL:'https://app.test',SITE_BASE_URL:'https://sites.test',CONNECTOR_HMAC_SECRET:'y'.repeat(40)});
    await pool.query(readFileSync('src/lib/db/schema/postgres.sql','utf8'));
    await pool.query('CREATE TABLE IF NOT EXISTS agent (id text PRIMARY KEY,tool_allowlist jsonb)');
    await migrateSiteHosting(db);
    await migrateSiteReleaseCoordination(db);
    await migrateTaskRuns(db);
    await pool.query(`INSERT INTO organizations(id,name) VALUES(7,'Test'),(8,'Other');
      INSERT INTO users(id,email,role,active_organization_id) VALUES(1,'owner@test','user',7),(2,'other@test','user',7);
      INSERT INTO organization_memberships(user_id,organization_id) VALUES(1,7),(2,7);
      INSERT INTO tool_configs(id,tool_name,is_enabled,config_json,updated_by) VALUES
        ('a','browser_task_start',1,'{}','test'),('s','site_project',1,'{}','test');
      INSERT INTO categories(id,name,slug,created_by,organization_id) VALUES(9,'Test','test','fixture',7);
      INSERT INTO user_subscriptions(user_id,category_id,subscribed_by) VALUES (1,9,'test');
      INSERT INTO user_connected_accounts(id,user_email,provider,access_token,scopes) VALUES ('account','owner@test','github','dummy','[]')`);
    await pool.query(`INSERT INTO function_api_configs(id,name,base_url,auth_type,auth_credentials,tools_schema,endpoint_mappings,created_by)
      VALUES('gh','GitHub Connector','http://github-connector:8091','bearer','mock',$1,'{}','fixture')`,
      [JSON.stringify(TOOLS.map(tool=>({function:{name:tool.name}})))]);
    await assert.rejects(catalog(db,1));
    await pool.query(`UPDATE tool_configs SET config_json='{"devEnabled":true}' WHERE id='a'`);
    assert.equal((await catalog(db,1)).github,false);
    await pool.query("INSERT INTO function_api_categories(api_id,category_id) VALUES ('gh',9)");
    const id=randomUUID();
    const live=await saveSiteBuild(id,{files:{'index.html':'<main>Old</main>','old.txt':'data'}});
    const draft=await saveSiteBuild(id,{files:{'index.html':'<main>New</main>','app.js':source}});
    await pool.query(`INSERT INTO site_projects(id,owner_id,name,brief,subdomain,stage,draft_revision,live_revision,history_json)
      VALUES ($1,1,'News','brief','demo','preview',$2,$3,$4)`,[id,draft.revision,live.revision,
      JSON.stringify([{action:'smoke_passed',note:id,revision:draft.revision}])]);
    const initial=(await pool.query('SELECT * FROM site_projects')).rows;
    const list=await catalog(db,1);
    assert.equal(list.github,true);
    assert.equal(list.sites[0].id,id);
    const other=await catalog(db,2);
    assert.equal(other.sites.length,0);
    assert.equal(other.github,false);
    const input={action:'review',context:list.context,site:id};
    await assert.rejects(review(db,2,{...input,context:other.context}));
    const project=await review(db,1,input) as Project;
    assert.equal(project.checks.items[0].status,'passed');
    assert.deepEqual(project.files.map(f=>f.change).sort(),['added','deleted','modified']);
    const file={...input,action:'file',head:project.head,base:project.base,path:'index.html'};
    const text=await review(db,1,file) as Detail;
    assert.equal(text.current,'<main>New</main>');
    assert.equal(text.previous,'<main>Old</main>');
    await assert.rejects(review(db,1,{...file,path:'../../x.txt'}));
    await assert.rejects(review(db,1,{...input,action:'deploy'}));
    await assert.rejects(review(db,1,{...file,base:null}));
    assert.deepEqual((await pool.query('SELECT * FROM site_projects')).rows,initial);
    assert.equal((await readSiteFile(id,project.head,'/')).content.toString(),text.current);
    assert.equal(list.websites,false);
    assert.equal(list.audits,false);
    const check={...input,head:project.head,base:project.base,action:'audit',paths:['index.html']};
    await assert.rejects(auditProject(db,1,check));
    await pool.query(`UPDATE tool_configs SET config_json='{"devEnabled":true,"devAuditsEnabled":true}' WHERE id='a'`);
    check.context=(await catalog(db,1)).context;
    const report=await auditProject(db,1,check);
    assert.ok('checks' in report && report.checks.some(c=>c.name==='Document title' && c.status==='observed'));
    assert.doesNotMatch(JSON.stringify(report),/<main>/);
    for (const change of [{head:'stale'},{paths:['.env']},{paths:['index.html','index.html']},{url:'https://other.test'}])
      await assert.rejects(auditProject(db,1,{...check,...change}));
    await assert.rejects(auditProject(db,2,{...check,context:(await catalog(db,2)).context}));
    const metrics={...check,paths:undefined,action:'metrics'};
    process.env.DEV_METRIC_SOURCES=JSON.stringify([{site:id,org:8,k6:true}]);
    await assert.rejects(auditProject(db,1,metrics));
    process.env.DEV_METRIC_SOURCES=JSON.stringify([{site:id,org:7,k6:true}]);
    await pool.query(`INSERT INTO tool_configs(id,tool_name,is_enabled,config_json,updated_by)
      VALUES('k','load_testing',1,'{"apiToken":"fixture","allowedDomains":["qa.example.test"],"rateLimitPerDay":2}','test');
      INSERT INTO load_test_results(url,users,duration,metrics_json)
      VALUES ('https://demo.sites.test/',20,90,'{"http_req_duration":{"p95":152}}'),
             ('https://other.sites.test/',20,90,'{"http_req_duration":{"p95":302}}')`);
    const history=await auditProject(db,1,metrics);
    assert.ok('measurements' in history);
    assert.deepEqual(history.measurements.map(m=>m.current),[152]);
    const testInput={action:'review',url:'https://qa.example.test',users:15,duration:100};
    const authorize=(data:Record<string,unknown>,actor='owner@test')=>
      authorizeLoad(db,actor,data,async url=>{assert.equal(url,'https://qa.example.test/');});
    await assert.rejects(authorize(testInput));
    await pool.query("UPDATE users SET role='admin'");
    const approve=async()=>({...testInput,action:'run',approved:true,approvalId:(await authorize(testInput)).id});
    const ticket=await approve();
    await assert.rejects(authorize({...ticket,users:25}));
    await assert.rejects(authorize({...ticket,approved:false}));
    await assert.rejects(authorize(ticket,'other@test'));
    await pool.query("UPDATE tool_configs SET updated_by='new' WHERE id='k'");
    await assert.rejects(authorize(ticket));
    const expired=await approve();
    await pool.query("UPDATE load_test_approvals SET created_at=now()-interval '4 minutes'");
    await assert.rejects(authorize(expired));
    const ready=await approve();
    const race=await Promise.allSettled([authorize(ready),authorize(ready)]);
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
    await assert.rejects(approve(),/reserved/);
    await pool.query('UPDATE load_test_approvals SET reserved_until=now()');
    await assert.rejects(authorize(ready),/already used/);
    await authorize(await approve());
    await pool.query('UPDATE load_test_approvals SET reserved_until=now()');
    await assert.rejects(approve(),/24-hour/);
    await pool.query("UPDATE users SET role='user'");
    assert.deepEqual((await pool.query('SELECT * FROM site_projects')).rows,initial);
    await pool.query(`UPDATE tool_configs SET config_json='{"devEnabled":true,"devChangesEnabled":true,"devWebsitesEnabled":true}' WHERE id='a'`);
    const enabled=await catalog(db,1);
    assert.equal(enabled.websites,true);
    const request={context:enabled.context,site:id,version:project.version,head:project.head,base:project.base,
      path:file.path,original:createHash('sha256').update(text.current!).digest('hex'),draft:'<main>Proposed</main>',
      approved:true,name:project.name,target:project.title,step:'apply'};
    await assert.rejects(changeStep(db,1,{...request,version:-1}));
    const pending=await changeStep(db,1,request);
    assert.equal(pending.next,'website');
    const save={...request,step:'website',id:pending.id};
    await assert.rejects(changeStep(db,1,{...save,draft:'<main>Different</main>'}));
    await assert.rejects(changeStep(db,2,save));
    await pool.query('UPDATE site_projects SET version=version+1');
    await assert.rejects(changeStep(db,1,save),/revision or access changed/);
    await assert.rejects(changeStep(db,1,save),/Approval expired/);
    await pool.query('UPDATE site_projects SET draft_revision=live_revision,version=version+1');
    await assert.rejects(review(db,1,{...file,context:enabled.context}));
    await pool.query(`UPDATE tool_configs SET config_json='{"devEnabled":true}' WHERE id='a'`);
    list.context=(await catalog(db,1)).context;
    const repoInput={action:'review',context:list.context,...target,userId:2};
    // Run the real app transport, connector and token lookup. Only the remote
    // provider and private-service network hop are replaced by local fixtures.
    const vault=createServer((req,res)=>{
      const id=req.headers['x-connector-user-id'];
      if (id!=='owner@test' || !req.headers['x-connector-user-sig']) {res.writeHead(403);res.end();return;}
      res.end(JSON.stringify({accessToken:'test-access-token'}));
    });
    vault.listen(0,'127.0.0.1');
    await once(vault,'listening');
    const address=vault.address();
    assert.ok(address && typeof address!=='string');
    const original=globalThis.fetch;
    try {
      let branch='', pushed=false, deployed=false;
      const writes:string[]=[];
      const commit='d'.repeat(40),merged='e'.repeat(40),replacement='export const news = 1;';
      let landed=false;
      globalThis.fetch=async(url,opts)=>{
        const headers=new Headers(opts?.headers);
        if (String(url)==='http://github-connector:8091/dev-changes') {
          const payload=JSON.parse(String(opts?.body));
          const sig=headers.get('x-dev-signature');
          assert.throws(()=>verifyChange('other@test',payload,sig));
          assert.throws(()=>verifyChange('owner@test',{...payload,id:randomUUID()},sig));
          const job=verifyChange('owner@test',payload,sig);
          assert.throws(()=>verifyChange('owner@test',payload,sig));
          writes.push(job.step);
          return Response.json(await change(job,async(url,method,body)=>{
            assert.ok(url.startsWith(root));
            const route=url.slice(root.length);
            if (!route) return {...repo,permissions:{push:true}};
            if (route==='/git/ref/heads/main') return {ref:'refs/heads/main',object:{sha:landed?merged:head}};
            if (route==='/git/refs') {
              assert.equal(method,'POST');branch=job.branch;
              assert.deepEqual(body,{ref:'refs/heads/'+branch,sha:head});return {object:{sha:head}};
            }
            if (route==='/git/ref/heads/'+branch) return {ref:'refs/heads/'+branch,object:{sha:pushed?commit:head}};
            if (route==='/git/commits/'+head) return {tree:{sha:base}};
            if (route==='/git/trees/'+base+'?recursive=1') return {tree:[{path,type:'blob',mode:'100644'}]};
            if (route==='/git/trees') {
              assert.deepEqual(body,{base_tree:base,tree:[{path,mode:'100644',type:'blob',content:replacement}]});
              return {sha:merge};
            }
            if (route==='/git/commits') return {sha:commit};
            if (route==='/git/refs/heads/'+branch) {
              assert.deepEqual(body,{sha:commit,force:false});pushed=true;return {object:{sha:commit}};
            }
            if (route==='/pulls') return {number:45};
            if (route==='/pulls/45') return {state:'open',head:{repo,ref:branch,sha:commit},base:{repo,ref:'main',sha:head}};
            if (route==='/pulls/45/merge') {
              assert.deepEqual(body,{sha:commit,merge_method:'merge'});landed=true;return {merged:true,sha:merged};
            }
            if (route==='/deployments') {
              assert.equal((body as {ref:string}).ref,merged);
              assert.equal((body as {environment:string}).environment,'staging');deployed=true;return {id:98};
            }
            throw Error('Unexpected route '+route);
          }));
        }
        if (String(url)==='http://github-connector:8091/dev-review') {
          if (landed) {
            assert.equal(JSON.parse(String(opts?.body)).head,merged);
            return Response.json({path,head:merged,base:null,current:replacement,previous:null});
          }
          assert.equal(headers.get('x-connector-user-id'),'owner@test');
          assert.equal(headers.get('authorization'),'Bearer mock');
          assert.ok(headers.get('x-connector-user-sig'));
          return Response.json(await reviewRequest({appBaseUrl:'http://127.0.0.1:'+address.port,
            hmacSecret:process.env.CONNECTOR_HMAC_SECRET!,bearerToken:'mock',githubTimeoutMs:5000,port:0,
            corsOrigins:[],logLevel:'error'},'owner@test',JSON.parse(String(opts?.body))));
        }
        assert.equal(opts?.method,'GET');
        assert.equal(opts?.redirect,'error');
        assert.equal(headers.get('authorization'),'Bearer test-access-token');
        assert.ok(String(url).startsWith('https://api.github.com/'));
        return Response.json(await fixture(String(url).slice('https://api.github.com'.length)));
      };
      const inspected=await review(db,1,repoInput) as Project;
      assert.equal(inspected.base,merge);
      const loaded=await review(db,1,{...repoInput,action:'file',path,head,targetTip:base,base:merge}) as Detail;
      assert.equal(loaded.current,source);
      assert.doesNotMatch(JSON.stringify(loaded),/test-access-token|owner@test/);
      Object.assign(process.env,{DEV_GITHUB_SECRET:'z'.repeat(40),DEV_GITHUB_REPOSITORIES:'4'});
      const patch={context:list.context,repo:4,page:1,name:repo.full_name,target:'main',head,base:null,
        path,draft:replacement,approved:true,original:createHash('sha256').update(source).digest('hex')};
      await assert.rejects(changeStep(db,1,{...patch,step:'apply'}));
      await pool.query(`UPDATE tool_configs SET config_json='{"devEnabled":true,"devChangesEnabled":true,"devGitEnabled":true}' WHERE id='a'`);
      patch.context=(await catalog(db,1)).context;
      await assert.rejects(changeStep(db,1,{...patch,step:'apply',approved:false}));
      await assert.rejects(changeStep(db,1,{...patch,step:'apply',draft:'const token="fixture_secret_value";'}));
      let state=await changeStep(db,1,{...patch,step:'apply'});
      assert.equal(writes.length,0);
      const first={...patch,step:'branch',id:state.id};
      for (const changed of [{head:base},{draft:'different'},{step:'commit'},{target:'develop'},{name:'other/project'}])
        await assert.rejects(changeStep(db,1,{...first,...changed}));
      await assert.rejects(changeStep(db,2,first));
      for (const step of ['branch','commit','push','pull','merge','deploy']) {
        assert.equal(state.next,step);
        const current={...patch,id:state.id,step};
        state=await changeStep(db,1,current);
        await assert.rejects(changeStep(db,1,current));
      }
      assert.equal(state.deployment,98);
      assert.ok(deployed);
      assert.deepEqual(writes,['branch','commit','push','pull','merge','deploy']);
      assert.equal((await pool.query('SELECT * FROM dev_change_steps')).rows.length,0);
      repoInput.context=patch.context;
    } finally {
      globalThis.fetch=original;
      vault.close();
      vault.closeAllConnections();
    }
    let called=0;
    await review(db,1,repoInput,async(grant,args)=>{
      assert.equal(grant.email,'owner@test');
      assert.equal(args.userId,undefined);
      called++;
      return inspect(args,fixture) as Promise<ProjectData>;
    });
    await assert.rejects(review(db,1,repoInput,async(_,args)=>{
      await pool.query('UPDATE user_connected_accounts SET revoked=true');
      return inspect(args,fixture) as Promise<ProjectData>;
    }));
    assert.equal((await catalog(db,1)).github,false);
    await assert.rejects(review(db,1,repoInput,async()=>{called++;throw Error();}));
    assert.equal(called,1);
    await pool.query('UPDATE user_connected_accounts SET revoked=false');
    await pool.query('UPDATE categories SET organization_id=8');
    assert.equal((await catalog(db,1)).github,false);
    await pool.query("UPDATE organizations SET status='disabled' WHERE id=7");
    await assert.rejects(catalog(db,1));
    const audit=JSON.stringify((await pool.query('SELECT * FROM task_operations')).rows);
    assert.match(audit,/dev_website_file/);
    assert.doesNotMatch(audit,/owner@test|index\.html|dummy|sample\/news/);
  });
